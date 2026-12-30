import { parseArgs } from 'node:util';
import {
  isExactVersion,
  isValidPackageName,
  type PackageSpec,
  packagePath,
  parsePackageSpec,
  type ScanReport,
  type ScanSummary,
  type Stage,
} from '@taste/shared';
import { age, paint, plain, reportLines, type Style } from './print.ts';
import { checkServer, type Io, isExpired, Problem, refresh, Settings, signIn } from './session.ts';

export const HELP = `Test an npm package on a throwaway computer before it touches yours.

  taste check <package[@version]>   show what the package does
  taste add <package[@version]>     show it, then install that exact version
  taste login | logout | whoami

  --fresh           ignore a saved result and test again
  --json            print the result for a program to read
  --server <url>    with login: use another TasteTester server
  -- <npm options>  with add: passed on to npm install, for example -- --save-dev

"check" ends with 0 when nothing suspicious was seen, and with 1 for anything else.
"add" ends with 0 only when the package was installed. Problems with the command itself end with 2.`;

/** Everything the command needs from the outside, so tests can replace it. */
export type World = Io & {
  argv: string[];
  home: string;
  version: string;
  style: Style;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Shows a line that is replaced by the next one. Does nothing when nobody is watching. */
  status: (line: string | null) => void;
  /** Asks a yes-or-no question. Null when there is nobody to answer. */
  confirm: ((question: string) => Promise<boolean>) | null;
  npm: (args: string[], json: boolean) => Promise<number>;
  openPage: (url: string) => void;
};

const POLL_MS = 2000;
const LONGEST_WAIT_MS = 30 * 60 * 1000;

const STAGE_TEXT: Record<Stage, string> = {
  waiting: 'Waiting for a free test machine',
  resetting: 'Resetting the test machine to a clean copy',
  installing: 'Installing the package there',
  using: 'Using the package with the network cut off',
  reviewing: 'Scoring what was recorded',
  finished: 'Finished',
};

export async function run(world: World): Promise<number> {
  try {
    return await new Command(world).run();
  } catch (error) {
    world.status(null);
    if (!(error instanceof Problem)) throw error;
    world.err(error.message);
    return 2;
  }
}

type Flags = { fresh: boolean; json: boolean };
type Found = { report: ScanReport; saved: boolean };

class Command {
  readonly #world: World;
  readonly #settings: Settings;

  constructor(world: World) {
    this.#world = world;
    this.#settings = new Settings(world.home);
  }

  async run(): Promise<number> {
    const { world } = this;
    const split = world.argv.indexOf('--');
    const own = split === -1 ? world.argv : world.argv.slice(0, split);
    const forNpm = split === -1 ? [] : world.argv.slice(split + 1);
    const { values, positionals } = this.#parse(own);
    const [command, name, ...rest] = positionals;

    if (values.version) {
      world.out(world.version);
      return 0;
    }
    if (values.help || !command) {
      world.out(HELP);
      return command || values.help ? 0 : 2;
    }
    if (rest.length > 0) throw new Problem('One package at a time, please.');
    if (values.server && command !== 'login') throw new Problem('--server only works with taste login.');
    if (forNpm.length > 0 && command !== 'add') throw new Problem('Options after -- are only for taste add.');
    const flags = { fresh: values.fresh === true, json: values.json === true };

    switch (command) {
      case 'login':
        return this.#login(values.server);
      case 'logout':
        this.#settings.update({ tokens: undefined });
        world.out('Signed out on this computer.');
        return 0;
      case 'whoami':
        return this.#whoami(flags);
      case 'check':
        return this.#check(this.#spec(name), flags);
      case 'add':
        return this.#add(this.#spec(name), flags, forNpm);
      default:
        throw new Problem(`There is no "taste ${plain(command)}". Run taste --help.`);
    }
  }

  // --- Commands -----------------------------------------------------------

