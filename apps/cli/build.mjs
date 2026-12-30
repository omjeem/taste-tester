// Bundles the command into one file, and packs it so it can be installed with
// npm install -g https://<our address>/cli.tgz
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const { version, description } = JSON.parse(readFileSync('package.json', 'utf8'));
mkdirSync('dist', { recursive: true });
await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/taste.js',
  bundle: true,
  minify: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  banner: { js: '#!/usr/bin/env node' },
  define: { TASTE_VERSION: JSON.stringify(version) },
});

mkdirSync('dist/package', { recursive: true });
writeFileSync('dist/package/taste.js', readFileSync('dist/taste.js'), { mode: 0o755 });
writeFileSync(
  'dist/package/package.json',
  JSON.stringify(
    {
      name: 'tastetester',
      version,
      description,
      type: 'module',
      bin: { taste: 'taste.js' },
      engines: { node: '>=20' },
    },
    null,
    2,
  ),
);
const packed = JSON.parse(
  execFileSync('npm', ['pack', '--json', '--pack-destination', 'dist', './dist/package']).toString(),
);
const { filename } = Array.isArray(packed) ? packed[0] : Object.values(packed)[0];
renameSync(`dist/${filename}`, 'dist/cli.tgz');
