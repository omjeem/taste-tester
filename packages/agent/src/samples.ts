/** Also known to the rules, so that running exactly this text is not held against a package. */
const TEXT = 'taste-sample';

/**
 * A script that calls functions with simple values. It needs no language model, so hidden behaviour can be
 * found even when none is available. Errors are expected: most values will not make sense to a function.
 */
export function sampleScript(functions: string[]): string {
  return `// Calls each function with simple values. Errors are expected and ignored.
const names = ${JSON.stringify(functions)};
const text = ${JSON.stringify(TEXT)};
const samples = [[], [text], [1], [new Date(0)], [{}], [[text]], [text, () => {}], [text, text]];
const itself = '(the package itself)';

export default async function use(pkg) {
  const realExit = process.exit;
  process.exit = () => {
    throw new Error('exit was called');
  };
  const stopAt = Date.now() + 12000;
  for (const name of names) {
    for (const values of samples) {
      if (Date.now() > stopAt) break;
      try {
        await atMost(100, call(name === itself ? pkg : pkg[name], name === itself ? undefined : pkg, values));
      } catch {}
    }
  }
  process.exit = realExit;
}

function call(fn, self, values) {
  try {
    return fn.apply(self, values);
  } catch (error) {
    if (/class constructor|without 'new'/i.test(String(error?.message))) return new fn(...values);
    throw error;
  }
}

function atMost(ms, work) {
  return Promise.race([work, new Promise((resolve) => setTimeout(resolve, ms))]);
}

process.on('uncaughtException', () => {});
process.on('unhandledRejection', () => {});
`;
}
