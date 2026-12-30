import { z } from './zod.ts';

/** Bump this whenever the rules change. Saved results from another version are not reused. */
export const RULES_VERSION = 7;

export const scanStatus = z.enum(['queued', 'running', 'done', 'failed']);
export type ScanStatus = z.infer<typeof scanStatus>;

/**
 * The result in one word. green: nothing that a reader has to know. yellow: tags to look at, which are facts and not an
 * accusation. red: something that only attacks do. "not_tested" is its own answer and is never shown as green.
 */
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
  /** What this means for whoever installs the package, as in the tags of the result. Null when it is only noted. */
  tag: z.string().nullable(),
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
  /** Called the way the README describes. */
  tested: z.array(z.string()),
  /** Only called with simple sample values, which is a weaker test. */
  sampled: z.array(z.string()),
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
  /** What the package does, in a few words each. The most important ones come first. */
  tags: z.array(z.string()),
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
  green: 'Nothing unusual seen',
  yellow: 'Good to know before you install',
  red: 'Acts like an attack',
  not_tested: 'Not tested',
};
/** The same for lists, where there is less room. */
export const SHORT_TEXT: Record<Verdict, string> = { ...VERDICT_TEXT, yellow: 'Good to know' };
export const FAILED_TEXT = "Couldn't finish";

export function resultText(scan: Pick<ScanSummary, 'status' | 'verdict'>, words = VERDICT_TEXT): string {
  if (scan.status === 'queued') return 'Waiting for a test machine';
  if (scan.status === 'running') return 'Testing now';
  if (scan.status === 'failed' || !scan.verdict) return FAILED_TEXT;
  return words[scan.verdict];
}

/** A test that is not finished has no result yet, but what it saw so far already has tags. */
export function tagsOf({ tags, evidence }: Pick<ScanReport, 'tags' | 'evidence'>): string[] {
  return tags.length > 0 ? tags : [...new Set(evidence.flatMap(({ tag }) => tag ?? []))];
}

/** What was tried, in one sentence. It never makes a sampled function sound tested. */
export function coverageText({ total, tested, sampled }: Coverage): string {
  if (total === 0) return 'It offers no functions to call.';
  if (total === 1) {
    if (tested.length > 0) return 'Its only function was tested.';
    return sampled.length > 0
      ? 'Its only function was called with sample values only.'
      : 'Its only function was not called.';
  }
  if (tested.length === total) return `All ${total} of its functions were tested.`;
  const parts: string[] = [];
  if (tested.length > 0) parts.push(`${tested.length} of its ${total} functions tested`);
  if (sampled.length > 0) {
    const what = tested.length > 0 ? `${sampled.length} more` : `${sampled.length} of its ${total} functions`;
    parts.push(`${what} called with sample values only`);
  }
  return parts.length > 0 ? `${parts.join(', ')}.` : `None of its ${total} functions were called.`;
}

const SEVERITY: Record<Verdict, number> = { green: 0, not_tested: 1, yellow: 2, red: 3 };

/** The overall result is the worse of the two phases. A phase that was not tested can never end up green. */
export function worseVerdict(a: Verdict, b: Verdict): Verdict {
  return SEVERITY[a] >= SEVERITY[b] ? a : b;
}
