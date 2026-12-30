// Usage: node run-import.mjs <package>
import { listFunctions, loadPackage, report, settle } from './package-tools.mjs';

try {
  const { value, form } = await loadPackage(process.argv[2]);
  report({ form, type: value === null ? 'null' : typeof value, functions: listFunctions(value) });
  await settle();
  process.exit(0);
} catch (error) {
  report({ error: String(error?.code ?? error?.name ?? 'Error') });
  console.error(String(error?.stack ?? error).slice(0, 2000));
  process.exit(1);
}
