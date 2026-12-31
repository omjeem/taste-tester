import { type ReactNode, useEffect } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';

export const GITHUB = 'https://github.com/omjeem/taste-tester';
const PORTFOLIO = 'https://www.ommishra.tech/?source=taste-tester';
const EMAIL = 'mailto:omjeem558@gmail.com?subject=TasteTester';

function Spoon() {
  return (
    <svg viewBox="0 0 32 32" className="size-8 shrink-0" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="8" className="fill-aubergine" />
      <path
        d="M12.200 6.500c-3 0-4.700 2.900-4.700 6 0 2.700 1.400 4.500 3.300 5.100l-.6 7.700a2 2 0 0 0 4 0l-.6-7.700c1.900-.6 3.300-2.400 3.300-5.100 0-3.100-1.700-6-4.700-6z"
        className="fill-porcelain"
      />
      <circle cx="22.500" cy="11" r="2.400" fill="#e3b23c" />
      <circle cx="24" cy="18.500" r="1.500" fill="#e3b23c" opacity=".75" />
    </svg>
  );
}

/** Fly.io asks that its name links to its home page. Its logo would need their written permission. */
export function FlyLink() {
  return (
    <a className="link" href="https://fly.io">
      Fly.io
    </a>
  );
}

function NavItem({ to, children }: { to: string; children: ReactNode }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        `inline-flex min-h-11 items-center px-2.5 font-semibold underline-offset-8 hover:underline ${isActive ? 'text-aubergine underline decoration-2' : 'text-ink'}`
      }
    >
      {children}
    </NavLink>
  );
}

export function Layout() {
  const { pathname } = useLocation();

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page starts at the top.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#content"
        className="button sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-10"
      >
        Skip to the content
      </a>
      <header className="border-b border-rim">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-4 px-4 py-2 sm:px-6">
          <Link
            to="/"
            className="mr-auto inline-flex min-h-11 items-center gap-2.5 text-lg font-bold tracking-tight"
          >
            <Spoon />
            TasteTester
          </Link>
          <nav aria-label="Main" className="-mx-2.5 flex flex-wrap items-center">
            <NavItem to="/packages">Packages</NavItem>
            <NavItem to="/my-tests">My tests</NavItem>
            <a
              className="hidden min-h-11 items-center px-2.5 font-semibold underline-offset-8 hover:underline sm:inline-flex"
              href={GITHUB}
            >
              GitHub
            </a>
          </nav>
        </div>
      </header>
      <main
        id="content"
        tabIndex={-1}
        className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 outline-none sm:px-6 sm:py-12"
      >
        <Outlet />
      </main>
      <footer className="border-t border-rim">
        <div className="mx-auto max-w-5xl space-y-2 px-4 py-8 text-base text-ink-soft sm:px-6">
          <p className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-3 text-ink">
            <a className="button-quiet" href={EMAIL}>
              Contact
            </a>
            <a className="link inline-flex min-h-11 items-center font-semibold" href={GITHUB}>
              GitHub
            </a>
            <span>
              Made by{' '}
              <a className="link inline-flex min-h-11 items-center font-semibold" href={PORTFOLIO}>
                ommishra.tech
              </a>
            </span>
          </p>
          <p>
            TasteTester shows what it saw while a package was installed and used on a test machine. It cannot
            prove that a package has no problems.
          </p>
          <p>
            There are no accounts. This site sets one cookie, a random number that counts your new tests and
            keeps your list of tests.
          </p>
          <p>
            TasteTester is an independent project that runs on <FlyLink /> Sprites.
          </p>
        </div>
      </footer>
    </div>
  );
}
