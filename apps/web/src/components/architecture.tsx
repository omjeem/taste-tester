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
 * What runs where, what surrounds what, and what goes back and forth. It is drawn with ordinary text and boxes, so it
 * can be read aloud, follows the colours of the page and folds up on a phone. The README shows pictures of it,
 * .github/architecture-*.png.
 *
 * On a wide screen the doors of Fly.io are in its right wall, with Gemini and npm behind them. On a phone they are in
 * the floor. That is only a matter of which row and column a box is in.
 */
export function Architecture() {
  return (
    <figure className="grid grid-cols-2 gap-x-3 lg:grid-cols-[minmax(0,1fr)_9rem_9.5rem] lg:gap-x-0">
      <figcaption className="sr-only">
        Architecture: what runs where, what surrounds the package, and what goes back and forth.
      </figcaption>

      <div className="card col-[1/3] row-start-1 flex flex-col gap-x-5 gap-y-3 p-3 sm:flex-row sm:items-center sm:px-5">
        <p className="text-lg font-bold">You</p>
        <div className="grid grow grid-cols-2 gap-3">
          <Part name="Browser" tech="React" />
          <Part name="Terminal" tech="taste add" />
        </div>
      </div>
      <Flow there="name of a package" back="the report" className="col-[1/3] row-start-2 mt-3" />

      <div className="col-[1/3] row-[3/8] rounded-2xl border-2 border-aubergine bg-aubergine-tint" />
      <p className="z-1 col-[1/3] row-start-3 px-4 pt-3 text-lg font-bold sm:px-6">
        <FlyLink />
      </p>

      <Machine name="Main Sprite" about="never runs an unknown package" className="row-start-4 mt-2 lg:mr-0">
        <div className="grid gap-1.5 sm:grid-cols-[minmax(0,1fr)_1.5rem_minmax(0,1fr)_1.5rem_minmax(0,1.35fr)] sm:items-center">
          <Part name="Website and API" tech="Fastify">
            limits per visitor
          </Part>
          <Arrow phone="down" wide="right" />
          <Part name="Queue" tech="SQLite">
            waits for a free machine
          </Part>
          <Arrow phone="down" wide="right" />
          <Agent />

          <Arrow phone={null} wide="up" className="sm:col-start-1 sm:row-start-2" />
          <Arrow phone="up" wide="up" className="sm:col-start-5 sm:row-start-2" />

          <Part name="Log reader" tech="strace → facts" className="sm:col-start-5 sm:row-start-3">
            files, servers, programs
          </Part>
          <Arrow phone="down" wide="left" className="sm:col-start-4 sm:row-start-3" />
          <Part name="Fixed rules" tech="facts → tags" step={4} className="sm:col-start-3 sm:row-start-3">
            decide the result
          </Part>
          <Arrow phone="down" wide="left" className="sm:col-start-2 sm:row-start-3" />
          <Part name="Report" tech="SQLite" className="sm:col-start-1 sm:row-start-3">
            with what is new
          </Part>
        </div>
      </Machine>

      <Flow
        there="reset, lock, run"
        middle="Sprites API"
        back="the recording"
        className="col-[1/3] row-start-5 lg:col-[1/2]"
      />

      <Machine
        name="Test Sprite 1"
        about="throwaway, one test at a time"
        className="row-start-6 lg:mr-0"
        twin
      >
        <Part name="Clean checkpoint" tech="put back before and after every test" step={1} wide />
        <Arrow phone="down" wide="down" />
        <Shell
          name="Wrapper"
          tech="taste-run, systemd"
          about="no way to the machine’s controls, time and memory limits"
        >
          <Shell name="Watcher" tech="strace, as root" about="writes down every file, server and program">
            <Shell name="Locked-down user" tech="tester, no sudo">
              <div className="grid gap-1.5 sm:grid-cols-[minmax(0,1fr)_1.5rem_minmax(0,1fr)_1.5rem_minmax(0,1fr)] sm:items-center">
                <div className="grid gap-1.5">
                  <Part name="npm install" step={2} />
                  <Part name="Agent’s script" step={3} agent />
                </div>
                <Arrow phone="down" wide="right" />
                <Part name="The package" unknown>
                  unknown code
                </Part>
                <Arrow phone="down" wide="right" />
                <Part name="Fake secrets">SSH key, AWS login, tokens</Part>
              </div>
              <Part name="Variable watcher" tech="Node.js hook, notes their names" wide className="mt-2" />
            </Shell>
          </Shell>
        </Shell>
        <div className="grid gap-x-1.5 sm:grid-cols-[minmax(0,1fr)_1.5rem_minmax(0,1fr)_1.5rem_minmax(0,1fr)] sm:items-center">
          <Arrow phone="down" wide="down" className="sm:col-span-1 sm:col-start-1" />
          <Part name="Log" tech="root only" className="sm:col-start-1">
            the package cannot touch it
          </Part>
          <Arrow phone="down" wide="right" />
          <Part name="Secret search" tech="grep">
            finds copies, also encoded
          </Part>
          <Arrow phone="down" wide="right" />
          <Part name="Packer" tech="Brotli">
            leaves out npm’s own files
          </Part>
        </div>
      </Machine>

      <Door name="Connector" className="col-[1/2] ml-3 lg:row-start-4 lg:mr-0.5 lg:ml-4">
        adds the key
      </Door>
      <Door name="Network lock" className="col-[2/3] mr-3 lg:row-start-6 lg:mr-0.5 lg:ml-4">
        <span className="mt-1 flex items-center gap-1.5">
          <StepNumber>{2}</StepNumber> only npm
        </span>
        <span className="mt-1 flex items-center gap-1.5">
          <StepNumber>{3}</StepNumber> nothing
        </span>
      </Door>
      <Outside name="Gemini" className="col-[1/2] pl-3 lg:row-start-4 lg:pl-0">
        the agent’s language model
      </Outside>
      <Outside name="npm registry" className="col-[2/3] pr-3 lg:row-start-6 lg:pr-0">
        and nodejs.org
      </Outside>
    </figure>
  );
}

