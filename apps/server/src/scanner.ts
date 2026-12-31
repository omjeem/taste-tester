import { readFileSync } from 'node:fs';
import { explain, explore, type Outcome, replay, type UsageTools } from '@taste/agent';
import type { SpriteRow, Store } from '@taste/db';
import type { Llm } from '@taste/llm';
import { evaluatePhase, overallResult, type PhaseResult, type StepInput } from '@taste/rules';
import type { Recording, Sandbox } from '@taste/sandbox';
import type { Coverage, Phase, ScanReport, ToolName } from '@taste/shared';
import { readActivity } from '@taste/trace';
import { DEMO_FILES, DEMO_FOLDER, type PackageInfo, type Registry } from './registry.ts';

/** Limits in seconds. Just loading a package with hundreds of others in it can take 25, and every script loads it again. */
export const LIMITS = { scan: 300, install: 120, import: 50, cli: 20, script: 50 };
/** Enough to see what happened, without filling the page. */
const MOST_EVIDENCE = 100;

const PROJECT = '/home/tester/project';
const DEMO_ON_SPRITE = '/opt/taste-demo';
const NPM = ['node', '/opt/taste/npm-cli.js'];
/** npm 12 blocks install scripts, and older versions only warn. Say what we want instead of relying on either. */
const NPM_FLAGS = [
  '--ignore-scripts=false',
  '--dangerously-allow-all-scripts',
  '--foreground-scripts',
  '--save-exact',
  '--no-audit',
  '--no-fund',
  '--no-update-notifier',
];

export type ScannerParts = {
  sandbox: Sandbox;
  store: Store;
  registry: Pick<Registry, 'find'>;
  /** Null when there is no language model. Scans then use the rules only. */
  llm: Llm | null;
  log?: (message: string) => void;
  /** Called whenever something about a scan changed. */
  onChange: (scanId: string) => void;
};

/** A reason why a scan could not finish, in words that a user can read. */
export class ScanProblem extends Error {}

/** Everything that belongs to one running scan. */
type Run = {
  scan: ScanReport;
  sprite: string;
  info: PackageInfo;
  deadline: number;
  steps: Record<Phase, StepInput[]>;
  tested: Record<Phase, boolean>;
  notTested: string[];
  /** Names of the package and everything that came with it. */
  installed: string[];
};

type StepRequest = {
  phase: Phase;
  tool: ToolName;
  reason: string;
  script?: string;
  argv: string[];
  seconds: number;
};

export class Scanner {
  readonly #parts: ScannerParts;

  constructor(parts: ScannerParts) {
    this.#parts = parts;
  }

  /** Runs one scan from start to end and saves the result. Throws when it could not finish. */
  async scan(scan: ScanReport, sprite: SpriteRow): Promise<void> {
    const { sandbox, store, registry } = this.#parts;
    if (!sprite.cleanCheckpointId) throw new ScanProblem('The test machine has not been prepared.');

    const run: Run = {
      scan,
      sprite: sprite.name,
      info: await registry.find({ name: scan.package, wanted: scan.version }),
      deadline: Date.now() + LIMITS.scan * 1000,
      steps: { install: [], usage: [] },
      tested: { install: false, usage: false },
      notTested: [],
      installed: [],
    };

    await sandbox.reset(run.sprite, sprite.cleanCheckpointId);
    await sandbox.setNetworkPolicy(run.sprite, 'registry');
    this.#stage(run, 'installing');
    await this.#install(run);

    await sandbox.setNetworkPolicy(run.sprite, 'none');
    this.#stage(run, 'using');
    const { log = console.error } = this.#parts;
    const { comparedFor } = scan;
    // An older version is used with the scripts of the newer one, and nobody reads an explanation of it.
    const llm = comparedFor ? null : this.#parts.llm;
    const tools = this.#tools(run);
    const secondsLeft = () => secondsUntil(run.deadline);
    const explored = comparedFor
      ? await replay({ steps: store.report(comparedFor.id)?.steps ?? [], tools, secondsLeft })
      : await explore({ subject: run.info, tools, llm, secondsLeft, log });
    run.tested.usage = explored.tested;
    this.#describeGaps(run, explored.coverage, explored.tested);

    this.#stage(run, 'reviewing');
    const install = this.#evaluate(run, 'install');
    const usage = this.#evaluate(run, 'usage');
    const result = overallResult({ install, usage, coverage: explored.coverage });
    const explanation = await explain({
      llm,
      name: scan.package,
      verdict: result.verdict,
      findings: [
        ...install.findings.map((finding) => ({ ...finding, phase: 'install' as const })),
        ...usage.findings.map((finding) => ({ ...finding, phase: 'usage' as const })),
      ].filter((finding) => finding.tag !== null),
      timeoutMs: Math.min(40, secondsUntil(run.deadline)) * 1000,
      log,
    });
    store.finishScan(scan.id, {
      installVerdict: install.verdict,
      usageVerdict: usage.verdict,
      ...result,
      explanation,
      coverage: explored.coverage,
      notTested: run.notTested,
      compareWith: comparedFor ? null : run.info.olderVersion,
    });
    this.#parts.onChange(scan.id);
  }

