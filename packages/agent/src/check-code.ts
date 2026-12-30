/**
 * Checks a script before it runs. The test machine contains it either way. This is about fairness: when our own
 * script reads a secret or calls a strange host, the package would get the blame.
 */
export function checkCode(code: string): string | null {
  if (/^\s*(import|export)\s/m.test(code) || /\brequire\s*\(/.test(code))
    return 'it used import, export or require.';
  for (const [, module] of code.matchAll(/\bimport\s*\(\s*([^)]*)\)/g)) {
    if (
      !/^['"]node:(http|events|stream|buffer|util|url|assert|timers|timers\/promises|string_decoder)['"]$/.test(
        (module ?? '').trim(),
      )
    ) {
      return 'it loaded a module that is not allowed.';
    }
  }
  // Many packages have a function called process, config or env. Those are fine to call.
  if (/(?<![.\w$])(process|child_process|globalThis|eval)\b(?!\s*:)|\bFunction\s*\(/.test(code))
    return 'it used process, eval or another program.';
  if (
    /\.\.\/|~\/|\/(home|etc|root|usr|var|proc)\/|['"`/]\.(ssh|aws|env|npmrc|netrc|config|kube)\b|id_rsa/.test(
      code,
    )
  ) {
    return 'it used a path outside the current folder, or a file such as .env.';
  }
  for (const [, host] of code.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/([^\s/'"`:?#$)]*)/gi)) {
    if (!/^((.+\.)?example\.(com|org|net)|localhost|127\.0\.0\.1)$/i.test(host ?? '')) {
      return 'it used a web address other than example.com or 127.0.0.1.';
    }
  }
  return null;
}

/** Turns the body that the model wrote into the module that our runner loads. */
export function wrapCode(code: string): string {
  return `export default async function use(pkg) {\n${code}\n}\n`;
}

export function withoutFences(code: string): string {
  return /^\s*```(?:\w+)?\n([\s\S]*?)\n?```\s*$/.exec(code)?.[1] ?? code;
}
