/** What npm calls for every single file that it unpacks. Everything else that it does is always kept. */
const FILE_CALLS = new Set(
  `open openat openat2 creat stat lstat statx newfstatat statfs access faccessat faccessat2 readlink readlinkat
  truncate mkdir mkdirat rmdir unlink unlinkat chmod fchmodat fchmodat2 chown lchown fchownat utimensat link linkat
  symlink symlinkat`.split(/\s+/),
);
/** The number of the program, and the call that it made or +++ when it ended. */
const LINE = /^(\d+) +[\d:.]+ (?:<\.\.\. )?([a-z]\w*|\+\+\+)/;

/**
 * Leaves out how npm itself unpacks files. The rules never look at that, and for a package with very many files it is a
 * million lines, which nobody could read. What the package and its install scripts do is not touched: they always run in
 * programs of their own. When it is not certain that a line is npm's, it stays.
 */
export function withoutNpmFiles(trace) {
  const kept = [];
  /** npm and its helper threads, by number. The first line belongs to the program that becomes npm. */
  const npm = new Set();
  /** Calls that start something and were interrupted, and whether they start a thread. */
  const starting = new Map();
  let from = 0;
  for (let start = 0; start < trace.length; ) {
    const newline = trace.indexOf(10, start);
    const end = newline === -1 ? trace.length : newline + 1;
    // Enough to see who did what. Paths are long, and most lines are not needed any further.
    const [, id, call] = LINE.exec(trace.latin1Slice(start, Math.min(end, start + 80))) ?? [];
    const pid = Number(id);
    if (start === 0 && id) npm.add(pid);

    let drop = false;
    if (npm.has(pid) && FILE_CALLS.has(call)) {
      // These say which packages were installed.
      drop = !(call.startsWith('open') && trace.latin1Slice(start, end).includes('/package.json"'));
    } else if (/^(clone3?|v?fork)$/.test(call)) {
      const text = trace.latin1Slice(start, end);
      const thread = starting.get(pid) ?? text.includes('CLONE_THREAD');
      starting.delete(pid);
      const child = Number(/ = (\d+)\s*$/.exec(text)?.[1]);
      if (text.includes('<unfinished ...>')) starting.set(pid, thread);
      // Numbers are used again, so one that was npm's can later be somebody else's.
      else if (thread && npm.has(pid)) npm.add(child);
      else npm.delete(child);
    } else if (call === '+++') {
      npm.delete(pid);
    }

    if (drop) {
      if (start > from) kept.push(trace.subarray(from, start));
      from = end;
    }
    start = end;
  }
  if (from < trace.length) kept.push(trace.subarray(from));
  return Buffer.concat(kept);
}
