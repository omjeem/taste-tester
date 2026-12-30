/** Turns the text that strace writes into a list of system calls. */

export type Call = {
  pid: number;
  /** Seconds since midnight. */
  time: number;
  name: string;
  args: string[];
  /** The text after the equals sign, for example `-1 ENOENT (No such file or directory)`. */
  result: string;
};
/** "forbidden" means that the system stopped it for a call that the test machine does not allow at all. */
export type Exit = { pid: number; time: number; how: 'exited' | 'killed' | 'forbidden' };
export type CallList = { calls: Call[]; exits: Exit[] };

const LINE = /^(\d+)\s+(\d\d):(\d\d):(\d\d\.\d+)\s+(.*)$/;
const RESUMED = /^<\.\.\. (\w+) resumed>\s?(.*)$/;
const UNFINISHED = ' <unfinished ...>';

export function readCalls(trace: string): CallList {
  const calls: Call[] = [];
  const exits: Exit[] = [];
  /** Calls that were interrupted by another process, waiting for their second half. */
  const open = new Map<number, { call: Call; text: string }>();

  for (const line of eachLine(trace)) {
    const match = LINE.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const time = Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4]);
    const text = match[5] ?? '';

    if (text.startsWith('+++')) {
      if (text.includes('exited with')) exits.push({ pid, time, how: 'exited' });
      else if (text.includes('killed by SIGSYS')) exits.push({ pid, time, how: 'forbidden' });
      else if (text.includes('killed by')) exits.push({ pid, time, how: 'killed' });
      continue;
    }
    if (text.startsWith('---')) continue;

    const resumed = RESUMED.exec(text);
    if (resumed) {
      const started = open.get(pid);
      open.delete(pid);
      if (started) finish(started.call, started.text + (resumed[2] ?? ''));
      continue;
    }

    const bracket = text.indexOf('(');
    if (bracket <= 0) continue;
    const call: Call = { pid, time, name: text.slice(0, bracket), args: [], result: '' };
    // The call keeps the place where it started, so a child never appears before the call that created it.
    calls.push(call);
    const rest = text.slice(bracket + 1);
    if (rest.endsWith(UNFINISHED)) open.set(pid, { call, text: rest.slice(0, -UNFINISHED.length) });
    else finish(call, rest);
  }
  // The recording ended while these were still running. What they asked for still counts.
  for (const { call, text } of open.values()) finish(call, text);
  return { calls, exits };
}

function finish(call: Call, text: string): void {
  const { args, end } = splitArguments(text);
  call.args = args;
  call.result = text.slice(end).replace(/^\)?\s*=\s*/, '');
}

function* eachLine(text: string): Generator<string> {
  for (let start = 0; start < text.length; ) {
    const end = text.indexOf('\n', start);
    yield text.slice(start, end === -1 ? undefined : end);
    if (end === -1) return;
    start = end + 1;
  }
}

/**
 * Splits `"a, b", [1, 2], 3</path>) = 0` into its arguments.
 * File names come from the package being tested, so this reads from the left and respects quotes. A file
 * called `x") = 0` must not confuse it.
 */
export function splitArguments(text: string): { args: string[]; end: number } {
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
    } else if (c === '<') {
      // strace writes < and > inside a path as \74 and \76, so the next > really is the end.
      const close = text.indexOf('>', i);
      if (close !== -1) i = close;
    } else if (c === '[' || c === '{' || c === '(') {
      depth++;
    } else if (c === ')' && depth === 0) {
      break;
    } else if (c === ']' || c === '}' || c === ')') {
      depth--;
    } else if (c === ',' && depth === 0) {
      args.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = text.slice(start, i).trim();
  if (last) args.push(last);
  return { args, end: i };
}

const ESCAPE = /\\(x[0-9a-fA-F]{2}|[0-7]{1,3}|[\s\S])/g;
const LETTERS: Record<string, string> = { n: '\n', t: '\t', r: '\r', v: '\v', f: '\f' };

/** Undoes strace's escapes. The result holds one byte per character. */
export function unescapeBytes(text: string): string {
  if (!text.includes('\\')) return text;
  return text.replace(ESCAPE, (_all, code: string) => {
    if (code[0] === 'x' && code.length === 3) return String.fromCharCode(Number.parseInt(code.slice(1), 16));
    if (/^[0-7]/.test(code)) return String.fromCharCode(Number.parseInt(code, 8) & 255);
    return LETTERS[code] ?? code;
  });
}

/** Undoes strace's escapes and reads the bytes as normal text. */
export function unescapeText(text: string): string {
  if (!text.includes('\\')) return text;
  return Buffer.from(unescapeBytes(text), 'latin1').toString('utf8');
}

const STRING = /"((?:[^"\\]|\\[\s\S])*)"/g;

/** The quoted strings inside one argument, still escaped. */
export function quoted(text: string | undefined): string[] {
  return text ? Array.from(text.matchAll(STRING), (match) => match[1] ?? '') : [];
}

/** The path strace shows after a file number, as in `17</home/x>` or `AT_FDCWD</home>`. */
export function annotatedPath(text: string | undefined): string | null {
  const match = text ? /^[^<"]*<([^>]*)>/.exec(text) : null;
  if (!match?.[1]?.startsWith('/')) return null;
  return unescapeText(match[1]).replace(/ \(deleted\)$/, '');
}
