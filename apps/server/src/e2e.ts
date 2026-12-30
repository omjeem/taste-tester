// npm run test:e2e
// Scans a harmless package and the demo package on a real test Sprite. It costs credit, so run it by hand only.
import { loadConfig } from '@taste/config';
import { Store } from '@taste/db';
import { createLlm } from '@taste/llm';
import { createSandbox } from '@taste/sandbox';
import { parsePackageSpec, RULES_VERSION, resultText } from '@taste/shared';
import { createRegistry, DEMO_NAME } from './registry.ts';
import { Scanner } from './scanner.ts';
import { Worker } from './worker.ts';

const config = loadConfig();
const store = new Store(config.databasePath, RULES_VERSION);
const sandbox = createSandbox(config.sprites);
const registry = createRegistry();
let lastLine = '';
const onChange = (id: string) => {
  const report = store.report(id);
  const line = `${report?.package}: ${report?.stage}, ${report?.steps.length} step(s), ${report?.evidence.length} finding(s)`;
  if (line === lastLine) return;
  lastLine = line;
  console.log(`  ${line}`);
};
const scanner = new Scanner({ sandbox, store, registry, llm: createLlm(config.llm), onChange });
const keepAwake = { hold() {}, release() {} };
const worker = new Worker({ store, sandbox, scanner, onChange, keepDirty: config.keepDirty, keepAwake });

const wanted = process.argv.slice(2);
const expected: Record<string, string> = wanted.length > 0 ? {} : { ms: 'green', [DEMO_NAME]: 'red' };
const ids: string[] = [];
await worker.start();
for (const text of wanted.length > 0 ? wanted : Object.keys(expected)) {
  const spec = parsePackageSpec(text);
  if (!spec.ok) throw new Error(spec.error);
  const info = await registry.find(spec.value);
  const asked = store.requestScan({
    ...info,
    package: info.name,
    trigger: 'admin',
    userId: null,
    fresh: true,
    dailyLimit: null,
  });
  if (asked.kind !== 'limit') ids.push(asked.scan.id);
}
worker.wake();
await worker.idle();

let failed = false;
for (const id of ids) {
  const report = store.report(id);
  if (!report) continue;
  const seconds = Math.round(((report.finishedAt ?? 0) - (report.startedAt ?? 0)) / 1000);
  console.log(
    `\n${report.package}@${report.version}: ${resultText(report)} (install ${report.installVerdict}, use ${report.usageVerdict}, ${seconds}s)`,
  );
  console.log(`  ${report.error ?? report.summary}`);
  if (report.explanation) console.log(`  Explained: ${report.explanation}`);
  for (const step of report.steps)
    console.log(`  - ${step.tool} (${step.exitCode ?? (step.timedOut ? 'stopped' : '-')}): ${step.reason}`);
  for (const e of report.evidence)
    console.log(
      `  ${String(e.points).padStart(3)}  ${e.phase.padEnd(7)} ${e.target.slice(0, 90)}  | ${e.note}`,
    );
  if (expected[report.package] && report.verdict !== expected[report.package]) failed = true;
}
store.close();
console.log(failed ? '\nFAILED: a result is not what was expected.' : '\nDone.');
process.exit(failed ? 1 : 0);
