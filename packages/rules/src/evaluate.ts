import type { Evidence, Phase, Verdict } from '@taste/shared';
import type { Activity, Actor, FileUse, FileUseKind } from '@taste/trace';
import {
  DOWNLOAD_TOOLS,
  HARMLESS_HOSTS,
  HOME,
  NORMAL_FOR_PROGRAM,
  NORMAL_HOSTS,
  NORMAL_PATHS,
  OPENS_FOR_ITSELF,
  OTHER_PLACES,
  PLANTED_VARIABLES,
  type Place,
  PRIVATE_PLACES,
  PROJECT,
  SANDBOX_CONTROLS,
  SECRET_VARIABLE,
  SHELL_PARENTS,
  SHELLS,
} from './settings.ts';

export type StepInput = {
  stepId: number | null;
  activity: Activity /** Files that held a copy of a bait value. */;
  baitCopies: string[];
};
export type PhaseInput = {
  phase: Phase;
  packageName: string;
  steps: StepInput[];
  /** Names of the package and everything that was installed with it. */
  installed?: string[];
  /** False when the phase could not really be tested. Such a phase is never green. */
  tested: boolean;
};

/** What a finding is about, the most important first. Findings about the same thing share one tag. */
const TOPICS = [
  'planted',
  'hiding',
  'controls',
  'private',
  'variable',
  'server',
  'command',
  'tool',
  'place',
  'running',
  'old_code',
  'script',
] as const;
export type Topic = (typeof TOPICS)[number];

export type Finding = Omit<Evidence, 'id' | 'phase'> & {
  /** Null for something that is only worth noting. */
  topic: Topic | null;
  /** For files: which place it was, and what was done there. */
  place?: Place;
  use?: 'look' | 'read' | 'change';
  /** For tools: which one. */
  tool?: string;
  /** For what only attacks do: the sentence that says so. */
  alarm?: string;
};
/** "alarm" says in one sentence what only an attack would do. */
export type PhaseResult = { verdict: Verdict; alarm: string | null; findings: Finding[] };

export const EVERY_VARIABLE = 'every environment variable';

/** Turns what happened into findings, tags and a verdict. It has no other inputs, so it is easy to check. */
export function evaluatePhase(input: PhaseInput): PhaseResult {
  const findings = input.steps.flatMap((step) => findingsFor(step, input));
  return judge(findings, input.phase, input.tested);
}

export function judge(all: Finding[], phase: Phase, tested: boolean): PhaseResult {
  const findings = merge(all);
  giveTags(findings, phase);
  findings.sort(byImportance);
  const alarm = findAlarm(findings, phase);
  // Many ordinary packages run an install script, so that alone is mentioned but changes nothing.
  const notable = findings.some((finding) => finding.topic && finding.topic !== 'script');
  return {
    verdict: alarm ? 'red' : notable ? 'yellow' : tested ? 'green' : 'not_tested',
    alarm,
    findings,
  };
}

export function byImportance(a: Finding, b: Finding): number {
  const rank = ({ topic }: Finding) => (topic ? TOPICS.indexOf(topic) : TOPICS.length);
  return rank(a) - rank(b);
}

// --- Tags ---------------------------------------------------------------------

function giveTags(findings: Finding[], phase: Phase): void {
  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    if (!finding.topic) continue;
    const about = `${finding.topic} ${finding.place?.read ?? finding.tool ?? ''}`;
    groups.set(about, [...(groups.get(about) ?? []), finding]);
  }
  for (const group of groups.values()) {
    const tag = `${words(group)}${suffix(phase)}`;
    for (const finding of group) finding.tag = tag;
  }
}

export const suffix = (phase: Phase): string => (phase === 'install' ? ' on install' : '');

