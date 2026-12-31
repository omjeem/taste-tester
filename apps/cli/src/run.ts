import { parseArgs } from 'node:util';
import {
  isExactVersion,
  isValidPackageName,
  NO_FACTS,
  noMachineText,
  type PackageFacts,
  type PackageSpec,
  packageFacts,
  packagePath,
  parsePackageSpec,
  type ScanReport,
  type ScanSummary,
  type Stage,
} from '@taste/shared';
import { age, plain, reportLines, type Style, until } from './print.ts';
import { Problem, Settings } from './settings.ts';

export const HELP = `Test an npm package on a throwaway computer before it touches yours.

  taste check <package[@version]>   show what the package does
  taste add <package[@version]>     show it, then install that exact version

  --fresh           ignore a saved result and test again
  --json            print the result for a program to read
  --server <url>    use another TasteTester server (or set TASTE_SERVER)
  -- <npm options>  with add: passed on to npm install, for example -- --save-dev

You need no account. New tests are limited to a number per day, saved results are not.

"check" ends with 0 when nothing unusual was seen, and with 1 for anything else.
"add" ends with 0 only when the package was installed. Problems with the command itself end with 2.`;

/** Everything the command needs from the outside, so tests can replace it. */
export type World = {
  argv: string[];
  home: string;
  /** Another server than the usual one. */
  server: string | undefined;
  version: string;
  style: Style;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Shows a line that is replaced by the next one. Does nothing when nobody is watching. */
  status: (line: string | null) => void;
  /** Asks a yes-or-no question. Null when there is nobody to answer. */
  confirm: ((question: string) => Promise<boolean>) | null;
  npm: (args: string[], json: boolean) => Promise<number>;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

const POLL_MS = 2000;
const LONGEST_WAIT_MS = 30 * 60 * 1000;
/** What is new helps to decide, but the result itself is known by then. */
const LONGEST_COMPARISON_MS = 4 * 60 * 1000;

const STAGE_TEXT: Record<Stage, string> = {
  waiting: 'Waiting for a free test machine',
  resetting: 'Resetting the test machine to a clean copy',
  installing: 'Installing the package there',
  using: 'Using the package with the network cut off',
  reviewing: 'Putting the result together',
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
type Found = { report: ScanReport; saved: boolean; facts: PackageFacts };

class Command {
  readonly #world: World;
  #settings!: Settings;

  constructor(world: World) {
    this.#world = world;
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
    if (forNpm.length > 0 && command !== 'add') throw new Problem('Options after -- are only for taste add.');
    const flags = { fresh: values.fresh === true, json: values.json === true };
    this.#settings = new Settings(world.home, values.server ?? world.server);

    switch (command) {
      case 'check':
        return this.#check(this.#spec(name), flags);
      case 'add':
        return this.#add(this.#spec(name), flags, forNpm);
      default:
        throw new Problem(`There is no "taste ${plain(command)}". Run taste --help.`);
    }
  }

  // --- Commands -----------------------------------------------------------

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
      // Tags are facts, so they only make it a question. For everything else the answer should be no.
      const anyway = report.verdict === 'yellow' ? '' : ' anyway';
      if (!(await world.confirm(`Install ${plain(report.package)}@${plain(report.version)}${anyway}?`))) {
        return stop('Nothing was installed.');
      }
    }

    const skipScripts = report.status !== 'done' || report.installVerdict !== 'green';
    if (skipScripts) {
      const seen = report.installVerdict === 'yellow' || report.installVerdict === 'red';
      const why = seen ? 'of what the install did in the test' : 'the install was not tested';
      world.err(`Its install scripts are switched off, because ${why}.`);
    }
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
    const lookup = await this.#api<{ package: string; version: string; saved: ScanSummary | null }>(
      `/api/lookup?package=${encodeURIComponent(text)}`,
    );
    const exact = `${lookup.package}@${lookup.version}`;
    if (lookup.saved && !fresh) {
      return this.#found(this.#sameVersion(await this.#wait(lookup.saved.id), exact), true);
    }
    const asked = await this.#api<{ kind: string; scan: ScanSummary }>('/api/scans', {
      package: exact,
      fresh,
    });
    const report = this.#sameVersion(await this.#wait(asked.scan.id), exact);
    return this.#found(report, asked.kind === 'saved');
  }

  /** Adds how much the package is used. That is only an extra, so it may be missing. */
  async #found(report: ScanReport, saved: boolean): Promise<Found> {
    const about = `/api/about?package=${encodeURIComponent(report.package)}`;
    const facts = report.demo
      ? NO_FACTS
      : await this.#api<unknown>(about).then(packageFacts.parse, () => NO_FACTS);
    this.world.status(null);
    return { report, saved, facts };
  }

  async #wait(id: string): Promise<ScanReport> {
    const { world } = this;
    const stopAt = world.now() + LONGEST_WAIT_MS;
    let failures = 0;
    let comparingSince: number | null = null;
    while (world.now() < stopAt) {
      let hopeless: string | null = null;
      try {
        const report = await this.#api<ScanReport>(`/api/scans/${encodeURIComponent(id)}`);
        failures = 0;
        const older = report.comparison?.state === 'running' ? report.comparison.version : null;
        if (report.status === 'failed' || (report.status === 'done' && !older)) return report;
        if (report.status === 'done') {
          comparingSince ??= world.now();
          if (world.now() - comparingSince >= LONGEST_COMPARISON_MS) return report;
          world.status(`Testing ${plain(older ?? '')} as well, to see what is new`);
          await world.sleep(POLL_MS);
          continue;
        }
        const stuck = noMachineText(report);
        if (report.testMachines === 'none') hopeless = stuck;
        const ahead = report.queuePosition ? `, ${report.queuePosition} ahead` : '';
        world.status(stuck ?? `${STAGE_TEXT[report.stage] ?? 'Working'}${ahead}`);
      } catch (error) {
        // One lost request is no reason to give up on a test that is still running.
        if (++failures >= 5) throw error;
        // The server wants us to be quiet for a moment, for example because many people share this address.
        const pause = error instanceof Problem && error.retryAt ? error.retryAt - world.now() : 0;
        if (pause > 0) await world.sleep(Math.min(pause, 60_000));
      }
      if (hopeless) throw new Problem(hopeless);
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

  #show({ report, saved, facts }: Found): void {
    const { world } = this;
    if (saved && report.finishedAt) {
      world.out(
        `Showing a saved result from ${age(report.finishedAt, world.now())}. Use --fresh to test again.`,
      );
    }
    const lines = reportLines(report, facts, this.#link(report), world.style, world.now());
    for (const line of lines) world.out(line);
  }

  #json({ report, saved, facts }: Found, more: Record<string, unknown> = {}): string {
    return JSON.stringify({ ...report, ...facts, saved, url: this.#link(report), ...more });
  }

  #link(report: ScanReport): string {
    const path =
      report.status === 'done' ? packagePath(report.package, report.version) : `/scans/${report.id}`;
    return this.#settings.server + path;
  }

  // --- Server ---------------------------------------------------------------

  async #api<T>(path: string, body?: unknown): Promise<T> {
    const { cookie, server } = this.#settings;
    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': `taste/${this.world.version}`,
      ...(cookie && { cookie }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
    };
    let response: Response;
    try {
      response = await this.world.fetch(server + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(45_000),
      });
    } catch {
      throw new Problem(`${server} could not be reached. Check your connection.`);
    }
    this.#settings.keep(response);
    const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) return answer as T;
    if (typeof answer.error !== 'string')
      throw new Problem(`The server answered with an error (HTTP ${response.status}).`);
    const retryAt = response.status === 429 && typeof answer.retryAt === 'number' ? answer.retryAt : null;
    // A message about too many requests already says how long to wait.
    const when =
      retryAt && answer.code !== 'too_many_requests'
        ? ` You can start another one ${until(retryAt, this.world.now())}.`
        : '';
    throw new Problem(plain(answer.error) + when, retryAt);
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
