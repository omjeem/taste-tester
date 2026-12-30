import type { Coverage } from '@taste/shared';

/** The only things that can happen on the test Sprite while a package is used. */
export interface UsageTools {
  /** Loads the package and lists its functions. */
  runImport(reason: string): Promise<ImportOutcome>;
  /** Runs the package's own command with --help. */
  runCli(reason: string): Promise<Outcome>;
  /** Runs a short script that receives the loaded package. */
  runUsageScript(reason: string, code: string): Promise<UsageOutcome>;
  /** Saves why the test stopped here. */
  finish(reason: string): void;
}

export type Outcome = {
  ok: boolean;
  timedOut: boolean;
  /** What it printed. Untrusted. */
  output: string;
  /** What the recording showed, in short sentences. */
  evidence: string[];
};
export type ImportOutcome = Outcome & { functions: string[]; form: string | null };
export type UsageOutcome = Outcome & { called: string[] };

export type Subject = {
  name: string;
  version: string;
  description: string | null;
  readme: string | null;
  commands: string[];
};

export type Explored = {
  /** False when nothing of the package could be run at all. */
  tested: boolean;
  coverage: Coverage | null;
  /** True when the language model chose the steps. */
  guided: boolean;
};
