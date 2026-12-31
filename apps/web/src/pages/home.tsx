import { packagePath, resultText, type ScanSummary } from '@taste/shared';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { CopyLine } from '../components/copy.tsx';
import { ScanBox } from '../components/scan-box.tsx';
import { DemoLabel, ScanList } from '../components/scan-list.tsx';
import { Loading, Problem } from '../components/states.tsx';
import { Tags } from '../components/tags.tsx';
import { lookOf, Mark, ResultTag, TONE } from '../components/verdict.tsx';
import type { PackagePage, Preset, Presets, ScanReport } from '../lib/api.ts';
import { startTest, useApi, useGo, useTitle } from '../lib/hooks.tsx';
import { ago } from '../lib/time.ts';

export function HomePage() {
  useTitle('TasteTester');
  const presets = useApi<Presets>('/api/presets');
  const demo = presets.data?.presets.find((preset) => preset.demo)?.latest ?? null;

  return (
    <div className="space-y-20 sm:space-y-24">
      <section className="grid items-start gap-x-14 gap-y-12 lg:grid-cols-[1.15fr_1fr]">
        <div className="space-y-7">
          <h1 className="text-[2.6rem] leading-[1.05] tracking-tight sm:text-6xl">
            Let a throwaway computer try that npm package first
          </h1>
          <p className="max-w-prose text-xl leading-snug text-ink-soft">
            TasteTester installs and uses a package on an isolated machine that holds only fake secrets. Then
            it shows you which files, servers and programs the package went for.
          </p>
          <ScanBox />
          <div className="space-y-2">
            <p className="font-semibold">Or from your terminal, instead of npm install:</p>
            <CopyLine command="taste add cool-dates" />
            <details>
              <summary className="link inline-block min-h-8 font-semibold">
                How to get the taste command
              </summary>
              <div className="mt-2 space-y-2">
                <CopyLine command={`npm install -g ${window.location.origin}/cli.tgz`} />
              </div>
            </details>
          </div>
        </div>
        {demo && <DemoTicket scan={demo} />}
      </section>

      <section aria-labelledby="how">
        <h2 id="how" className="text-3xl">
          How a test works
        </h2>
        <ol className="mt-7 grid gap-x-8 gap-y-7 sm:grid-cols-2 lg:grid-cols-4">
          <Course number={1} title="Clean the plate">
            Every test starts by resetting the machine to the same clean copy.
          </Course>
          <Course number={2} title="Install it">
            Install scripts are switched on. Only the npm registry can be reached.
          </Course>
          <Course number={3} title="Use it">
            The network is cut. A language model reads the README and calls the package's functions.
          </Course>
          <Course number={4} title="Write the label">
            Fixed rules turn what was recorded into tags, like the allergens on a menu, and mark what is new
            since an older version. The language model never decides the result.
          </Course>
        </ol>
      </section>

      <section aria-labelledby="recorded" className="grid gap-x-14 gap-y-10 lg:grid-cols-2">
        <div>
          <h2 id="recorded" className="text-3xl">
            What gets recorded
          </h2>
          <dl className="mt-5 divide-y divide-rim border-y border-rim">
            <Recorded name="Files">
              Every file it opens, changes or only looks for, even when the file is not there.
            </Recorded>
            <Recorded name="Servers">Every server it tries to reach. Blocked attempts count too.</Recorded>
            <Recorded name="Programs">Every command it starts, and anything it leaves running.</Recorded>
            <Recorded name="Variables">
              The names of the environment variables it asks for, never their values.
            </Recorded>
            <Recorded name="Planted secrets">
              Any copy of the fake keys and tokens we leave out for it.
            </Recorded>
          </dl>
        </div>
        <div>
          <h2 className="text-3xl">What a test cannot tell you</h2>
          <ul className="mt-5 list-disc space-y-3 pl-5">
            <li>
              Whether something is right for you. A tag is a fact, not an accusation: an AWS library has to
              open AWS logins, a date library does not.
            </li>
            <li>
              That a package has no problems. Without tags, nothing unusual was seen. That is not a promise.
            </li>
            <li>
              A package can notice that it is being watched, or wait for a certain day, and behave well until
              then.
            </li>
            <li>
              Only the functions that were called were tested. Each report lists the ones that were not.
            </li>
            <li>Tests run on Linux. A package may do something else on macOS or Windows.</li>
            <li>Dependencies change, so a result with nothing unusual is only reused for 7 days.</li>
          </ul>
        </div>
      </section>

      <Examples loaded={presets} />
      <Recent />
    </div>
  );
}

function Course({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="border-t-2 border-ink pt-3">
      <h3 className="text-xl">
        <span className="mr-2 font-mono font-normal text-ink-soft">{number}</span>
        {title}
      </h3>
      <p className="mt-1.5 text-ink-soft">{children}</p>
    </li>
  );
}

