import { packagePath, parsePackageSpec } from '@taste/shared';
import { type FormEvent, useId, useState } from 'react';
import { ApiError, get, type Lookup } from '../lib/api.ts';
import { startTest, useGo } from '../lib/hooks.tsx';

/** Opens a saved result when there is one, and starts a new test when there is not. */
export function ScanBox({ initial = '', label = 'npm package' }: { initial?: string; label?: string }) {
  const [text, setText] = useState(initial);
  const { busy, problem, go, clear } = useGo();
  const id = useId();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void go(async () => {
      const spec = parsePackageSpec(text);
      if (!spec.ok) throw new ApiError(400, { error: spec.error });
      const found = await get<Lookup>(`/api/lookup?package=${encodeURIComponent(text.trim())}`);
      if (found.saved) return packagePath(found.package, found.version);
      return startTest(`${found.package}@${found.version}`);
    });
  };

  return (
    <form onSubmit={submit} noValidate>
      <label htmlFor={id} className="mb-1.5 block font-semibold">
        {label}
      </label>
      <div className="flex flex-col gap-2.5 sm:flex-row">
        <input
          id={id}
          className="field"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            clear();
          }}
          placeholder="cool-dates or cool-dates@1.2.0"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={problem !== null}
          aria-describedby={`${id}-status`}
        />
        <button type="submit" className="button min-h-12 shrink-0" disabled={busy}>
          {busy ? 'Looking it up' : 'Test it'}
        </button>
      </div>
      <div id={`${id}-status`} aria-live="polite" className="mt-2">
        {problem && <p className="font-semibold text-paprika">{problem}</p>}
      </div>
    </form>
  );
}