function Machine(props: {
  name: string;
  about: string;
  className: string;
  /** There is a second one that is exactly the same. It looks out from behind this one. */
  twin?: boolean;
  children: ReactNode;
}) {
  const { name, about, className, twin = false, children } = props;
  return (
    <div className={`z-1 col-[1/3] mx-3 mb-4 sm:mx-5 lg:col-[1/2] ${className}`}>
      <div className="relative rounded-xl border border-rim-strong bg-plate p-3 sm:p-4">
        <p className="mb-3 flex flex-wrap items-baseline gap-x-3">
          <span className="text-lg font-bold">{name}</span>
          <span className="text-base text-ink-soft">{about}</span>
        </p>
        {children}
      </div>
      {twin && (
        <div className="mx-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-b-xl border border-t-0 border-rim-strong bg-plate px-3 py-2 text-base">
          <span className="font-bold">Test Sprite 2</span>
          <span className="text-ink-soft">for a second test</span>
          <Layers names={['wrapper', 'watcher', 'user']} />
        </div>
      )}
    </div>
  );
}

/** The same boxes around a package once more, but small. */
function Layers({ names: [name, ...inside] }: { names: string[] }) {
  if (!name) {
    return (
      <span className="rounded border-2 border-paprika bg-paprika-tint px-1.5 text-sm leading-5">
        package
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border-2 border-ink-soft py-0.5 pr-0.5 pl-1.5 text-sm leading-5">
      {name}
      <Layers names={inside} />
    </span>
  );
}

/** Something that surrounds what is inside it. */
function Shell(props: { name: string; tech: string; about?: string; children: ReactNode }) {
  const { name, tech, about, children } = props;
  return (
    <div className="rounded-xl border-2 border-ink-soft p-2 sm:p-2.5">
      <p className="mb-2 px-1 text-base leading-snug">
        <span className="font-bold">{name}</span> <Tech>{tech}</Tech>
        {about && <span className="block text-ink-soft">{about}</span>}
      </p>
      {children}
    </div>
  );
}

function Part(props: {
  name: string;
  tech?: string;
  step?: number;
  agent?: boolean;
  unknown?: boolean;
  /** Everything on one line, where there is room. */
  wide?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const { name, tech, step, agent = false, unknown = false, wide = false, className = '', children } = props;
  const look = agent
    ? 'bg-aubergine text-on-aubergine'
    : unknown
      ? 'border-2 border-paprika bg-paprika-tint'
      : 'border border-rim-strong/60 bg-plate';
  return (
    <div className={`rounded-lg px-2.5 py-2 text-base leading-snug ${look} ${className}`}>
      <span className="flex items-center justify-between gap-2">
        <span className={wide ? 'flex flex-wrap items-baseline gap-x-3' : ''}>
          <span className="font-bold">{name}</span>
          {tech && <Tech className={wide ? '' : 'block'}>{tech}</Tech>}
        </span>
        {step && <StepNumber onAgent={agent}>{step}</StepNumber>}
      </span>
      {children && <span className={`block ${unknown ? '' : 'text-ink-soft'}`}>{children}</span>}
    </div>
  );
}

function Tech({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <span className={`font-mono text-sm text-ink-soft ${className}`}>{children}</span>;
}

/** The agent goes round: what happened decides what it tries next. */
function Agent() {
  const round = ['chooses what to try', 'writes a script', 'script is checked', 'sees what happened'];
  return (
    <div className="rounded-lg bg-aubergine px-2.5 py-2 text-base leading-snug text-on-aubergine">
      <span className="flex items-center justify-between gap-2 font-bold">
        Agent <StepNumber onAgent>{3}</StepNumber>
      </span>
      <span className="block">reads the README, then</span>
      <span className="mt-1.5 flex items-stretch gap-1">
        <span className="grid grow gap-1">
          {round.map((what) => (
            <span key={what} className="rounded border border-on-aubergine/50 px-1.5 text-sm leading-6">
              {what}
            </span>
          ))}
        </span>
        <span
          aria-hidden="true"
          className="relative my-3 w-3 shrink-0 rounded-r-lg border-2 border-l-0 border-current"
        >
          <Head className="absolute -top-[7px] -left-1.5 rotate-180 fill-current" />
        </span>
      </span>
      <span className="mt-1 block text-sm">again, at most 4 times</span>
    </div>
  );
}

/** A door in the wall of Fly.io: the only way out for the machine next to it. */
function Door({ name, className, children }: { name: string; className: string; children: ReactNode }) {
  return (
    <div
      className={`z-1 row-start-7 rounded-t-xl border-2 border-b-0 border-aubergine bg-plate px-3 pt-2 pb-3 text-base leading-snug lg:col-[2/3] lg:self-center lg:rounded-l-xl lg:rounded-tr-none lg:border-r-0 lg:border-b-2 lg:pr-2 lg:pb-2 ${className}`}
    >
      <span className="block font-bold text-aubergine">{name}</span>
      <span className="text-ink-soft">{children}</span>
    </div>
  );
}

function Outside({ name, className, children }: { name: string; className: string; children: ReactNode }) {
  return (
    <div
      className={`row-start-8 flex flex-col items-center lg:col-[3/4] lg:flex-row lg:self-center ${className}`}
    >
      <span aria-hidden="true" className="flex shrink-0 flex-col items-center lg:w-9 lg:flex-row">
        <span className="h-5 w-0.5 bg-ink-soft lg:h-0.5 lg:w-auto lg:grow" />
        <Head className="rotate-90 fill-ink-soft lg:rotate-0" />
      </span>
      <div className="card mt-1 w-full grow border-dashed border-rim-strong px-3 py-2 text-base leading-snug lg:mt-0 lg:ml-1">
        <span className="block font-bold">{name}</span>
        <span className="text-ink-soft">{children}</span>
      </div>
    </div>
  );
}

/** What goes down to the next machine, and what comes back up. */
function Flow(props: { there: string; middle?: string; back: string; className: string }) {
  const { there, middle, back, className } = props;
  return (
    <div
      className={`z-1 mb-3 flex items-center justify-center gap-x-4 text-base leading-tight font-semibold sm:gap-x-8 ${className}`}
    >
      <span className="flex items-center gap-2 text-right">
        {there}
        <Long className="flex-col" head="rotate-90" />
      </span>
      {middle && <Tech>{middle}</Tech>}
      <span className="flex items-center gap-2">
        <Long className="flex-col-reverse" head="-rotate-90" />
        {back}
      </span>
    </div>
  );
}

function Long({ className, head }: { className: string; head: string }) {
  return (
    <span aria-hidden="true" className={`flex shrink-0 items-center ${className}`}>
      <span className="h-6 w-0.5 bg-ink-soft" />
      <Head className={`fill-ink-soft ${head}`} />
    </span>
  );
}

const TURN = { right: '', down: 'rotate-90', left: 'rotate-180', up: '-rotate-90' };
const TURN_WIDE = { right: 'sm:rotate-0', down: 'sm:rotate-90', left: 'sm:rotate-180', up: 'sm:-rotate-90' };
type Way = keyof typeof TURN;

/** A short arrow between two boxes. On a phone the boxes are below each other, so it can point another way there. */
function Arrow({ phone, wide, className = '' }: { phone: Way | null; wide: Way; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`h-6 place-items-center justify-self-center ${phone ? 'grid' : 'hidden sm:grid'} ${className}`}
    >
      <svg
        viewBox="0 0 22 12"
        aria-hidden="true"
        className={`h-3 w-5.5 fill-ink-soft ${phone ? TURN[phone] : ''} ${TURN_WIDE[wide]}`}
      >
        <path d="M0 5h13V0l9 6-9 6V7H0z" />
      </svg>
    </span>
  );
}

function Head({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 10 12" aria-hidden="true" className={`h-3 w-2.5 shrink-0 ${className}`}>
      <path d="M0 0l10 6-10 6z" />
    </svg>
  );
}
