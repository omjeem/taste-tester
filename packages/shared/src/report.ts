import { z } from 'zod';

/** Bump this whenever scoring changes. Saved results from another version are not reused. */
export const RULES_VERSION = 1;

export const scanStatus = z.enum(['queued', 'running', 'done', 'failed']);
export type ScanStatus = z.infer<typeof scanStatus>;

/** "not_tested" is its own answer. It is never shown as green. */
export const verdict = z.enum(['green', 'yellow', 'red', 'not_tested']);
export type Verdict = z.infer<typeof verdict>;

export const phase = z.enum(['install', 'usage']);
export type Phase = z.infer<typeof phase>;

/** What the server is doing with a running scan, for the live view. */
export const stage = z.enum(['waiting', 'resetting', 'installing', 'using', 'reviewing', 'finished']);
export type Stage = z.infer<typeof stage>;

export const eventType = z.enum(['file', 'network', 'process', 'env', 'secret', 'script', 'escape']);
export type EventType = z.infer<typeof eventType>;

export const toolName = z.enum(['install', 'run_import', 'run_cli', 'run_usage_script', 'finish']);
export type ToolName = z.infer<typeof toolName>;

export const evidence = z.object({
  id: z.number().int(),
  stepId: z.number().int().nullable(),
  phase,
  type: eventType,
  /** The file, host, command or variable name. Untrusted text: show it as plain text only. */
  target: z.string(),
  /** The program that did it. */
  process: z.string(),
  blocked: z.boolean(),
  points: z.number().int().min(0),
  /** One plain sentence that says why this was recorded. */
  note: z.string(),
});
export type Evidence = z.infer<typeof evidence>;

export const step = z.object({
  id: z.number().int(),
  phase,
  tool: toolName,
  reason: z.string(),
  script: z.string().nullable(),
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  durationMs: z.number().int(),
});
export type Step = z.infer<typeof step>;

export const coverage = z.object({
  total: z.number().int(),
  tested: z.array(z.string()),
  untested: z.array(z.string()),
});
export type Coverage = z.infer<typeof coverage>;

export const scanSummary = z.object({
  id: z.string(),
  package: z.string(),
  version: z.string(),
  status: scanStatus,
  verdict: verdict.nullable(),
  installVerdict: verdict.nullable(),
  usageVerdict: verdict.nullable(),
  /** One sentence, written by the rules. */
  summary: z.string().nullable(),
  /** A package we wrote to show a detection. */
  demo: z.boolean(),
  createdAt: z.number(),
  finishedAt: z.number().nullable(),
});
export type ScanSummary = z.infer<typeof scanSummary>;

export const scanReport = scanSummary.extend({
  stage,
  /** Scans ahead of this one, while it waits. */
  queuePosition: z.number().int().nullable(),
  score: z.number().int().nullable(),
  /** Written by the language model from the evidence. Null when it was not available. */
  explanation: z.string().nullable(),
  error: z.string().nullable(),
  coverage: coverage.nullable(),
  description: z.string().nullable(),
  publishedAt: z.number().nullable(),
  installScripts: z.array(z.string()),
  startedAt: z.number().nullable(),
  steps: z.array(step),
  evidence: z.array(evidence),
  notTested: z.array(z.string()),
});
export type ScanReport = z.infer<typeof scanReport>;

/** The words used for every result, in the web app and the CLI alike. */
export const VERDICT_TEXT: Record<Verdict, string> = {
  green: 'Nothing suspicious seen',
  yellow: 'Some unusual behaviour',
  red: 'Suspicious behaviour',
  not_tested: 'Not tested',
};
export const FAILED_TEXT = "Couldn't finish";

export function resultText(scan: Pick<ScanSummary, 'status' | 'verdict'>): string {
  if (scan.status === 'queued') return 'Waiting for a test machine';
  if (scan.status === 'running') return 'Testing now';
  if (scan.status === 'failed' || !scan.verdict) return FAILED_TEXT;
  return VERDICT_TEXT[scan.verdict];
}

const SEVERITY: Record<Verdict, number> = { green: 0, not_tested: 1, yellow: 2, red: 3 };

/** The overall result is the worse of the two phases. A phase that was not tested can never end up green. */
export function worseVerdict(a: Verdict, b: Verdict): Verdict {
  return SEVERITY[a] >= SEVERITY[b] ? a : b;
}