  async #login(server: string | undefined): Promise<number> {
    if (server)
      this.#settings.update({ server: checkServer(server), tokens: undefined, clientId: undefined });
    const { clientId } = await this.#api<{ clientId: string | null }>('/api/cli');
    if (!clientId) throw new Problem(`Signing in is not set up on ${this.#settings.server}.`);
    const c = paint(this.world.style);
    const tokens = await signIn({
      io: this.world,
      clientId,
      show: (code, page, direct) => {
        this.world.out(`Open this page:   ${plain(page)}`);
        this.world.out(`Your code there:  ${c('bold', plain(code))}`);
        if (direct.startsWith('https://')) this.world.openPage(direct);
        this.world.status('Waiting for you to confirm the code');
      },
    });
    this.world.status(null);
    this.#settings.update({ clientId, tokens });
    const user = await this.#me();
    this.world.out(user ? `Signed in as ${plain(user)}.` : 'Signed in.');
    return 0;
  }

  async #whoami({ json }: Flags): Promise<number> {
    const email = this.#settings.tokens ? await this.#me() : null;
    if (json) this.world.out(JSON.stringify({ email, server: this.#settings.server }));
    else
      this.world.out(
        email ? `${plain(email)} on ${this.#settings.server}` : 'Not signed in. Run taste login.',
      );
    return email ? 0 : 1;
  }

  async #check(spec: PackageSpec, flags: Flags): Promise<number> {
    const found = await this.#find(spec, flags);
    if (flags.json) this.world.out(this.#json(found));
    else this.#show(found);
    return found.report.status === 'done' && found.report.verdict === 'green' ? 0 : 1;
  }

  async #add(spec: PackageSpec, flags: Flags, forNpm: string[]): Promise<number> {
    const { world } = this;
    const found = await this.#find(spec, flags);
    const { report } = found;
    if (!flags.json) this.#show(found);

    const stop = (why: string): number => {
      if (flags.json) world.out(this.#json(found, { installed: false, why }));
      else world.err(why);
      return 1;
    };
    if (report.demo) return stop('This demo package is not on npm, so there is nothing to install.');

    // Only a finished scan with a green result may continue without asking. Everything else is a question.
    const green = report.status === 'done' && report.verdict === 'green';
    if (!green) {
      if (flags.json || !world.confirm)
        return stop('Nothing was installed, because nobody was there to decide.');
      if (!(await world.confirm(`Install ${plain(report.package)}@${plain(report.version)} anyway?`))) {
        return stop('Nothing was installed.');
      }
    }

    const skipScripts = report.status !== 'done' || report.installVerdict !== 'green';
    if (skipScripts)
      world.err('Its install scripts are switched off, because the test could not clear them.');
    const args = [
      'install',
      ...forNpm,
      ...(skipScripts ? ['--ignore-scripts'] : []),
      '--',
      `${report.package}@${report.version}`,
    ];
    const code = await world.npm(args, flags.json);
    if (flags.json)
      world.out(this.#json(found, { installed: code === 0, installScripts: skipScripts ? 'off' : 'on' }));
    if (code !== 0) world.err(`npm install ended with error ${code}.`);
    return code === 0 ? 0 : 1;
  }

  // --- Getting a result ----------------------------------------------------

  async #find(spec: PackageSpec, { fresh }: Flags): Promise<Found> {
    const { world } = this;
    world.status('Looking up the package');
    const text = `${spec.name}@${spec.wanted}`;
    // Reading saved results needs no login.
    const lookup = await this.#api<{ package: string; version: string; saved: ScanSummary | null }>(
      `/api/lookup?package=${encodeURIComponent(text)}`,
    );
    const exact = `${lookup.package}@${lookup.version}`;
    if (lookup.saved && !fresh) {
      const report = await this.#api<ScanReport>(`/api/scans/${lookup.saved.id}`);
      world.status(null);
      return { report: this.#sameVersion(report, exact), saved: true };
    }
    if (!this.#settings.tokens) {
      throw new Problem(
        `${exact} ${fresh ? 'can only be tested again' : 'has no saved result yet. You can test it'} after you sign in: taste login`,
      );
    }
    const asked = await this.#api<{ kind: string; scan: ScanSummary }>('/api/scans', {
      package: exact,
      fresh,
    });
    const report = this.#sameVersion(await this.#wait(asked.scan.id), exact);
    return { report, saved: asked.kind === 'saved' };
  }

  async #wait(id: string): Promise<ScanReport> {
    const { world } = this;
    const stopAt = world.now() + LONGEST_WAIT_MS;
    let failures = 0;
    while (world.now() < stopAt) {
      try {
        const report = await this.#api<ScanReport>(`/api/scans/${encodeURIComponent(id)}`);
        failures = 0;
        if (report.status === 'done' || report.status === 'failed') {
          world.status(null);
          return report;
        }
        const ahead = report.queuePosition ? `, ${report.queuePosition} ahead` : '';
        world.status(`${STAGE_TEXT[report.stage] ?? 'Working'}${ahead}`);
      } catch (error) {
        // One lost request is no reason to give up on a test that is still running.
        if (++failures >= 5) throw error;
      }
      await world.sleep(POLL_MS);
    }
    throw new Problem(`This takes unusually long. Look at it later: ${this.#settings.server}/scans/${id}`);
  }

  /** What gets installed must be exactly what was asked for and tested: one valid name and one exact version. */
  #sameVersion(report: ScanReport, exact: string): ScanReport {
    const valid = isValidPackageName(report.package) && isExactVersion(report.version);
    if (!valid || `${report.package}@${report.version}` !== exact) {
      throw new Problem('The server answered with another package than the one you asked for.');
    }
    return report;
  }

  #show({ report, saved }: Found): void {
    const { world } = this;
    if (saved && report.finishedAt) {
      world.out(
        `Showing a saved result from ${age(report.finishedAt, world.now())}. Use --fresh to test again.`,
      );
    }
    for (const line of reportLines(report, this.#link(report), world.style)) world.out(line);
  }

  #json({ report, saved }: Found, more: Record<string, unknown> = {}): string {
    return JSON.stringify({ ...report, saved, url: this.#link(report), ...more });
  }

  #link(report: ScanReport): string {
    const path =
      report.status === 'done' ? packagePath(report.package, report.version) : `/scans/${report.id}`;
    return this.#settings.server + path;
  }

  // --- Server ---------------------------------------------------------------

  async #me(): Promise<string | null> {
    return (await this.#api<{ user: { email: string } | null }>('/api/me')).user?.email ?? null;
  }

  async #api<T>(path: string, body?: unknown): Promise<T> {
    let response = await this.#send(path, body, await this.#token());
    if (response.status === 401 && this.#settings.tokens) {
      response = await this.#send(path, body, await this.#token(true));
    }
    const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) return answer as T;
    if (response.status === 401) throw new Problem('You are not signed in any more. Run taste login.');
    throw new Problem(
      typeof answer.error === 'string'
        ? plain(answer.error)
        : `The server answered with an error (HTTP ${response.status}).`,
    );
  }

  async #send(path: string, body: unknown, token: string | null): Promise<Response> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': `taste/${this.world.version}`,
    };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body) headers['content-type'] = 'application/json';
    try {
      return await this.world.fetch(this.#settings.server + path, {
        method: body ? 'POST' : 'GET',
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(45_000),
      });
    } catch {
      throw new Problem(`${this.#settings.server} could not be reached. Check your connection.`);
    }
  }

  /** Renews the token when it is about to run out, or when the server refused it. */
  async #token(renew = false): Promise<string | null> {
    const { tokens, clientId } = this.#settings;
    if (!tokens) return null;
    if (!clientId || !(renew || isExpired(tokens.accessToken, this.world.now()))) return tokens.accessToken;
    const fresh = await refresh(this.world, clientId, tokens.refreshToken);
    this.#settings.update({ tokens: fresh ?? undefined });
    return fresh?.accessToken ?? null;
  }

  // --- Arguments --------------------------------------------------------------

  #parse(argv: string[]) {
    try {
      return parseArgs({
        args: argv,
        allowPositionals: true,
        options: {
          fresh: { type: 'boolean' },
          json: { type: 'boolean' },
          server: { type: 'string' },
          help: { type: 'boolean', short: 'h' },
          version: { type: 'boolean', short: 'v' },
        },
      });
    } catch (error) {
      throw new Problem(`${plain((error as Error).message.split('\n')[0] ?? '')} Run taste --help.`);
    }
  }

  #spec(name: string | undefined): PackageSpec {
    if (!name) throw new Problem('Which package? For example: taste check cool-dates');
    const spec = parsePackageSpec(name);
    if (!spec.ok) throw new Problem(spec.error);
    return spec.value;
  }

  get world(): World {
    return this.#world;
  }
}
