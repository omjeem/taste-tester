import semver from 'semver';

export type PackageSpec = {
  name: string;
  /** An exact version, a range or a tag such as "latest". */
  wanted: string;
};

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const NAME = /^(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/i;
const TAG = /^[a-z][a-z0-9._-]{0,63}$/i;
const RESERVED = new Set(['node_modules', 'favicon.ico']);

/** npm's naming rules for packages that already exist, which may contain capital letters. */
export function isValidPackageName(name: string): boolean {
  return name.length > 0 && name.length <= 214 && NAME.test(name) && !RESERVED.has(name.toLowerCase());
}

/**
 * Reads "name", "name@version" or "@scope/name@version".
 * Only packages from the public npm registry are accepted: no URLs, git addresses, aliases or paths.
 */
export function parsePackageSpec(input: string): ParseResult<PackageSpec> {
  const text = input.trim();
  if (!text) return { ok: false, error: 'Enter a package name.' };
  if (text.length > 300) return { ok: false, error: 'That package name is too long.' };

  const at = text.indexOf('@', 1);
  const name = at === -1 ? text : text.slice(0, at);
  const wanted = at === -1 ? 'latest' : text.slice(at + 1);

  if (!isValidPackageName(name)) {
    return {
      ok: false,
      error:
        'That is not a valid npm package name. Only packages from the public npm registry can be tested.',
    };
  }
  if (!isValidWantedVersion(wanted)) {
    return {
      ok: false,
      error: 'Use a version such as 1.2.3, a range such as ^1.2.0, or a tag such as latest.',
    };
  }
  return { ok: true, value: { name, wanted } };
}

export function isExactVersion(version: string): boolean {
  return semver.valid(version) === version;
}

function isValidWantedVersion(wanted: string): boolean {
  if (!wanted || wanted.length > 100) return false;
  return TAG.test(wanted) || semver.validRange(wanted) !== null;
}

/** Path used in report links. Scoped names keep their slash. */
export function packagePath(name: string, version: string): string {
  return `/packages/${name}/${encodeURIComponent(version)}`;
}
