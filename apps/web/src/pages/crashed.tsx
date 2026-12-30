import { Notice } from '../components/states.tsx';
import { useTitle } from '../lib/hooks.tsx';

/** Shown when one of our own pages has a bug. Both ways out load everything again. */
export function CrashedPage() {
  useTitle('Something broke');
  return (
    <main role="alert" className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-12">
      <Notice title="This page stopped working">
        <p>That is a mistake on our side. Your tests and their results are still there.</p>
        <p className="flex flex-wrap items-center gap-4">
          <button type="button" className="button" onClick={() => window.location.reload()}>
            Reload the page
          </button>
          <a href="/" className="link">
            Go to the home page
          </a>
        </p>
      </Notice>
    </main>
  );
}
