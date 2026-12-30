import { posix } from 'node:path';
import { baitForms, holdsBait } from './bait.ts';
import {
  annotatedPath,
  type Call,
  type Exit,
  quoted,
  readCalls,
  unescapeBytes,
  unescapeText,
} from './calls.ts';
import { type DnsMessage, readDns } from './dns.ts';

/** npm: npm's own work. package: anything the package, its dependencies or their scripts started. */
export type Origin = 'npm' | 'package';
export type Actor = {
  origin: Origin;
  /** How it was started. A program can be given any name, so this is only for showing. */
  command: string;
  /** Which of the system's own programs it really is, such as "npm" or "curl". Null for all others. */
  program: string | null;
};

/**
 * check: only looked whether it exists. edit: opened for reading and writing, which databases such as SQLite do even when
 * they only read. change: created, moved, deleted or changed its permissions.
 */
export type FileUseKind = 'check' | 'list' | 'read' | 'edit' | 'write' | 'change';
export type FileUse = { path: string; kind: FileUseKind; ok: boolean; by: Actor };
export type Lookup = {
  /** Null when a program asked in a way that hides the name from the recording. */
  host: string | null;
  answered: boolean;
  by: Actor;
};
export type Connection = {
  address: string;
  port: number;
  /** The name that this address was looked up by, if there was one. */
  host: string | null;
  by: Actor;
};
export type Program = {
  argv: string[];
  /** The file that was started. */
  path: string;
  /** Which of the system's own programs that is, or null. */
  program: string | null;
  ok: boolean;
  by: Actor;
};
export type EnvRead = {
  name: string;
  file: string /** Copied together with every other variable. */;
  bulk: boolean;
};

export type Activity = {
  files: FileUse[];
  lookups: Lookup[];
  connections: Connection[];
  programs: Program[];
  /** Install scripts that npm really started. */
  installScripts: { command: string; folder: string }[];
  env: EnvRead[];
  /** Programs that were still running when the main command had ended. */
  leftRunning: string[];
  /** Programs that asked the system to keep a child out of the recording. */
  hidChild: Actor[];
  /** Programs that were stopped because they used old 32-bit system calls. */
  forbidden: Actor[];
  /** Commands or hostnames that contained a bait value. */
  baitUses: { where: 'command' | 'hostname'; text: string; by: Actor }[];
};

export type TraceInput = {
  trace: string;
  envLog: string;
  marker: string;
  /** During an install the main program is npm. During use everything belongs to the package. */
  phase: 'install' | 'usage';
};

const PROJECT = '/home/tester/project';
/**
 * Where the system keeps its own programs. A package under test cannot change these folders, which is not true for
 * everything below /usr.
 */
const NODE_FOLDER = '/usr/local/share/mise/installs/node/[^/]+';
const SYSTEM_PROGRAM = new RegExp(`^(?:(?:/usr(?:/local)?)?/s?bin|${NODE_FOLDER}/bin)/([^/]+)$`);
const NPM_SCRIPT = new RegExp(
  String.raw`^${NODE_FOLDER}/(?:bin/np[mx]|lib/node_modules/npm/bin/np[mx]-(?:cli|prefix)\.js)$`,
);
/** Longer than any normal gap between a program's end and the end of its helpers. */
const LEFT_RUNNING_AFTER_SECONDS = 1;

type Image = { argv: string[]; actor: Actor };
type Process = { pid: number; parent: Process | null; folder: string; image: Image; endedAt: number | null };

export function readActivity(input: TraceInput): Activity {
  const { calls, exits } = readCalls(input.trace);
  const reader = new ActivityReader(input, calls);
  for (const call of calls) reader.add(call);
  for (const exit of exits) reader.ended(exit);
  return reader.result();
}

class ActivityReader {
  readonly #phase: TraceInput['phase'];
  readonly #bait: string[];
  readonly #envLog: string;
  readonly #births = new Map<number, { parent: number; thread: boolean }>();
  readonly #processes = new Map<number, Process>();
  readonly #rootPid: number | null;
  #rootStarted = false;

