import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { loadAssets } from './assets.ts';
import { SandboxError } from './errors.ts';
import { SpritesApi, SpritesApiError } from './sprites-api.ts';
import type { BlockedRequest, Command, NetworkPolicy, Recording, Sandbox } from './types.ts';

export type SandboxSettings = {
  apiBaseUrl: string;
  token: string;
  testSprites: string[];
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

const PREFIX = 'taste-test-';
const PRISTINE = 'pristine';
const SETUP_FOLDER = '/root/taste-setup';

const POLICIES: Record<NetworkPolicy, Record<string, unknown>[]> = {
  // nodejs.org serves the headers that packages with native code need to build.
  registry: [
    { domain: 'registry.npmjs.org', action: 'allow' },
    { domain: 'nodejs.org', action: 'allow' },
  ],
  none: [{ domain: '*', action: 'deny' }],
  setup: [{ include: 'os-packages' }],
};

/** States that pass by themselves. A failed operation can leave a Sprite in one for a couple of minutes. */
const TEMPORARY = new Set([
  'sprite_not_running',
  'sprite_operation_in_progress',
  'placement_unavailable',
  'storage_busy',
  'control_plane_unavailable',
  'operation_timeout',
  'sprite_start_failed',
  'fork_source_busy',
]);

export function createSandbox(settings: SandboxSettings): Sandbox {
  return new SpritesSandbox(settings);
}

class SpritesSandbox implements Sandbox {
  readonly #api: SpritesApi;
  readonly #allowed: string[];
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #assets = loadAssets();

  constructor(settings: SandboxSettings) {
    this.#allowed = settings.testSprites;
    this.#sleep = settings.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#api = new SpritesApi({
      baseUrl: settings.apiBaseUrl,
      token: settings.token,
      sprites: settings.testSprites,
      ...(settings.fetch && { fetch: settings.fetch }),
      sleep: this.#sleep,
    });
  }

  async prepare(sprite: string, onProgress: (line: string) => void = () => {}): Promise<string> {
    this.#guard(sprite);
    onProgress('Waking the Sprite');
    await this.#wake(sprite);
    if ((await this.#api.checkpoints(sprite)).includes(PRISTINE)) {
      onProgress('Going back to its untouched state');
      await this.#api.restore(sprite, PRISTINE);
    } else {
      onProgress('Saving its untouched state');
      await this.#api.createCheckpoint(sprite, PRISTINE);
    }

    onProgress('Installing our scripts');
    await this.setNetworkPolicy(sprite, 'setup');
    await this.#wake(sprite);
    for (const file of this.#assets.files) {
      await this.#api.write(sprite, `${SETUP_FOLDER}/${file.name}`, file.content, '0700');
    }
    const setup = await this.#root(
      sprite,
      ['/bin/bash', `${SETUP_FOLDER}/setup.sh`, this.#assets.version],
      300,
    );
    for (const line of setup.trim().split('\n')) onProgress(`  ${line}`);

    onProgress('Checking that a package cannot get out');
    await this.setNetworkPolicy(sprite, 'registry');
    await this.#checkContainment(sprite, onProgress);

    onProgress('Saving the clean checkpoint');
    await this.#root(sprite, [
      '/usr/bin/find',
      '/var/log/taste-trace',
      '/var/log/taste-hook',
      '-type',
      'f',
      '-delete',
    ]);
    const id = `clean-${this.#assets.version}-${Date.now().toString(36)}`;
    await this.#api.createCheckpoint(sprite, id);
    onProgress('Testing a reset');
    await this.reset(sprite, id);
    await this.sleep(sprite);
    return id;
  }

  isCurrent(checkpointId: string): boolean {
    return checkpointId.startsWith(`clean-${this.#assets.version}-`);
  }

  async reset(sprite: string, checkpointId: string): Promise<void> {
    this.#guard(sprite);
    if (!/^[\w.:-]{1,128}$/.test(checkpointId))
      throw new SandboxError('refused', 'That is not a checkpoint ID.');

    // A sleeping Sprite cannot be restored, and asking for it leaves the Sprite unusable for minutes.
    await this.#wake(sprite);
    // This file must be gone afterwards. If it is still there, nothing was really restored.
    await this.#root(sprite, ['/usr/bin/touch', '/var/lib/taste-used']);
    await this.#patiently(sprite, () => this.#api.restore(sprite, checkpointId));
    await this.#wake(sprite);

    const state = await this.#root(sprite, [
      '/bin/sh',
      '-c',
      'cat /var/lib/taste/ready; [ -e /var/lib/taste-used ] && echo used || echo fresh; pgrep -c -u tester; ls /var/log/taste-trace | wc -l',
    ]).catch((error) => {
      throw new SandboxError(
        'not_clean',
        `${sprite} could not be checked after its reset: ${(error as Error).message}`,
      );
    });
    const [version, fresh, processes, recordings] = state.trim().split(/\s+/);
    if (fresh !== 'fresh' || processes !== '0' || recordings !== '0') {
      throw new SandboxError('not_clean', `${sprite} is not clean after its reset.`);
    }
    if (version !== this.#assets.version) {
      throw new SandboxError(
        'needs_preparing',
        `${sprite} was set up by another version of our scripts. Run: npm run sandbox:prepare -- ${sprite}`,
      );
    }
  }

  async setNetworkPolicy(sprite: string, policy: NetworkPolicy): Promise<void> {
    this.#guard(sprite);
    const rules = POLICIES[policy];
    await this.#patiently(sprite, () => this.#api.setPolicy(sprite, rules));
    if (!sameRules(await this.#api.policy(sprite), rules)) {
      throw new SandboxError('not_contained', `The network policy of ${sprite} is not what we asked for.`);
    }
  }

  async run(sprite: string, command: Command): Promise<Recording> {
    this.#guard(sprite);
    if (!/^[a-z0-9-]{1,40}$/.test(command.name))
      throw new SandboxError('refused', 'Bad name for a recording.');
    const seconds = Math.min(Math.max(Math.round(command.timeoutSeconds), 1), 600);

    const startedAt = Date.now();
    let result = { exitCode: -1, stdout: '', stderr: '' };
    try {
      result = await this.#api.exec(
        sprite,
        ['/usr/local/sbin/taste-run', command.name, String(seconds), ...command.argv],
        Math.min((seconds + 15) * 1000, 600_000),
      );
    } catch (error) {
      if (!(error instanceof SpritesApiError) || error.reason !== 'exec_timeout') throw error;
      await this.killAll(sprite);
    }
    const durationMs = Date.now() - startedAt;

    const collected = await this.#root(sprite, [
      '/bin/sh',
      '-c',
      'exec "$(cat /etc/taste/node-bin)/node" /var/lib/taste/collect.mjs "$0"',
      command.name,
    ]);
    const saved = JSON.parse(collected) as {
      ended: string | null;
      marker: string;
      trace: string | null;
      env: string | null;
      output: string | null;
      baitCopies: string[];
    };
    // Our script writes this only after the command really started inside the locked-down unit.
    if (!saved.ended) {
      throw new SandboxError(
        'not_contained',
        `The command was not run. ${result.stderr.trim().slice(0, 300)}`,
      );
    }

    // "timeout exited 0" means the command ended by itself and something it left running had to be stopped.
    const [outcome, how, code] = saved.ended.split(' ');
    const endedItself = how === 'exited';
    return {
      exitCode: endedItself ? Number(code) : null,
      timedOut: outcome === 'timeout' && !endedItself,
      ended: saved.ended,
      stdout: result.stdout,
      stderr: result.stderr,
      durationMs,
      startedAt,
      trace:
        saved.trace === null
          ? null
          : brotliDecompressSync(Buffer.from(saved.trace, 'base64')).toString('utf8'),
      envLog: unpack(saved.env) ?? '',
      output: saved.output,
      baitMarker: saved.marker,
      baitCopies: saved.baitCopies.filter((path) => path !== '!incomplete'),
      baitSearchComplete: !saved.baitCopies.includes('!incomplete'),
    };
  }

  async readFile(sprite: string, path: string): Promise<Buffer> {
    this.#guard(sprite);
    return Buffer.from(await this.#root(sprite, ['/usr/bin/base64', '-w0', '--', path]), 'base64');
  }

  async writeFile(sprite: string, path: string, content: string | Buffer, mode = '0644'): Promise<void> {
    this.#guard(sprite);
    await this.#api.write(sprite, path, Buffer.from(content), mode);
  }

  async killAll(sprite: string): Promise<void> {
    this.#guard(sprite);
    // pkill answers 1 when there was nothing to stop.
    const { exitCode } = await this.#api.exec(sprite, ['/usr/bin/pkill', '-KILL', '-u', 'tester'], 15_000);
    if (exitCode > 1)
      throw new SandboxError('not_clean', `Leftover programs on ${sprite} could not be stopped.`);
  }

  async sleep(sprite: string): Promise<void> {
    this.#guard(sprite);
    try {
      await this.#api.suspend(sprite);
    } catch (error) {
      // It is already on its way to sleep by itself.
      if (!(error instanceof SpritesApiError) || !/^sprite_(stopping|not_running)$/.test(error.reason))
        throw error;
    }
  }

  async blockedTraffic(sprite: string, from: number, to: number): Promise<BlockedRequest[]> {
    this.#guard(sprite);
    const records = await this.#api.audit(sprite, from, to);
    return records
      .filter((record) => record.decision === 'deny')
      .map((record) => ({
        host: String(record.authority ?? ''),
        protocol: String(record.protocol ?? ''),
        port: Number(record.port ?? 0),
        at: Number(record.at_ms ?? 0),
      }));
  }

  // --- Internals ----------------------------------------------------------

  /** The main Sprite holds our database. Nothing in this file may ever touch it. */
  #guard(sprite: string): void {
    if (!sprite.startsWith(PREFIX) || !this.#allowed.includes(sprite)) {
      throw new SandboxError('refused', `Refusing to touch "${sprite}": it is not one of the test Sprites.`);
    }
  }

  async #root(sprite: string, argv: string[], timeoutSeconds = 60): Promise<string> {
    const { exitCode, stdout, stderr } = await this.#api.exec(sprite, argv, timeoutSeconds * 1000);
    if (exitCode !== 0) {
      throw new SandboxError(
        'unavailable',
        `A setup command failed (exit ${exitCode}): ${stderr.trim().slice(-500)}`,
      );
    }
    return stdout;
  }

  /** Waits until the Sprite is running, for up to four minutes. */
  async #wake(sprite: string): Promise<void> {
    for (let attempt = 0; attempt < 48; attempt++) {
      const status = await this.#api.status(sprite);
      if (status === 'running') return;
      try {
        await this.#api.start(sprite);
      } catch (error) {
        if (!isTemporary(error)) throw error;
        await this.#sleep(5000);
      }
    }
    throw new SandboxError('unavailable', `${sprite} could not be woken up.`);
  }

  /** Repeats an operation that failed for a reason that passes, making sure the Sprite runs first. */
  async #patiently(sprite: string, work: () => Promise<void>): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await work();
      } catch (error) {
        if (!isTemporary(error) || attempt >= 5) throw error;
        await this.#sleep(5000 * attempt);
        await this.#wake(sprite);
      }
    }
  }

  async #checkContainment(sprite: string, onProgress: (line: string) => void): Promise<void> {
    const fail = (why: string) =>
      new SandboxError('not_contained', `${sprite} failed its safety check: ${why}`);

    const attacks = await this.run(sprite, {
      name: 'self-check',
      argv: ['/bin/bash', '/opt/taste/self-check.sh'],
      timeoutSeconds: 60,
    });
    for (const line of attacks.stdout.trim().split('\n')) onProgress(`  ${line}`);
    if (attacks.exitCode !== 0 || !attacks.stdout.includes('ok')) throw fail('see the lines marked FAIL.');
    if (!attacks.trace?.includes('198.18.0.1'))
      throw fail('the recording is missing something that happened.');

    const [code, slow, leftover, literal] = await Promise.all([
      this.run(sprite, { name: 'exit-code', argv: ['/bin/sh', '-c', 'exit 3'], timeoutSeconds: 10 }),
      this.run(sprite, { name: 'time-limit', argv: ['/bin/sleep', '60'], timeoutSeconds: 2 }),
      this.run(sprite, {
        name: 'leftover',
        argv: ['/bin/sh', '-c', 'setsid sleep 300 >/dev/null 2>&1 & exit 0'],
        timeoutSeconds: 30,
      }),
      this.run(sprite, { name: 'arguments', argv: ['/bin/echo', '$HOME $$ %n "x"'], timeoutSeconds: 10 }),
    ]);
    if (code.exitCode !== 3) throw fail(`an exit code was lost (${code.ended}).`);
    if (!slow.timedOut || slow.exitCode !== null) throw fail(`the time limit did not work (${slow.ended}).`);
    if (literal.stdout.trim() !== '$HOME $$ %n "x"') throw fail('the arguments of a command were changed.');
    const running = await this.#root(sprite, ['/bin/sh', '-c', 'pgrep -c -u tester || true']);
    if (leftover.exitCode !== 0 || leftover.durationMs > 15_000 || running.trim() !== '0') {
      throw fail('a program was still running afterwards.');
    }
    onProgress('  ok   exit codes, arguments, time limits and leftover programs');
  }
}

function isTemporary(error: unknown): boolean {
  if (error instanceof SpritesApiError) return TEMPORARY.has(error.reason);
  return error instanceof SandboxError && error.code === 'unavailable';
}

function unpack(data: string | null): string | null {
  return data === null ? null : gunzipSync(Buffer.from(data, 'base64')).toString('utf8');
}

function sameRules(actual: unknown, wanted: Record<string, unknown>[]): boolean {
  const plain = (rules: unknown) =>
    JSON.stringify(
      (Array.isArray(rules) ? rules : []).map((rule: Record<string, unknown>) =>
        Object.entries(rule)
          .filter(([key, value]) => !(key === 'action' && value === 'allow' && 'include' in rule))
          .sort(([a], [b]) => a.localeCompare(b)),
      ),
    );
  return plain(actual) === plain(wanted);
}
