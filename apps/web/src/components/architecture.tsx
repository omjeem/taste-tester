import type { ReactNode } from 'react';
import { FlyLink } from './layout.tsx';

/** The same number stands in the drawing and next to the step that it belongs to. */
export function StepNumber({ children, onAgent = false }: { children: number; onAgent?: boolean }) {
  return (
    <span
      className={`inline-grid size-6 shrink-0 place-items-center rounded-full text-sm font-bold ${onAgent ? 'bg-on-aubergine text-aubergine' : 'bg-ink text-porcelain'}`}
    >
      <span className="sr-only">Step </span>
      {children}
    </span>
  );
}

/**
 * What runs where, and what goes back and forth. It is drawn with ordinary text and boxes, so it can be read aloud,
 * follows the colours of the page and folds up on a phone. The README shows pictures of it, .github/architecture-*.png.
 */
export function Architecture() {
  return (
    <figure className="grid lg:grid-cols-[9.5rem_6rem_minmax(0,1fr)]">
      <figcaption className="sr-only">
        Architecture: what runs where, and what goes back and forth.
      </figcaption>
      <div className="card self-center p-4">
        <p className="text-lg font-bold">You</p>
        <ul className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-1">
          <Part name="Browser">This website</Part>
          <Part name="Terminal">The taste command</Part>
        </ul>
      </div>
      <Flow there="a package" back="the report" />
      <div className="rounded-2xl border-2 border-aubergine bg-aubergine-tint px-3 pt-3 sm:px-5">
        <p className="text-lg font-bold">
          <FlyLink />
        </p>
        <div className={`mt-2 grid ${COLUMNS}`}>
          <Machine name="Main Sprite" about="Runs the app, never an unknown package.">
            <Part name="Website and API">React and Fastify, updated live.</Part>
            <Part name="Queue and results">SQLite. A test waits here for a free machine.</Part>
            <Part name="Agent" step={3} agent>
              Reads the README, then:
              <Loop />
            </Part>
            <Part name="Fixed rules" step={4}>
              Turn the recording into tags. Only they decide the result.
            </Part>
          </Machine>
          <Flow there="scripts" back="what happened" besideAgent />
          <Machine name="Test Sprite" about="A throwaway computer, for one test at a time.">
            <Part name="Clean copy" step={1}>
              Put back before and after every test.
            </Part>
            <Part name="The package" step={2}>
              Installed and used, without any special rights.
            </Part>
            <Part name="Fake secrets">Keys and logins that lead nowhere.</Part>
            <Part name="Recorder">strace notes files, servers and programs.</Part>
          </Machine>
        </div>
        <div className={`mt-4 grid grid-cols-2 gap-x-3 ${COLUMNS}`}>
          <Gate name="Connector">Adds the key for Gemini, so the app never has it.</Gate>
          <Gate name="Network lock" last>
            Lets npm through while installing, then nothing.
          </Gate>
        </div>
      </div>
      <div className={`grid grid-cols-2 gap-x-3 px-3.5 sm:px-5.5 lg:col-start-3 ${COLUMNS}`}>
        <Outside name="Gemini">The language model that the agent thinks with.</Outside>
        <Outside name="npm registry" last>
          Where packages come from.
        </Outside>
      </div>
    </figure>
  );
}

/** The two machines, their doors and what is behind them share these columns. */
const COLUMNS = 'lg:grid-cols-[minmax(0,1.15fr)_6.5rem_minmax(0,1fr)] lg:gap-x-0';

function Machine({ name, about, children }: { name: string; about: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-rim-strong bg-plate p-3 sm:p-4">
      <p className="text-lg font-bold">{name}</p>
      <p className="text-base text-ink-soft">{about}</p>
      <ul className="mt-3 space-y-2">{children}</ul>
    </div>
  );
}

function Part(props: { name: string; step?: number; agent?: boolean; children: ReactNode }) {
  const { name, step, agent = false, children } = props;
  return (
    <li
      className={`rounded-lg px-3 py-2 text-base leading-snug ${agent ? 'bg-aubergine text-on-aubergine' : 'border border-rim'}`}
    >
      <span className="flex items-center justify-between gap-2 font-bold">
        {name}
        {step && <StepNumber onAgent={agent}>{step}</StepNumber>}
      </span>
      <span className={agent ? '' : 'text-ink-soft'}>{children}</span>
    </li>
  );
}

/** A door in the wall of Fly.io: the only way out for the machine above it. */
function Gate({ name, last = false, children }: { name: string; last?: boolean; children: ReactNode }) {
  return (
    <div
      className={`rounded-t-xl border-2 border-b-0 border-aubergine bg-plate px-3 pt-2 pb-3 text-base leading-snug ${last ? 'lg:col-start-3' : ''}`}
    >
      <span className="block font-bold text-aubergine">{name}</span>
      <span className="text-ink-soft">{children}</span>
    </div>
  );
}

function Outside({ name, last = false, children }: { name: string; last?: boolean; children: ReactNode }) {
  return (
    <div className={`flex flex-col items-center ${last ? 'lg:col-start-3' : ''}`}>
      <span aria-hidden="true" className="h-6 w-0.5 bg-ink-soft" />
      <Head className="rotate-90 fill-ink-soft" />
      <div className="card mt-1 w-full grow px-3 py-2 text-base leading-snug">
        <span className="block font-bold">{name}</span>
        <span className="text-ink-soft">{children}</span>
      </div>
    </div>
  );
}

/** The agent goes round: what happened decides what it tries next. */
function Loop() {
  return (
    <span className="mt-0.5 flex items-stretch gap-1.5">
      <span className="shrink-0">
        <span className="block">chooses what to try</span>
        <span className="block">writes a script</span>
        <span className="block">looks at what happened</span>
      </span>
      <span
        aria-hidden="true"
        className="relative my-2.5 w-3 shrink-0 rounded-r-lg border-2 border-l-0 border-current"
      >
        <Head className="absolute -top-[7px] -left-2.5 rotate-180 fill-current" />
      </span>
      <span className="self-center text-sm leading-tight">again, until it has seen enough</span>
    </span>
  );
}

/** What goes from one box to the next, and what comes back. Side by side on a phone, otherwise one above the other. */
function Flow(props: { there: string; back: string; besideAgent?: boolean }) {
  const { there, back, besideAgent = false } = props;
  return (
    <div
      className={`flex justify-center gap-10 py-3 lg:flex-col lg:gap-6 lg:px-2 lg:py-0 ${besideAgent ? 'lg:pt-36' : ''}`}
    >
      <div className="flex items-center gap-2 text-base font-semibold lg:block lg:text-center">
        <span className="leading-tight">{there}</span>
        <span aria-hidden="true" className="flex flex-col items-center lg:mt-1 lg:flex-row">
          <span className="h-6 w-0.5 bg-ink-soft lg:h-0.5 lg:w-auto lg:grow" />
          <Head className="rotate-90 fill-ink-soft lg:rotate-0" />
        </span>
      </div>
      <div className="flex items-center gap-2 text-base font-semibold lg:block lg:text-center">
        <span aria-hidden="true" className="flex flex-col items-center lg:mb-1 lg:flex-row">
          <Head className="-rotate-90 fill-ink-soft lg:rotate-180" />
          <span className="h-6 w-0.5 bg-ink-soft lg:h-0.5 lg:w-auto lg:grow" />
        </span>
        <span className="leading-tight">{back}</span>
      </div>
    </div>
  );
}

function Head({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 10 12" aria-hidden="true" className={`h-3 w-2.5 shrink-0 ${className}`}>
      <path d="M0 0l10 6-10 6z" />
    </svg>
  );
}
