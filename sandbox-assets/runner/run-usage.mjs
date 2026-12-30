// Usage: node run-usage.mjs <package> <script>
// The script exports one function, which receives the package.
import { pathToFileURL } from 'node:url';
import { listFunctions, loadPackage, report, settle, watchCalls } from './package-tools.mjs';

const [name, script] = process.argv.slice(2);
const called = new Set();
process.on('exit', () => report({ called: [...called] }));

const { value } = await loadPackage(name);
const { default: use } = await import(pathToFileURL(script).href);
await use(watchCalls(value, listFunctions(value), called));
await settle();
process.exit(0);
