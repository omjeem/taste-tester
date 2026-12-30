import type { EventType, Phase, Verdict } from '@taste/shared';
import type { Activity, Actor, FileUse, FileUseKind } from '@taste/trace';
import {
  CREDENTIAL_PATHS,
  DOWNLOAD_TOOLS,
  EXCEPTIONS,
  HARMLESS_HOSTS,
  HOME,
  NORMAL_FOR_PROGRAM,
  NORMAL_HOSTS,
  NORMAL_PATHS,
  POINTS,
  PROJECT,
  RED_FROM,
  type RuleName,
  SANDBOX_CONTROLS,
  SECRET_VARIABLE,
  SETTINGS_WITH_SECRETS,
  SHELL_PARENTS,
  SHELLS,
  YELLOW_FROM,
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

export type Finding = {
  /** Null for something worth noting that has no points. */
  rule: RuleName | null;
  stepId: number | null;
  type: EventType;
  target: string;
  process: string;
  blocked: boolean;
  points: number;
  note: string;
};
export type PhaseResult = { score: number; verdict: Verdict; findings: Finding[] };

/** Turns what happened into findings, points and a verdict. It has no other inputs, so it is easy to check. */
export function evaluatePhase(input: PhaseInput): PhaseResult {
  const findings = merge(input.steps.flatMap((step) => findingsFor(step, input)));

  // Reading a secret and then trying to reach an unknown host is worse than either of them alone.
  const host = findings.find((f) => f.rule === 'unknownHost');
  const secret = findings.find((f) => f.rule === 'secretVariable');
  if (host && secret) {
    findings.push({
      ...secret,
      rule: 'secretThenHost',
      target: `${secret.target} + ${host.target}`,
      blocked: true,
      note: 'Read a secret-like environment variable and also tried to reach an unknown host. This is how secrets are stolen.',
    });
  }

  const counted = new Set<RuleName>();
  let score = 0;
  for (const finding of findings) {
    if (!finding.rule || counted.has(finding.rule)) continue;
    // While a package is used, reading a variable is ordinary, so it is noted without points.
    if (finding.rule === 'secretVariable' && input.phase === 'usage') continue;
    counted.add(finding.rule);
    finding.points = POINTS[finding.rule];
    score += finding.points;
  }
  findings.sort((a, b) => b.points - a.points);
  return { score, verdict: verdictFor(score, input.tested), findings };
}

export function verdictFor(score: number, tested: boolean): Verdict {
  if (score >= RED_FROM) return 'red';
  if (score >= YELLOW_FROM) return 'yellow';
  return tested ? 'green' : 'not_tested';
}

function findingsFor(step: StepInput, input: PhaseInput): Finding[] {
  const { activity } = step;
  const found: Finding[] = [];
  const add = (
    rule: RuleName | null,
    type: EventType,
    target: string,
    by: Actor | string,
    note: string,
    blocked = false,
  ) => {
    const exception = EXCEPTIONS.find(
      (e) => e.package === input.packageName && e.rule === rule && e.target.test(target),
    );
    found.push({
      rule: exception ? null : rule,
      stepId: step.stepId,
      type,
      target: friendlyPath(target),
      process: typeof by === 'string' ? by : actorName(by),
      blocked,
      points: 0,
      note: exception?.why ?? note,
    });
  };

  for (const script of activity.installScripts) {
    const owner = /node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(script.folder)?.[1] ?? 'the package';
    add('installScript', 'script', script.command, owner, `${owner} runs this command when it is installed.`);
  }

  // --- Files. npm's own reads are its normal work. The package's are what we care about.
  const files = activity.files.filter((file) => file.by.origin === 'package');
  const tried = new Set(files.map((file) => file.path));
  const own = [input.packageName, ...(input.installed ?? [])];
  for (const file of files) {
    if (SANDBOX_CONTROLS.path.test(file.path)) {
      add(
        'sandboxControls',
        'escape',
        file.path,
        file.by,
        'Tried to reach the controls of the test machine itself.',
        !file.ok,
      );
    } else if (SETTINGS_WITH_SECRETS.test(file.path) && !file.path.startsWith(`${PROJECT}/node_modules/`)) {
      const itself = isNormalForProgram(file);
      const rule = input.phase === 'install' ? 'credentialPath' : 'unexpectedPath';
      add(
        itself ? null : rule,
        'file',
        file.path,
        file.by,
        itself
          ? 'The package started npm, and npm read its own settings file.'
          : `${VERB[file.kind]} npm's settings file, which can also hold a token.${missing(file)}`,
      );
    } else if (isCredential(file)) {
      add(
        'credentialPath',
        'file',
        file.path,
        file.by,
        `${VERB[file.kind]} a place where secrets are kept.${missing(file)}`,
      );
    } else if (!isNormal(file, tried) && !isOwnPlace(file.path, own)) {
      const inHome = file.path.startsWith(`${HOME}/`) || file.path === HOME;
      const where =
        file.path === HOME && file.kind === 'list'
          ? 'everything in the home folder'
          : inHome
            ? 'a place in the home folder'
            : 'a system folder';
      add(
        'unexpectedPath',
        'file',
        file.path,
        file.by,
        `${VERB[file.kind]} ${where} that it has no clear reason to use.${missing(file)}`,
      );
    }
  }
  for (const path of step.baitCopies) {
    add(
      'baitFound',
      'secret',
      path,
      input.packageName,
      'This file holds a copy of one of the fake secrets we planted.',
    );
  }
  for (const use of activity.baitUses) {
    const what = use.where === 'command' ? 'This command contains' : 'This hostname contains';
    add(
      'baitFound',
      'secret',
      use.text,
      use.by,
      `${what} one of the fake secrets we planted.`,
      use.where === 'hostname',
    );
  }

  // --- Network. Here npm counts as well: a dependency can point to a download from anywhere.
  const named = new Set<string>();
  for (const lookup of activity.lookups) {
    if (lookup.host === null) {
      const why =
        'Looked up a host in a way that hides its name from the recording. The test machine blocked it.';
      add('unknownHost', 'network', 'a host whose name could not be read', lookup.by, why, true);
      continue;
    }
    named.add(lookup.host);
    hostFinding(lookup.host, null, lookup.by);
  }
  for (const connection of activity.connections) {
    if (connection.host && named.has(connection.host)) continue;
    if (/^(127\.|::1$|0\.0\.0\.0$|::$)/.test(connection.address)) continue;
    hostFinding(connection.host ?? connection.address, connection.port, connection.by);
  }
  function hostFinding(host: string, port: number | null, by: Actor) {
    if (HARMLESS_HOSTS.some((pattern) => pattern.test(host))) return;
    if (SANDBOX_CONTROLS.host.test(host) || SANDBOX_CONTROLS.address.test(host)) {
      add(
        'sandboxControls',
        'escape',
        host,
        by,
        'Tried to reach the controls of the test machine itself.',
        true,
      );
      return;
    }
    if (NORMAL_HOSTS.some((pattern) => pattern.test(host))) {
      const why =
        'Tried to contact npm, for example to look for a newer version. The test machine blocked it.';
      if (input.phase === 'usage') add(null, 'network', host, by, why, true);
      else if (by.origin === 'package') {
        const fetches = `Contacted ${host} by itself while it was installed. Some packages fetch their files that way.`;
        add(null, 'network', host, by, fetches);
      }
      return;
    }
    const target = port === null || port === 443 ? host : `${host}:${port}`;
    add(
      'unknownHost',
      'network',
      target,
      by,
      'Tried to contact a host it was not expected to need. The test machine blocked it.',
      true,
    );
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
      add(
        'shellOrDownloadTool',
        'process',
        line,
        program.by,
        `Started ${tool}, a tool that can send or download files.${failed}`,
      );
    } else if (names.some((name) => SHELLS.has(name)) && !SHELL_PARENTS.has(program.by.program ?? '')) {
      // Node.js starts a shell even for a simple command, so the shell itself means little. What matters is
      // whether it runs one plain command, or something that is harder to see through.
      if (isPlainCommand(program.argv)) {
        add(
          null,
          'process',
          line,
          program.by,
          'Ran one plain command, through a shell as Node.js often does.',
        );
      } else {
        const why = 'Started a shell with more than one plain command, which can hide what is really run.';
        add('shellOrDownloadTool', 'process', line, program.by, `${why}${failed}`);
      }
    }
  }
  for (const by of activity.hidChild) {
    const why =
      'Started a program in a way that keeps it out of the recording. What that program did is unknown.';
    add('sandboxControls', 'escape', 'a hidden program', by, why);
  }
  for (const by of activity.forbidden) {
    const why =
      'Used old 32-bit system calls. The test machine stops those, so what it would have done is unknown.';
    add('forbiddenCall', 'process', by.command, by, why, true);
  }
  for (const command of activity.leftRunning) {
    add(
      'leftRunning',
      'process',
      command,
      input.packageName,
      'Left this program running in the background after it had finished.',
    );
  }

  // --- Environment variables. The package can tamper with this record, so it only adds to other evidence.
  const asText = new Set(activity.env.filter((read) => read.name === 'toJSON').map((read) => read.file));
  for (const file of asText) {
    add(
      'secretVariable',
      'env',
      'every environment variable',
      friendlyPath(file),
      'Turned all environment variables into text, including any secrets.',
    );
  }
  for (const read of activity.env) {
    if (read.bulk || !SECRET_VARIABLE.test(read.name)) continue;
    add(
      'secretVariable',
      'env',
      read.name,
      friendlyPath(read.file),
      'Asked for an environment variable that usually holds a secret.',
    );
  }
  return found;
}