function Recorded({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-5 gap-y-0.5 py-3 sm:grid-cols-[9rem_1fr]">
      <dt className="font-semibold">{name}</dt>
      <dd className="text-ink-soft">{children}</dd>
    </div>
  );
}

/** The real saved result of our demo package, printed like an order ticket. */
function DemoTicket({ scan }: { scan: ScanSummary }) {
  const { data: report } = useApi<ScanReport>(`/api/scans/${scan.id}`);
  const lines = report?.evidence.filter((line) => line.tag).slice(0, 4) ?? [];
  return (
    <aside aria-label="Example result" className="ticket rounded-t-xl bg-plate shadow-sm lg:mt-3">
      <div className="px-6 pt-6 pb-8">
        <p className="flex flex-wrap items-center justify-between gap-2 text-base text-ink-soft">
          <DemoLabel />
          <span>{ago(scan.finishedAt ?? scan.createdAt)}</span>
        </p>
        <p className="mt-4 font-mono text-lg font-bold wrap-anywhere">
          {scan.package}
          <span className="font-normal text-ink-soft">@{scan.version}</span>
        </p>
        <p
          className={`mt-3 inline-flex items-center gap-2 rounded-lg px-3 py-2 text-lg font-bold ${TONE[lookOf(scan)]}`}
        >
          <Mark look={lookOf(scan)} className="size-6" />
          {resultText(scan)}
        </p>
        {report ? (
          <ul className="mt-5 divide-y divide-dashed divide-rim-strong border-y border-dashed border-rim-strong">
            {lines.map((line) => (
              <li key={line.id} className="py-3">
                <p className="font-semibold wrap-anywhere">{line.tag}</p>
                <p className="text-base text-ink-soft">{line.note}</p>
              </li>
            ))}
          </ul>
        ) : (
          <div className="mt-5">
            <Loading rows={2} label="Loading the example" />
          </div>
        )}
        <p className="mt-5">
          <Link to={packagePath(scan.package, scan.version)} className="link font-semibold">
            Read the whole report
          </Link>
        </p>
      </div>
    </aside>
  );
}

function Examples({ loaded }: { loaded: ReturnType<typeof useApi<Presets>> }) {
  const { data, error, loading, reload } = loaded;
  return (
    <section aria-labelledby="examples">
      <h2 id="examples" className="text-3xl">
        Try an example
      </h2>
      <p className="mt-2 max-w-prose text-ink-soft">
        Open a saved report, or watch a new test live. A live test takes about half a minute and counts as one
        of your new tests for today.
      </p>
      <div className="mt-5">
        {error ? (
          <Problem error={error} retry={reload} />
        ) : loading || !data ? (
          <Loading rows={2} label="Loading examples" />
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2">
            {data.presets.map((preset) => (
              <Example key={preset.package} preset={preset} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function Example({ preset }: { preset: Preset }) {
  const { busy, problem, go } = useGo();
  const { version } = preset;
  const name = version ? `${preset.package}@${version}` : preset.package;
  return (
    <li className={`card flex flex-col gap-3 p-5 ${version ? 'sm:col-span-2' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-mono text-lg wrap-anywhere">
          {preset.package}
          {version && <span className="font-normal text-ink-soft">@{version}</span>}
        </h3>
        {preset.latest && <ResultTag scan={preset.latest} />}
      </div>
      <div className="flex-1 space-y-2.5">
        <p className="max-w-prose text-ink-soft">{preset.about}</p>
        {preset.latest && <Tags scan={preset.latest} most={3} />}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {preset.latest && (
          <Link
            className="link inline-flex min-h-11 items-center font-semibold"
            to={packagePath(preset.latest.package, preset.latest.version)}
          >
            Open the report<span className="sr-only"> of {name}</span>
          </Link>
        )}
        <button
          type="button"
          className="link min-h-11 font-semibold"
          onClick={() => go(() => startTest(name, true))}
          disabled={busy}
        >
          {busy ? 'Starting' : 'Watch a live test'}
          <span className="sr-only"> of {name}</span>
        </button>
      </div>
      {problem && (
        <p role="alert" className="text-paprika">
          {problem}
        </p>
      )}
    </li>
  );
}

function Recent() {
  const { data, error, loading, reload } = useApi<PackagePage>('/api/packages');
  if (data && data.items.length === 0) return null;
  return (
    <section aria-labelledby="recent">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="recent" className="text-3xl">
          Recently tested
        </h2>
        <Link to="/packages" className="link font-semibold">
          All tested packages
        </Link>
      </div>
      <div className="mt-5">
        {error ? (
          <Problem error={error} retry={reload} />
        ) : loading || !data ? (
          <Loading rows={4} label="Loading recent tests" />
        ) : (
          <ScanList scans={data.items.slice(0, 6)} />
        )}
      </div>
    </section>
  );
}
