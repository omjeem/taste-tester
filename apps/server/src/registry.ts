import { readFileSync } from 'node:fs';
import { isExactVersion, type PackageSpec } from '@taste/shared';
import semver from 'semver';

export type PackageInfo = {
  name: string;
  version: string;
  description: string | null;
  readme: string | null;
  publishedAt: number | null;
  /** When the first version of the package appeared. */
  firstPublishedAt: number | null;
  /** The version to compare this one with, or null when there is none that is old enough. */
  olderVersion: string | null;
  /** Commands that npm runs during an install, as the package declares them. */
  installScripts: string[];
  /** Commands that the package adds. */
  commands: string[];
  /** A package that we wrote and that is not on npm. */
  demo: boolean;
};

export class RegistryError extends Error {
  readonly code: 'not_found' | 'unavailable';

  constructor(code: 'not_found' | 'unavailable', message: string) {
    super(message);
    this.name = 'RegistryError';
    this.code = code;
  }
}

export interface Registry {
  /** Finds the exact version that a name, range or tag stands for. */
  find(spec: PackageSpec): Promise<PackageInfo>;
  /** How often npm says that the package was downloaded in the last week. */
  downloads(name: string): Promise<number>;
}

const REGISTRY = 'https://registry.npmjs.org';
const DOWNLOADS = 'https://api.npmjs.org/downloads/point/last-week';
const LARGEST_ANSWER = 60 * 1024 * 1024;
const WEEK = 7 * 24 * 60 * 60 * 1000;

type Manifest = {
  name?: string;
  version?: string;
  description?: unknown;
  scripts?: Record<string, unknown>;
  bin?: string | Record<string, unknown>;
  gypfile?: boolean;
  readme?: unknown;
};
type Packument = {
  versions?: Record<string, Manifest>;
  'dist-tags'?: Record<string, string>;
  time?: Record<string, string>;
  readme?: unknown;
};

export const DEMO_FOLDER = new URL('../../../fixtures/demo-package/', import.meta.url);
export const DEMO_FILES = ['package.json', 'index.js', 'README.md'];
const demoManifest = JSON.parse(readFileSync(new URL('package.json', DEMO_FOLDER), 'utf8')) as Manifest;
export const DEMO_NAME = String(demoManifest.name);

export function createRegistry(fetcher: typeof fetch = fetch): Registry {
  return {
    async find({ name, wanted }) {
      if (name === DEMO_NAME) {
        const readme = readFileSync(new URL('README.md', DEMO_FOLDER), 'utf8');
        return { ...describe(demoManifest, name), readme, demo: true };
      }

      // The full document has the README and the dates, but can be tens of megabytes for a popular package.
      const document = await load<Packument>(fetcher, REGISTRY, name);
      const versions = document.versions ?? {};
      const version = choose(wanted, versions, document['dist-tags'] ?? {});
      const manifest = version ? versions[version] : undefined;
      if (!version || !manifest) {
        throw new RegistryError('not_found', `${name} has no version that matches "${wanted}".`);
      }
      return {
        ...describe({ ...manifest, version }, name),
        readme: text(manifest.readme) ?? text(document.readme),
        publishedAt: time(document.time?.[version]),
        firstPublishedAt: time(document.time?.created),
        olderVersion: olderThan(version, document),
      };
    },
    async downloads(name) {
      const { downloads } = await load<{ downloads?: unknown }>(fetcher, DOWNLOADS, name);
      if (typeof downloads !== 'number' || !Number.isSafeInteger(downloads) || downloads < 0)
        throw new RegistryError('unavailable', `npm did not say how often ${name} is downloaded.`);
      return downloads;
    },
  };
}

/** Remembers answers for a moment. The document of a popular package can be tens of megabytes. */
export function cached(registry: Registry, keepMs = 60_000, most = 200): Registry {
  const known = new Map<string, { until: number; answer: Promise<PackageInfo> }>();
  return {
    downloads: (name) => registry.downloads(name),
    find(spec) {
      const key = `${spec.name}@${spec.wanted}`;
      const found = known.get(key);
      if (found && found.until > Date.now()) return found.answer;
      const answer = registry.find(spec);
      known.delete(key);
      known.set(key, { until: Date.now() + keepMs, answer });
      // A failure may pass, so it is not remembered.
      answer.catch(() => known.delete(key));
      const oldest = known.keys().next().value;
      if (known.size > most && oldest !== undefined) known.delete(oldest);
      return answer;
    },
  };
}

async function load<T>(fetcher: typeof fetch, from: string, name: string): Promise<T> {
  let response: Response;
  try {
    response = await fetcher(`${from}/${name.replace('/', '%2F')}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new RegistryError('unavailable', 'The npm registry did not answer. Try again in a moment.');
  }
  if (response.status === 404)
    throw new RegistryError('not_found', `${name} is not on the public npm registry.`);
  if (!response.ok || Number(response.headers.get('content-length')) > LARGEST_ANSWER) {
    throw new RegistryError('unavailable', `The npm registry could not give details of ${name}.`);
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new RegistryError('unavailable', `The npm registry sent an unreadable answer for ${name}.`);
  }
}

function choose(
  wanted: string,
  versions: Record<string, Manifest>,
  tags: Record<string, string>,
): string | null {
  if (isExactVersion(wanted)) return Object.hasOwn(versions, wanted) ? wanted : null;
  if (Object.hasOwn(tags, wanted)) return tags[wanted] ?? null;
  // The same rule npm uses: "latest" wins when it fits the range.
  const latest = tags.latest;
  if (latest && semver.validRange(wanted) && semver.satisfies(latest, wanted)) return latest;
  return semver.maxSatisfying(Object.keys(versions), wanted);
}

/**
 * The closest version below that was already out for a week when this one appeared. Whoever takes over a package often
 * publishes several versions within hours, so the one right before may already be theirs.
 */
function olderThan(version: string, { versions = {}, time: times = {} }: Packument): string | null {
  const published = time(times[version]);
  if (published === null || !semver.valid(version)) return null;
  const settled = Object.keys(versions).filter((other) => {
    const at = time(times[other]);
    return at !== null && at <= published - WEEK && semver.valid(other) && semver.lt(other, version);
  });
  // "*" matches no test versions such as 2.0.0-beta.1.
  return semver.maxSatisfying(settled, '*');
}

function describe(manifest: Manifest, name: string): PackageInfo {
  const scripts = manifest.scripts ?? {};
  const installScripts = ['preinstall', 'install', 'postinstall']
    .map((key) => text(scripts[key]))
    .filter((script) => script !== null);
  // npm builds native code by itself when there is a build file and no install script.
  if (manifest.gypfile && !scripts.install && !scripts.preinstall) installScripts.push('node-gyp rebuild');
  const commands =
    typeof manifest.bin === 'string' ? [name.split('/').at(-1) ?? name] : Object.keys(manifest.bin ?? {});
  return {
    name,
    version: String(manifest.version),
    description: text(manifest.description),
    readme: null,
    publishedAt: null,
    firstPublishedAt: null,
    olderVersion: null,
    installScripts,
    commands,
    demo: false,
  };
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);

function time(value: string | undefined): number | null {
  const at = Date.parse(value ?? '');
  return Number.isNaN(at) ? null : at;
}
