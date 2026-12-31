import { useState } from 'react';

/** A command that can be copied with one click. */
export function CopyLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Without permission for the clipboard the text can still be selected by hand.
    }
  };
  return (
    <div className="flex items-stretch overflow-hidden rounded-lg border border-rim-strong bg-plate">
      <code className="flex min-w-0 flex-1 gap-2.5 px-4 py-2.5">
        <span aria-hidden="true" className="text-ink-soft select-none">
          $
        </span>
        <span className="min-w-0 wrap-anywhere">{command}</span>
      </code>
      <button
        type="button"
        onClick={copy}
        className="min-h-11 border-l border-rim-strong px-4 font-semibold hover:bg-aubergine-tint"
      >
        <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
        <span className="sr-only"> {command}</span>
      </button>
    </div>
  );
}
