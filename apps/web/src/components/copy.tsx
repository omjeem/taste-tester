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
      <code className="flex-1 overflow-x-auto px-4 py-2.5 whitespace-nowrap">
        <span aria-hidden="true" className="text-ink-soft select-none">
          ${' '}
        </span>
        {command}
      </code>
      <button
        type="button"
        onClick={copy}
        className="min-h-11 border-l border-rim-strong px-4 font-semibold hover:bg-aubergine-tint"
      >
        <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
}