/** What a package does, as a fact. It must also be fair to a package that does it for a good reason. */
function words(group: Finding[]): string {
  const targets = [...new Set(group.map((finding) => finding.target))];
  switch (group[0]?.topic) {
    case 'planted':
      return 'Copies a planted secret';
    case 'hiding':
      return 'Hides from the recording';
    case 'controls':
      return 'Reaches for the controls of the test machine';
    case 'private':
    case 'place': {
      const strongest = (['change', 'read', 'look'] as const).find((use) => group.some((f) => f.use === use));
      return group[0]?.place?.[strongest ?? 'look'] ?? '';
    }
    case 'variable':
      return targets.includes(EVERY_VARIABLE)
        ? `Copies ${EVERY_VARIABLE}`
        : `Asks for ${counted(targets, 'variable')}`;
    case 'server':
      return `Contacts ${counted(targets, 'server')}`;
    case 'command':
      return 'Runs shell commands';
    case 'tool':
      return `Starts ${group[0]?.tool}`;
    case 'running':
      return 'Keeps running in the background';
    case 'old_code':
      return 'Uses old 32-bit code';
    default:
      return 'Runs a script';
  }
}

/** "a.com and 2 more servers". The names come from the package, so a very long one is cut. */
export function counted([first = '', ...more]: string[], what: string): string {
  const name = first.length > 60 ? `${first.slice(0, 59)}…` : first;
  if (more.length === 0) return name;
  return `${name} and ${more.length} more ${what}${more.length === 1 ? '' : 's'}`;
}

// --- The alarm ----------------------------------------------------------------

/**
 * Tags are facts that can have a good reason. This is for what has none: using a secret that we planted, hiding, or
 * taking something private and also going to a server that has nothing to do with it.
 */
function findAlarm(findings: Finding[], phase: Phase): string | null {
  const planted = findings.find((finding) => finding.topic === 'planted');
  if (planted?.alarm) return planted.alarm;

  const taken = findings.filter(isTaken);
  const servers = findings.filter((finding) => finding.topic === 'server');
  for (const secret of taken) {
    const stranger = servers.find((server) => !belongsTo(server.target, ownersOf(secret)));
    if (stranger) return `It ${didWith(secret)} and tried to contact ${stranger.target}.`;
  }

  const hides = findings.find((finding) => finding.alarm);
  if (hides?.alarm) return hides.alarm;
  // Nothing private is needed just to install a package.
  const early = taken.find((finding) => finding.place && !finding.place.settings);
  return phase === 'install' && early ? `It ${didWith(early)} while it was only being installed.` : null;
}

/** True for a private file that it opened or changed, and for a variable that held one of our fake secrets. */
function isTaken({ topic, use, target }: Finding): boolean {
  if (topic === 'private') return use === 'read' || use === 'change';
  return topic === 'variable' && (target === EVERY_VARIABLE || Object.hasOwn(PLANTED_VARIABLES, target));
}

const ownersOf = (secret: Finding): string[] =>
  secret.place ? (secret.place.servers ?? []) : (PLANTED_VARIABLES[secret.target] ?? []);

function belongsTo(server: string, owners: string[]): boolean {
  const host = server.replace(/:\d+$/, '').toLowerCase();
  return owners.some((owner) => host === owner || host.endsWith(`.${owner}`));
}

function didWith({ topic, use, target }: Finding): string {
  if (target === EVERY_VARIABLE) return `copied ${EVERY_VARIABLE}`;
  if (topic === 'variable') return `asked for ${target}`;
  return `${use === 'change' ? 'changed' : 'opened'} ${target}`;
}

// --- Findings -----------------------------------------------------------------

