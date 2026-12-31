/** Everything the rest of the app knows about the sandbox. Another provider only has to offer this. */
export interface Sandbox {
  /** Sets a Sprite up from its untouched state and returns the ID of its clean checkpoint. */
  prepare(sprite: string, onProgress?: (line: string) => void): Promise<string>;
  /** False when a checkpoint was made by another version of our scripts, so the Sprite needs preparing again. */
  isCurrent(checkpointId: string): boolean;
  /** Puts a Sprite back to its clean checkpoint and proves that it worked. */
  reset(sprite: string, checkpointId: string): Promise<void>;
  setNetworkPolicy(sprite: string, policy: NetworkPolicy): Promise<void>;
  /** Runs one command as the restricted user, recorded and cut off from the Sprite's own controls. */
  run(sprite: string, command: Command): Promise<Recording>;
  readFile(sprite: string, path: string): Promise<Buffer>;
  writeFile(sprite: string, path: string, content: string | Buffer, mode?: string): Promise<void>;
  /** Stops everything the restricted user left running. */
  killAll(sprite: string): Promise<void>;
  /** Puts the Sprite to sleep at once, so it stops costing money. */
  sleep(sprite: string): Promise<void>;
  /** The provider's own record of refused connections, which a package cannot change. */
  blockedTraffic(sprite: string, from: number, to: number): Promise<BlockedRequest[]>;
}

/** registry: only the npm registry. none: no network at all. setup: what preparing a Sprite needs. */
export type NetworkPolicy = 'registry' | 'none' | 'setup';

export type Command = {
  /** Names the recording. Small letters, digits and dashes, and unique within a scan. */
  name: string;
  /** The program and its arguments. Never a shell string. */
  argv: string[];
  timeoutSeconds: number;
};

export type Recording = {
  /** Null when the command was stopped by a signal or a limit. */
  exitCode: number | null;
  timedOut: boolean;
  /** How it ended in the system's own words, for example "exit-code exited 1". */
  ended: string;
  stdout: string;
  stderr: string;
  durationMs: number;
  startedAt: number;
  /** The strace log, for an install without how npm itself unpacks files. Null when it grew too large to use. */
  trace: string | null;
  /** The hook's log of environment variable names, one JSON object per line. */
  envLog: string;
  /** What our own runner reported. Written next to the package, so it is not trustworthy. */
  output: string | null;
  /** The random text that is part of every bait value on this Sprite. */
  baitMarker: string;
  /** Files that hold a copy of a bait value. */
  baitCopies: string[];
  /** False when there were too many files to search all of them for copies. */
  baitSearchComplete: boolean;
};

export type BlockedRequest = { host: string; protocol: string; port: number; at: number };