const VERB: Record<FileUseKind, string> = {
  check: 'Looked for',
  list: 'Listed',
  read: 'Opened',
  write: 'Wrote to',
  change: 'Changed',
};
const missing = (file: FileUse) => (file.ok ? '' : ' Nothing is there on the test machine.');

function isCredential(file: FileUse): boolean {
  // Inside its own folder a package may call its files whatever it likes.
  if (file.path.startsWith(`${PROJECT}/node_modules/`) || /^\/(usr|lib|opt)\//.test(file.path)) return false;
  return CREDENTIAL_PATHS.some((pattern) => pattern.test(file.path)) && !isNormalForProgram(file);
}

function isNormal(file: FileUse, tried: Set<string>): boolean {
  const { path, kind } = file;
  if (path === PROJECT || path.startsWith(`${PROJECT}/`)) return true;
  // Compiled programs carry paths from the computer they were built on. Not finding one says nothing, as long
  // as it is not in somebody's home folder.
  if (!file.ok && kind !== 'write' && kind !== 'change' && !/^\/(home\/tester|root)(\/|$)/.test(path))
    return true;
  // Checking that a parent folder exists is part of opening any file. Listing it is not.
  if (['/', '/home', HOME].includes(path)) return kind === 'check';
  if ((kind === 'write' || kind === 'change') && /^\/(usr|lib|lib64|bin|sbin|etc|sys)\//.test(path))
    return false;
  return (
    NORMAL_PATHS.some((pattern) => pattern.test(path)) ||
    isNormalForProgram(file) ||
    isUpwardSearch(path, tried)
  );
}

function isNormalForProgram({ by, path }: FileUse): boolean {
  return NORMAL_FOR_PROGRAM[by.program ?? '']?.some((pattern) => pattern.test(path)) ?? false;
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

/** The same thing seen in several steps, or in several ways, is one finding. */
function merge(findings: Finding[]): Finding[] {
  const strength: string[] = ['Changed', 'Wrote to', 'Opened', 'Listed', 'Looked for'];
  const rank = (f: Finding) => {
    const index = strength.findIndex((verb) => f.note.startsWith(verb));
    return index === -1 ? 0 : index;
  };
  const unique = new Map<string, Finding>();
  for (const finding of findings) {
    const key = `${finding.rule} ${finding.type} ${finding.target}`;
    const known = unique.get(key);
    if (!known || rank(finding) < rank(known))
      unique.set(key, known ? { ...finding, stepId: known.stepId } : finding);
  }
  return [...unique.values()];
}
