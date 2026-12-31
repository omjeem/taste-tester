import { noMachineText, type ScanReport, type Stage } from '@taste/shared';
import { Mark } from './verdict.tsx';

const STAGES: { stage: Stage; text: string }[] = [
  { stage: 'waiting', text: 'Wait for a free test machine' },
  { stage: 'resetting', text: 'Reset it to a clean copy' },
  { stage: 'installing', text: 'Install the package' },
  { stage: 'using', text: 'Cut the network and use it' },
  { stage: 'reviewing', text: 'Write down what it did' },
];

/** Where a running test is. Screen readers hear each new stage. */
export function Progress({ report }: { report: ScanReport }) {
  const now = STAGES.findIndex(({ stage }) => stage === report.stage);
  const ahead = report.queuePosition ?? 0;
  const stuck = noMachineText(report);
  if (report.testMachines === 'none')
    return (
      <p className="max-w-prose text-xl leading-snug" aria-live="polite">
        {stuck}
      </p>
    );
  return (
    <div>
      <p className="sr-only" aria-live="polite">
        {STAGES[now]?.text}
      </p>
      <ol className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-x-6">
        {STAGES.map(({ stage, text }, i) => (
          <li
            key={stage}
            aria-current={i === now ? 'step' : undefined}
            className={`flex items-center gap-2 ${i === now ? 'font-semibold text-aubergine' : 'text-ink-soft'}`}
          >
            {i < now && (
              <span className="grid size-5 place-items-center rounded-full bg-aubergine-tint text-xs text-aubergine">
                {'\u2713'}
              </span>
            )}
            {i === now && <Mark look="busy" />}
            {i > now && <span className="size-5 rounded-full border-2 border-dashed border-rim-strong" />}
            <span>
              {text}
              {i < now && <span className="sr-only"> (done)</span>}
            </span>
          </li>
        ))}
      </ol>
      <p className={`mt-4 max-w-prose ${stuck ? 'font-semibold' : 'text-ink-soft'}`} aria-live="polite">
        {stuck
          ? stuck
          : report.stage === 'waiting' && ahead > 0
            ? `${ahead} other test${ahead === 1 ? ' is' : 's are'} ahead of this one. Each takes about half a minute.`
            : 'This usually takes about half a minute. You can close this page and come back to it.'}
      </p>
    </div>
  );
}