  // --- Install ------------------------------------------------------------

  async #install(run: Run): Promise<void> {
    const { sandbox } = this.#parts;
    const { info } = run;
    let target = `${info.name}@${info.version}`;
    const flags = [...NPM_FLAGS];
    if (info.demo) {
      for (const file of DEMO_FILES) {
        await sandbox.writeFile(
          run.sprite,
          `${DEMO_ON_SPRITE}/${file}`,
          readFileSync(new URL(file, DEMO_FOLDER)),
        );
      }
      // Copies the folder the way npm would unpack a published package, instead of linking to it.
      flags.push('--install-links');
      target = DEMO_ON_SPRITE;
    }

    const { recording, input } = await this.#step(run, {
      phase: 'install',
      tool: 'install',
      reason: 'Install the exact version in an empty project, with its install scripts switched on.',
      argv: [...NPM, 'install', ...flags, '--', target],
      seconds: LIMITS.install,
    });

    // Judge what was seen so far, so that a failed scan still shows its evidence.
    if (recording.timedOut) throw new ScanProblem('The install took too long and was stopped.');
    if (recording.exitCode !== 0)
      throw new ScanProblem(`npm could not install it here. ${npmError(recording)}`.trim());
    const manifest = await sandbox.readFile(run.sprite, `${PROJECT}/node_modules/${info.name}/package.json`);
    if ((JSON.parse(manifest.toString()) as { version?: string }).version !== info.version) {
      throw new ScanProblem('npm installed another version than the one that was asked for.');
    }

    const ran = input.activity.installScripts.some((script) =>
      script.folder.endsWith(`/node_modules/${info.name}`),
    );
    run.tested.install = info.installScripts.length === 0 || ran;
    if (!run.tested.install)
      run.notTested.push('Its install script did not run, so what it does is unknown.');
    this.#evaluate(run, 'install');
  }

  // --- Use ----------------------------------------------------------------

  #tools(run: Run): UsageTools {
    let scripts = 0;
    const use = async (request: Omit<StepRequest, 'phase'>) => {
      const { recording, input } = await this.#step(run, { phase: 'usage', ...request });
      const outcome: Outcome = {
        ok: recording.exitCode === 0,
        timedOut: recording.timedOut,
        output: [recording.stdout, recording.stderr].join('\n').trim().slice(0, 4000),
        evidence: evaluatePhase({
          phase: 'usage',
          packageName: run.info.name,
          installed: run.installed,
          steps: [input],
          tested: true,
        })
          .findings.filter((finding) => finding.tag !== null)
          .slice(0, 10)
          .map((finding) => `${finding.note} (${finding.target})`),
      };
      return { outcome, output: parseOutput(recording.output) };
    };

    return {
      runImport: async (reason) => {
        const { outcome, output } = await use({
          tool: 'run_import',
          reason,
          argv: ['node', '/opt/taste/run-import.mjs', run.info.name],
          seconds: LIMITS.import,
        });
        return {
          ...outcome,
          functions: names(output.functions),
          form: typeof output.form === 'string' ? output.form : null,
        };
      },
      runCli: async (reason) => {
        const command = run.info.commands[0];
        if (!command) return { ok: false, timedOut: false, output: 'It adds no command.', evidence: [] };
        const argv = [`${PROJECT}/node_modules/.bin/${command}`, '--help'];
        return (await use({ tool: 'run_cli', reason, argv, seconds: LIMITS.cli })).outcome;
      },
      runUsageScript: async (reason, code) => {
        // Never in the project folder: the package could have put a link there, and we write as root.
        const path = `/opt/taste-loader/usage-${++scripts}.mjs`;
        await this.#parts.sandbox.writeFile(run.sprite, path, code);
        const { outcome, output } = await use({
          tool: 'run_usage_script',
          reason,
          script: code,
          argv: ['node', '/opt/taste/run-usage.mjs', run.info.name, path],
          seconds: LIMITS.script,
        });
        return { ...outcome, called: names(output.called) };
      },
      finish: (reason) => {
        const step = {
          phase: 'usage',
          tool: 'finish',
          reason,
          script: null,
          exitCode: null,
          timedOut: false,
        } as const;
        this.#parts.store.addStep(run.scan.id, { ...step, durationMs: 0 });
        this.#parts.onChange(run.scan.id);
      },
    };
  }

  #describeGaps(run: Run, coverage: Coverage | null, tested: boolean): void {
    if (!tested) run.notTested.push('It could not be loaded or started here, so using it was not tested.');
    else if (!coverage)
      run.notTested.push('It could not be loaded as a library, so only its command was tried, with --help.');
    else if (coverage.untested.length > 0) {
      const some = coverage.untested.slice(0, 10).join(', ');
      const more = coverage.untested.length > 10 ? ` and ${coverage.untested.length - 10} more` : '';
      run.notTested.push(`These functions were never called: ${some}${more}.`);
    }
    if (run.info.commands.length > 1) run.notTested.push('Only its first command was considered.');
  }

  // --- Shared -------------------------------------------------------------

  async #step(run: Run, request: StepRequest): Promise<{ recording: Recording; input: StepInput }> {
    const { sandbox, store } = this.#parts;
    const { phase } = request;
    const number = run.steps[phase].length + 1;
    const recording = await sandbox.run(run.sprite, {
      name: `${phase}-${number}`,
      argv: request.argv,
      timeoutSeconds: this.#secondsLeft(run, request.seconds),
    });
    await sandbox.killAll(run.sprite);

    const stepId = store.addStep(run.scan.id, {
      phase,
      tool: request.tool,
      reason: request.reason,
      script: request.script ?? null,
      exitCode: recording.exitCode,
      timedOut: recording.timedOut,
      durationMs: recording.durationMs,
    });
    if (recording.trace === null)
      throw new ScanProblem('It did so much that the recording became too large to read.');

    const activity = readActivity({
      trace: recording.trace,
      envLog: recording.envLog,
      marker: recording.baitMarker,
      phase,
    });
    const input = { stepId, activity, baitCopies: recording.baitCopies };
    const gap =
      'It wrote so many files that not all of them could be searched for copies of the fake secrets.';
    if (!recording.baitSearchComplete && !run.notTested.includes(gap)) run.notTested.push(gap);
    if (phase === 'install') run.installed = installedPackages(activity.files.map((file) => file.path));
    run.steps[phase].push(input);
    this.#evaluate(run, phase);
    return { recording, input };
  }

  #evaluate(run: Run, phase: Phase): PhaseResult {
    const result = evaluatePhase({
      phase,
      packageName: run.info.name,
      installed: run.installed,
      steps: run.steps[phase],
      tested: run.tested[phase],
    });
    this.#parts.store.setEvidence(run.scan.id, phase, result.findings.slice(0, MOST_EVIDENCE));
    this.#parts.onChange(run.scan.id);
    return result;
  }

  #stage(run: Run, stage: 'installing' | 'using' | 'reviewing'): void {
    this.#parts.store.setStage(run.scan.id, stage);
    this.#parts.onChange(run.scan.id);
  }

  #secondsLeft(run: Run, wanted: number): number {
    const left = Math.floor(secondsUntil(run.deadline));
    if (left < 5) throw new ScanProblem(`It took longer than ${LIMITS.scan / 60} minutes.`);
    return Math.min(wanted, left);
  }
}

const secondsUntil = (deadline: number): number => (deadline - Date.now()) / 1000;

/** Every package that npm unpacked, including the ones inside other packages. */
function installedPackages(paths: string[]): string[] {
  const names = new Set<string>();
  for (const path of paths) {
    for (const [, name] of path.matchAll(/\/node_modules\/((?:@[\w.-]+\/)?\w[\w.-]*)(?=\/)/g))
      if (name) names.add(name);
  }
  return [...names];
}

/** npm's own error line. It can contain text from the package, so it is only ever shown as plain text. */
function npmError(recording: Recording): string {
  const lines = recording.stderr
    .split('\n')
    .filter((line) => /^npm (error|ERR!)/.test(line))
    .map((line) => line.replace(/^npm (error|ERR!)\s*/, '').trim())
    .filter((line) => line && !/^(A complete log|code |path |command |errno )/.test(line));
  return (lines[0] ?? '').slice(0, 200);
}

/** What our runner wrote next to the package. The package could have changed it, so check every part. */
function parseOutput(text: string | null): Record<string, unknown> {
  try {
    const value = JSON.parse(text ?? '') as unknown;
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function names(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((name): name is string => typeof name === 'string' && name.length <= 100).slice(0, 400);
}