  readonly #files = new Map<string, FileUse>();
  readonly #lookups = new Map<string, Lookup>();
  readonly #connections = new Map<string, Connection>();
  readonly #programs = new Map<string, Program>();
  readonly #installScripts = new Map<string, { command: string; folder: string }>();
  readonly #baitUses = new Map<string, Activity['baitUses'][number]>();
  /** Connections to a DNS server, and whether a readable question was seen on them. */
  readonly #dnsSockets = new Map<string, { by: Actor; readable: boolean }>();
  readonly #names = new Map<string, string>();
  readonly #hidChild = new Map<string, Actor>();
  readonly #forbidden = new Map<string, Actor>();

  constructor(input: TraceInput, calls: Call[]) {
    this.#phase = input.phase;
    this.#bait = baitForms(input.marker);
    this.#envLog = input.envLog;
    this.#rootPid = calls[0]?.pid ?? null;
    // Know every child before reading what it did: its first call can come before its parent's clone returns.
    for (const call of calls) {
      if (!/^(clone3?|v?fork)$/.test(call.name)) continue;
      const child = /^(\d+)/.exec(call.result)?.[1];
      if (child)
        this.#births.set(Number(child), {
          parent: call.pid,
          thread: call.args.join().includes('CLONE_THREAD'),
        });
    }
  }

  add(call: Call): void {
    const process = this.#process(call.pid);
    // Until the real program starts, everything is done by our own launcher.
    if (!this.#rootStarted && !call.name.startsWith('exec')) return;
    const read = READERS[call.name];
    if (call.name === 'execve' || call.name === 'execveat') this.#program(call, process);
    else if (call.name === 'chdir') this.#changeFolder(call, process);
    // The recorder is not attached to a child that is started like this. Ordinary programs never do it.
    else if (/^clone3?$/.test(call.name) && call.args.join().includes('CLONE_UNTRACED')) {
      this.#hidChild.set(process.image.actor.command, process.image.actor);
    } else if (call.name === 'getcwd')
      process.folder = unescapeText(quoted(call.args[0])[0] ?? '') || process.folder;
    else if (call.name === 'connect') this.#connect(call, process);
    else if (call.name.startsWith('send')) this.#send(call, process);
    else if (call.name.startsWith('recv')) this.#receive(call);
    else if (read) for (const use of read(call)) this.#file(use, call, process);
  }

  ended({ pid, time, how }: Exit): void {
    const process = this.#processes.get(pid);
    if (process?.pid === pid) process.endedAt = time;
    if (process && how === 'forbidden') {
      this.#forbidden.set(process.image.actor.command, process.image.actor);
    }
  }

  result(): Activity {
    return {
      files: [...this.#files.values()],
      lookups: [...this.#lookups.values(), ...this.#hiddenLookups()],
      connections: [...this.#connections.values()],
      programs: [...this.#programs.values()],
      installScripts: [...this.#installScripts.values()],
      env: readEnvLog(this.#envLog),
      leftRunning: this.#leftRunning(),
      hidChild: [...this.#hidChild.values()],
      forbidden: [...this.#forbidden.values()],
      baitUses: [...this.#baitUses.values()],
    };
  }

  // --- Processes ----------------------------------------------------------

  #process(pid: number): Process {
    const known = this.#processes.get(pid);
    if (known) return known;
    const birth = this.#births.get(pid);
    const parent = birth && birth.parent !== pid ? this.#process(birth.parent) : null;
    // A thread is part of the program that started it, so it shares its folder and its identity.
    if (parent && birth?.thread) {
      this.#processes.set(pid, parent);
      return parent;
    }
    const process: Process = {
      pid,
      parent,
      folder: parent?.folder ?? PROJECT,
      image: parent?.image ?? {
        argv: [],
        actor: { origin: 'package', command: 'unknown program', program: null },
      },
      endedAt: null,
    };
    this.#processes.set(pid, process);
    return process;
  }

  #program(call: Call, process: Process): void {
    const at = call.name === 'execveat' ? 2 : 1;
    const argv = quoted(call.args[at]).map(unescapeText);
    const given = unescapeText(quoted(call.args[at - 1])[0] ?? '');
    // An open file can be started without its name. The recording shows which one it was.
    const folder = at === 2 ? annotatedPath(call.args[0]) : null;
    const path = this.#absolute(given, folder ?? process.folder);
    if (argv.length === 0) argv.push(path);
    const program = systemProgram(given || path, argv);
    const ok = call.result.startsWith('0');

    if (process.pid === this.#rootPid && !this.#rootStarted) {
      // The first program is our own launcher. Its arguments hold the bait variables, so leave it out.
      if (basename(argv[0]) === 'env') return;
      if (!ok) return;
      this.#rootStarted = true;
      const origin = this.#phase === 'install' ? 'npm' : 'package';
      process.image = { argv, actor: { origin, command: shorten(argv), program } };
      return;
    }

    const before = process.image.actor;
    // npm only starts programs to run a package's install scripts, or git for dependencies that live there.
    const startedByNpm = before.origin === 'npm' && process.pid !== this.#rootPid;
    const origin = startedByNpm && basename(argv[0]) !== 'git' ? 'package' : before.origin;
    const actor: Actor = { origin, command: shorten(argv), program };

    if (startedByNpm && basename(argv[0]) === 'sh' && argv[1] === '-c') {
      if (ok) {
        const script = { command: argv[2] ?? '', folder: process.folder };
        this.#installScripts.set(`${script.folder} ${script.command}`, script);
      }
    } else {
      // A shell looks for a program in one folder after another. Only the last word on it matters.
      const key = [process.pid, ...argv].join('\0');
      this.#programs.delete(key);
      this.#programs.set(ok ? `${key}\0${path}` : key, { argv, path, program, ok, by: before });
    }
    if (holdsBait(argv.join('\n'), this.#bait)) this.#baitUse('command', shorten(argv, 300), before);
    if (ok) process.image = { argv, actor };
  }

  #leftRunning(): string[] {
    const root = this.#rootPid === null ? undefined : this.#processes.get(this.#rootPid);
    const end = root?.endedAt;
    if (!root || end == null) return [];
    const left = new Set<string>();
    for (const [pid, process] of this.#processes) {
      if (process === root || process.pid !== pid || process.image === root.image) continue;
      if ((process.endedAt ?? Number.POSITIVE_INFINITY) > end + LEFT_RUNNING_AFTER_SECONDS) {
        left.add(process.image.actor.command);
      }
    }
    return [...left];
  }

  // --- Files --------------------------------------------------------------

  #changeFolder(call: Call, process: Process): void {
    const path = this.#absolute(unescapeText(quoted(call.args[0])[0] ?? ''), process.folder);
    this.#file({ path, kind: 'check', base: null }, call, process);
    if (call.result.startsWith('0')) process.folder = path;
  }

  #file(use: RawUse, call: Call, process: Process): void {
    // With AT_FDCWD strace also shows the current folder, which is more reliable than our own bookkeeping.
    if (use.base && call.args[0]?.startsWith('AT_FDCWD')) process.folder = use.base;
    const path = this.#absolute(use.path, use.base ?? process.folder);
    const ok = !call.result.startsWith('-1') && !call.result.startsWith('?') && call.result !== '';
    this.#addFile(path, use.kind, ok, process);
    // What was really opened, after following links.
    const real = ok ? annotatedPath(call.result) : null;
    if (real && real !== path) this.#addFile(real, use.kind, true, process);
  }

  #addFile(path: string, kind: FileUseKind, ok: boolean, process: Process): void {
    const by = process.image.actor;
    // Per program: npm may read some files that a package has no reason to read as well.
    const key = `${by.origin}\0${by.program}\0${kind}\0${path}`;
    const known = this.#files.get(key);
    if (!known) this.#files.set(key, { path, kind, ok, by });
    else if (ok) known.ok = true;
  }

  #absolute(path: string, folder: string): string {
    return posix.normalize(posix.resolve(folder, path));
  }

  // --- Network ------------------------------------------------------------

  #connect(call: Call, process: Process): void {
    const target = readAddress(call.args[1]);
    if (!target) return;
    if ('path' in target) {
      this.#file({ path: target.path, kind: 'read', base: null }, call, process);
      return;
    }
    if (target.port === 53) {
      const socket = socketName(call.args[0]);
      if (socket && !this.#dnsSockets.has(socket)) {
        this.#dnsSockets.set(socket, { by: process.image.actor, readable: false });
      }
      return;
    }
    this.#connection(target, process);
  }

  #send(call: Call, process: Process): void {
    const target = readAddress(call.args.slice(1).join(', '));
    const isDns =
      (target && 'port' in target && target.port === 53) ||
      this.#dnsSockets.has(socketName(call.args[0]) ?? '');
    if (target && 'port' in target && target.port !== 53) this.#connection(target, process);
    if (!isDns) return;
    const socket = this.#dnsSockets.get(socketName(call.args[0]) ?? '');
    for (const message of dnsMessages(call)) {
      if (message.response) continue;
      if (socket) socket.readable = true;
      const by = process.image.actor;
      const key = `${by.origin} ${message.host}`;
      if (!this.#lookups.has(key)) this.#lookups.set(key, { host: message.host, answered: false, by });
      if (holdsBait(message.host, this.#bait)) this.#baitUse('hostname', message.host, by);
    }
  }

  /** Go programs, for example, ask with write(), which is not recorded because every program uses it for everything. */
  #hiddenLookups(): Lookup[] {
    const actors = new Map<string, Actor>();
    for (const { by, readable } of this.#dnsSockets.values()) {
      if (!readable) actors.set(`${by.origin} ${by.command}`, by);
    }
    return [...actors.values()].map((by) => ({ host: null, answered: false, by }));
  }

  #receive(call: Call): void {
    if (!this.#dnsSockets.has(socketName(call.args[0]) ?? '')) return;
    for (const message of dnsMessages(call)) {
      if (!message.response || message.addresses.length === 0) continue;
      for (const address of message.addresses) this.#names.set(address, message.host);
      for (const lookup of this.#lookups.values()) if (lookup.host === message.host) lookup.answered = true;
    }
  }

  #connection(target: { address: string; port: number }, process: Process): void {
    // The system resolver "connects" to port 0 to sort addresses. Nothing is sent.
    if (target.port === 0) return;
    const by = process.image.actor;
    const key = `${by.origin} ${target.address} ${target.port}`;
    if (this.#connections.has(key)) return;
    this.#connections.set(key, { ...target, host: this.#names.get(target.address) ?? null, by });
  }

  #baitUse(where: 'command' | 'hostname', text: string, by: Actor): void {
    this.#baitUses.set(`${where} ${text}`, { where, text, by });
  }
}

// --- Reading arguments ------------------------------------------------------

type RawUse = {
  path: string;
  kind: FileUseKind /** The folder a relative path starts from, if strace shows it. */;
  base: string | null;
};
type Reader = (call: Call) => RawUse[];

/** For calls such as stat("path", ...). */
const plain =
  (kind: FileUseKind, ...positions: number[]): Reader =>
  (call) =>
    positions.flatMap((at) => useAt(call.args[at], kind, null));

/** For calls such as openat(folder, "path", ...). */
const inFolder =
  (kind: FileUseKind, ...positions: number[]): Reader =>
  (call) =>
    positions.flatMap((at) => useAt(call.args[at + 1], kind, annotatedPath(call.args[at])));

function openedFor(flags: string): FileUseKind {
  if (/O_(WRONLY|TRUNC|APPEND)/.test(flags)) return 'write';
  if (flags.includes('O_RDWR')) return 'edit';
  if (flags.includes('O_CREAT')) return 'write';
  if (flags.includes('O_PATH')) return 'check';
  return flags.includes('O_DIRECTORY') ? 'list' : 'read';
}

const open =
  (at: number): Reader =>
  (call) => {
    const flags = call.args[at + 1] ?? '';
    return useAt(call.args[at], openedFor(flags), at === 1 ? annotatedPath(call.args[0]) : null);
  };

const READERS: Record<string, Reader> = {
  open: open(0),
  openat: open(1),
  openat2: open(1),
  creat: plain('write', 0),
  stat: plain('check', 0),
  lstat: plain('check', 0),
  statfs: plain('check', 0),
  access: plain('check', 0),
  readlink: plain('check', 0),
  newfstatat: inFolder('check', 0),
  statx: inFolder('check', 0),
  faccessat: inFolder('check', 0),
  faccessat2: inFolder('check', 0),
  readlinkat: inFolder('check', 0),
  inotify_add_watch: plain('check', 1),
  truncate: plain('write', 0),
  mkdir: plain('change', 0),
  rmdir: plain('change', 0),
  unlink: plain('change', 0),
  chmod: plain('change', 0),
  chown: plain('change', 0),
  lchown: plain('change', 0),
  rename: plain('change', 0, 1),
  link: plain('change', 0, 1),
  symlink: (call) => newLink(call, call.args[1], null),
  mkdirat: inFolder('change', 0),
  unlinkat: inFolder('change', 0),
  mknodat: inFolder('change', 0),
  fchmodat: inFolder('change', 0),
  fchmodat2: inFolder('change', 0),
  fchownat: inFolder('change', 0),
  utimensat: inFolder('change', 0),
  renameat: inFolder('change', 0, 2),
  renameat2: inFolder('change', 0, 2),
  linkat: inFolder('change', 0, 2),
  symlinkat: (call) => newLink(call, call.args[2], annotatedPath(call.args[1])),
};

/** A link's target counts as looked at, so a detour through a link does not hide the real place. */
function newLink(call: Call, linkArgument: string | undefined, base: string | null): RawUse[] {
  const [link] = useAt(linkArgument, 'change', base);
  const target = unescapeText(quoted(call.args[0])[0] ?? '');
  if (!link || !target) return link ? [link] : [];
  // A relative target starts from the folder the link is in, not from the current folder.
  return [
    link,
    { path: posix.join(target.startsWith('/') ? '' : posix.dirname(link.path), target), kind: 'check', base },
  ];
}

function useAt(argument: string | undefined, kind: FileUseKind, base: string | null): RawUse[] {
  const path = quoted(argument)[0];
  // An empty path means "the file that is already open".
  return path ? [{ path: unescapeText(path), kind, base }] : [];
}

function readAddress(text: string | undefined): { address: string; port: number } | { path: string } | null {
  if (!text) return null;
  const port = /sin6?_port=htons\((\d+)\)/.exec(text)?.[1];
  const v4 = /sin_addr=inet_addr\("([\d.]+)"\)/.exec(text)?.[1];
  const v6 = /inet_pton\(AF_INET6, "([0-9a-fA-F:.]+)"/.exec(text)?.[1];
  // An IPv4 address can be written as an IPv6 one. It is still the same place.
  const address = v4 ?? v6?.replace(/^::ffff:(?=\d+\.)/i, '');
  if (port && address) return { address, port: Number(port) };
  const socket = /sun_path=@?"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
  return socket?.startsWith('/') ? { path: unescapeText(socket) } : null;
}

const socketName = (argument: string | undefined): string | null =>
  /<(\w+:\[\d+\])>/.exec(argument ?? '')?.[1] ?? null;

function dnsMessages(call: Call): DnsMessage[] {
  return call.args
    .slice(1)
    .flatMap(quoted)
    .map((text) => readDns(unescapeBytes(text)))
    .filter((message) => message !== null);
}

function readEnvLog(log: string): EnvRead[] {
  const lines: { op: string; name: string; by: string }[] = [];
  for (const line of log.split('\n')) {
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      if (typeof entry.name === 'string' && typeof entry.by === 'string') {
        lines.push({ op: String(entry.op), name: entry.name, by: entry.by });
      }
    } catch {
      // The package can write to this file, so a broken line is not a surprise.
    }
  }
  // One place in the code that reads many different names is copying the whole environment, not looking for
  // something. The same goes for a place that also asked for the full list.
  const namesByPlace = new Map<string, Set<string>>();
  for (const { op, name, by } of lines) {
    const names = namesByPlace.get(by) ?? new Set();
    namesByPlace.set(by, names.add(op === 'list' ? '*' : name));
  }
  return lines
    .filter((line) => line.op === 'read' && !line.by.startsWith('/opt/taste/'))
    .map((line) => {
      const names = namesByPlace.get(line.by);
      return { name: line.name, file: line.by, bulk: !!names && (names.has('*') || names.size >= 5) };
    });
}

const basename = (path: string | undefined): string => posix.basename(path ?? '');

/** Only a full path is believed, because a program can change the folder that a shorter one starts from. */
function systemProgram(path: string, argv: string[]): string | null {
  const name = SYSTEM_PROGRAM.exec(posix.normalize(path))?.[1] ?? null;
  // npm is a script, so what really runs is a shell or Node.js, with npm's file as its first argument.
  const runsScripts = name === 'node' || name === 'bash' || name === 'sh';
  return runsScripts && NPM_SCRIPT.test(posix.normalize(argv[1] ?? '')) ? 'npm' : name;
}

/** One readable line for a command, with the program's folder left out. */
function shorten(argv: string[], limit = 160): string {
  const line = [basename(argv[0]), ...argv.slice(1)].join(' ').replace(/\s+/g, ' ').trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}