function findingsFor(step: StepInput, input: PhaseInput): Finding[] {
  const { activity } = step;
  const found: Finding[] = [];
  const add = (
    topic: Topic | null,
    type: Finding['type'],
    target: string,
    by: Actor | string,
    note: string,
    more: Partial<Finding> = {},
  ) => {
    found.push({
      topic,
      tag: null,
      stepId: step.stepId,
      type,
      target: friendlyPath(target),
      process: typeof by === 'string' ? by : actorName(by),
      blocked: false,
      note,
      ...more,
    });
  };
  const controls = {
    alarm: 'It tried to reach the controls of the test machine.',
    blocked: true,
  };

  for (const script of activity.installScripts) {
    const owner = /node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(script.folder)?.[1] ?? 'the package';
    add('script', 'script', script.command, owner, `${owner} runs this command when it is installed.`);
  }

  // --- Files. npm's own reads are its normal work. The package's are what we care about.
  const files = activity.files.filter((file) => file.by.origin === 'package');
  const tried = new Set(files.map((file) => file.path));
  const own = [input.packageName, ...(input.installed ?? [])];
  for (const file of files) {
    const use = USE[file.kind];
    const did = VERB[file.kind];
    const place = privatePlace(file.path);
    if (SANDBOX_CONTROLS.path.test(file.path)) {
      const note = 'Tried to reach the controls of the test machine itself.';
      add('controls', 'escape', file.path, file.by, note, { ...controls, blocked: !file.ok });
    } else if (place?.settings && isNormalForProgram(file)) {
      add(null, 'file', file.path, file.by, 'The package started npm, and npm read its own settings file.');
    } else if (place?.settings) {
      const note = `${did} npm's settings file, which can also hold a token.${details(file)}`;
      add('private', 'file', file.path, file.by, note, { place, use });
    } else if (place && opensForItself(file)) {
      const path = file.path.replace(/^\/proc\/\d+\//, '/proc/<number>/');
      const note = `The package started ${file.by.program}, which opens this for itself and does not pass it on.`;
      add(null, 'file', path, file.by, note);
    } else if (place && !isNormalForProgram(file)) {
      const note = `${did} a place where secrets are kept.${details(file)}`;
      add('private', 'file', file.path, file.by, note, { place, use });
    } else if (!place && !isNormal(file, tried) && !isOwnPlace(file.path, own)) {
      const where =
        file.path === HOME && file.kind === 'list'
          ? 'everything in the home folder'
          : file.path.startsWith(`${HOME}/`) || file.path === HOME
            ? 'something in the home folder, outside of the project'
            : 'a system folder that most packages leave alone';
      const other = OTHER_PLACES.find(({ where: pattern }) => pattern.test(file.path));
      add('place', 'file', file.path, file.by, `${did} ${where}.${details(file)}`, {
        ...(other && { place: other }),
        use,
      });
    }
  }
  for (const path of step.baitCopies) {
    const note = 'This file holds a copy of one of the fake secrets we planted.';
    const alarm = `It copied one of the fake secrets that we planted into ${friendlyPath(path)}.`;
    add('planted', 'secret', path, input.packageName, note, { alarm });
  }
  for (const { where, text, by } of activity.baitUses) {
    const what = where === 'command' ? 'command' : 'hostname';
    const note = `This ${what} contains one of the fake secrets we planted.`;
    const alarm = `It put one of the fake secrets that we planted into a ${what}.`;
    add('planted', 'secret', text, by, note, { alarm, blocked: where === 'hostname' });
  }

  // --- Network. Here npm counts as well: a dependency can point to a download from anywhere.
  const named = new Set<string>();
  for (const lookup of activity.lookups) {
    if (lookup.host === null) {
      const note =
        'Looked up a server in a way that hides its name from the recording. The test machine blocked it.';
      add('server', 'network', 'a server that hides its name', lookup.by, note, { blocked: true });
      continue;
    }
    named.add(lookup.host);
    addServer(lookup.host, null, lookup.by);
  }
  for (const connection of activity.connections) {
    if (connection.host && named.has(connection.host)) continue;
    if (/^(127\.|::1$|0\.0\.0\.0$|::$)/.test(connection.address)) continue;
    addServer(connection.host ?? connection.address, connection.port, connection.by);
  }
  function addServer(host: string, port: number | null, by: Actor) {
    if (HARMLESS_HOSTS.some((pattern) => pattern.test(host))) return;
    if (SANDBOX_CONTROLS.host.test(host) || SANDBOX_CONTROLS.address.test(host)) {
      add(
        'controls',
        'escape',
        host,
        by,
        'Tried to reach the controls of the test machine itself.',
        controls,
      );
      return;
    }
    if (NORMAL_HOSTS.some((pattern) => pattern.test(host))) {
      if (input.phase === 'usage') {
        const note =
          'Tried to contact npm, for example to look for a newer version. The test machine blocked it.';
        add(null, 'network', host, by, note, { blocked: true });
      } else if (by.origin === 'package') {
        const note = `Contacted ${host} by itself while it was installed. Some packages fetch their files that way.`;
        add(null, 'network', host, by, note);
      }
      return;
    }
    const target = port === null || port === 443 ? host : `${host}:${port}`;
    add('server', 'network', target, by, 'Tried to contact this server. The test machine blocked it.', {
      blocked: true,
    });
  }

  // --- Programs. They can be started under another name, so the file counts as well as the name.
  for (const program of activity.programs) {
    if (program.by.origin !== 'package') continue;
    const names = [programName(program.path), programName(program.argv[0])];
    const shown = names[0] === names[1] ? program.argv : [program.path, ...program.argv.slice(1)];
    const line = shown.join(' ').slice(0, 300);
    const failed = program.ok ? '' : ' It is not installed on the test machine.';
    const tool = names.find((name) => DOWNLOAD_TOOLS.has(name));
    if (tool) {
      const note = `Started ${tool}, a tool that can send or download files.${failed}`;
      add('tool', 'process', line, program.by, note, { tool });
    } else if (program.program === 'npm') {
      // npm itself is a shell script that starts Node.js. One line is enough for both.
      if (program.by.program !== 'npm') add(null, 'process', line, program.by, 'Started npm by itself.');
    } else if (names.some((name) => SHELLS.has(name)) && !SHELL_PARENTS.has(program.by.program ?? '')) {
      // Node.js starts a shell even for a simple command, so the shell itself means little. What matters is
      // whether it runs one plain command, or something that is harder to see through.
      if (isPlainCommand(program.argv)) {
        const note = 'Ran one plain command, through a shell as Node.js often does.';
        add(null, 'process', line, program.by, note);
      } else {
        const note = `Ran this in a shell, which can do several things at once.${failed}`;
        add('command', 'process', line, program.by, note);
      }
    }
  }
  for (const by of activity.hidChild) {
    const note =
      'Started a program in a way that keeps it out of the recording. What that program did is unknown.';
    const alarm = 'It started a program in a way that hides it from the recording.';
    add('hiding', 'escape', 'a hidden program', by, note, { alarm });
  }
  for (const by of activity.forbidden) {
    const note =
      'Used old 32-bit system calls. The test machine stops those, so what it would have done is unknown.';
    add('old_code', 'process', by.command, by, note, { blocked: true });
  }
  for (const command of activity.leftRunning) {
    const note = 'Left this program running in the background after it had finished.';
    add('running', 'process', command, input.packageName, note);
  }

  // --- Environment variables. The package can tamper with this record, so not finding any proves nothing.
  const asText = new Set(activity.env.filter((read) => read.name === 'toJSON').map((read) => read.file));
  for (const file of asText) {
    const note = 'Turned all environment variables into text, including any secrets.';
    add('variable', 'env', EVERY_VARIABLE, friendlyPath(file), note);
  }
  for (const read of activity.env) {
    if (read.bulk || !SECRET_VARIABLE.test(read.name)) continue;
    const note = 'Asked for an environment variable that usually holds a secret.';
    add('variable', 'env', read.name, friendlyPath(read.file), note);
  }
  return found;
}

const VERB: Record<FileUseKind, string> = {
  check: 'Looked for',
  list: 'Listed',
  read: 'Opened',
  edit: 'Opened',
  write: 'Wrote to',
  change: 'Changed',
};
const USE: Record<FileUseKind, 'look' | 'read' | 'change'> = {
  check: 'look',
  list: 'look',
  read: 'read',
  edit: 'read',
  write: 'change',
  change: 'change',
};
/** What else a reader should know about it. */
function details({ kind, ok }: FileUse): string {
  const writes = kind === 'edit' ? ' It opened it for writing as well, as databases often do.' : '';
  if (ok) return writes;
  return USE[kind] === 'change' ? ' That did not work.' : `${writes} Nothing is there on the test machine.`;
}

function privatePlace(path: string): Place | undefined {
  // Inside its own folder a package may call its files whatever it likes.
  if (path.startsWith(`${PROJECT}/node_modules/`) || /^\/(usr|lib|opt)\//.test(path)) return undefined;
  return PRIVATE_PLACES.find(({ where }) => where.test(path));
}

function isNormal(file: FileUse, tried: Set<string>): boolean {
  const { path, kind } = file;
  if (path === PROJECT || path.startsWith(`${PROJECT}/`)) return true;
  // Compiled programs carry paths from the computer they were built on. Not finding one says nothing, as long
  // as it is not in somebody's home folder.
  const writes = kind === 'edit' || kind === 'write' || kind === 'change';
  if (!file.ok && !writes && !/^\/(home\/tester|root)(\/|$)/.test(path)) return true;
  // Checking that a parent folder exists is part of opening any file. Listing it is not.
  if (['/', '/home', HOME].includes(path)) return kind === 'check';
  if (isNormalForProgram(file)) return true;
  if (writes && /^\/(usr|lib|lib64|bin|sbin|etc|sys)\//.test(path)) return false;
  return NORMAL_PATHS.some((pattern) => pattern.test(path)) || isUpwardSearch(path, tried);
}

function isNormalForProgram({ by, path }: FileUse): boolean {
  const program = (by.program ?? '').replace(/^python[\d.]*$/, 'python');
  return NORMAL_FOR_PROGRAM[program]?.some((pattern) => pattern.test(path)) ?? false;
}

function opensForItself({ by, path }: FileUse): boolean {
  const known = OPENS_FOR_ITSELF[by.program ?? ''];
  return !!known && known.where.test(path) && known.command.test(by.command);
}

/**
 * Many tools look for their settings file in the project folder and then in every folder above it.
 * That passes through the home folder without being interested in it.
 */
function isUpwardSearch(path: string, tried: Set<string>): boolean {
  const levels = [PROJECT, HOME, '/home', ''];
  return levels.slice(1).some((level) => {
    if (!path.startsWith(`${level}/`)) return false;
    const name = path.slice(level.length + 1);
    return levels.every((each) => tried.has(`${each}/${name}`));
  });
}

/** Who did it, in words. Our own runner is not something a reader should have to know. */
function actorName(by: Actor): string {
  if (by.origin === 'npm') return 'npm';
  if (by.command.startsWith('node /opt/taste/run-import.mjs'))
    return 'the package itself, while it was loaded';
  if (by.command.startsWith('node /opt/taste/run-usage.mjs')) return 'the package itself, while it was used';
  return by.command;
}

/** True for sh -c "git --version". False when commands are chained, decoded, redirected or read from elsewhere. */
function isPlainCommand(argv: string[]): boolean {
  const command = argv[1] === '-c' ? argv[2] : undefined;
  if (!command || !/^[\w@%+=:,./ "'-]+$/.test(command)) return false;
  return !/^\s*(eval|exec|source|\.|base64|xxd|openssl|python\d?|perl|ruby|node)\s/.test(command);
}

/** Every program may have its own settings and cache, such as ~/.config/its-name or ~/its-name.config.js. */
function isOwnPlace(path: string, names: string[]): boolean {
  const place = (/^\/home\/tester\/(?:\.config\/|\.cache\/|\.local\/(?:share|state)\/|\.)(.+)$/.exec(path) ??
    /^\/home\/tester\/([^/]+)\.config\.\w+$/.exec(path))?.[1]?.toLowerCase();
  if (!place) return false;
  return names
    .flatMap((name) => name.toLowerCase().replace(/^@/, '').split('/'))
    .some((name) => {
      // Very short names would match too much.
      if (name.length < 3 || !place.startsWith(name)) return false;
      return /^(rc)?([./_-]|$)/.test(place.slice(name.length));
    });
}

function programName(program: string | undefined): string {
  return (program ?? '').split('/').at(-1) ?? '';
}

/** Paths as a reader knows them: ~ for the home folder, and nothing about our own set-up. */
function friendlyPath(path: string): string {
  return path
    .replace(`${PROJECT}/node_modules/`, 'node_modules/')
    .replace(`${PROJECT}/`, './')
    .replace(new RegExp(`^${HOME}(?=/|$)`), '~');
}

/** The same thing seen in several steps, or in several ways, is one finding: the strongest one. */
function merge(findings: Finding[]): Finding[] {
  const strength = ['change', 'read', 'look', undefined];
  const unique = new Map<string, Finding>();
  for (const finding of findings) {
    const key = `${finding.topic} ${finding.type} ${finding.target}`;
    const known = unique.get(key);
    if (!known || strength.indexOf(finding.use) < strength.indexOf(known.use))
      unique.set(key, known ? { ...finding, stepId: known.stepId } : finding);
  }
  return [...unique.values()];
}
