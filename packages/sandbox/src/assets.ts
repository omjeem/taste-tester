import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const folder = new URL('../../../sandbox-assets/', import.meta.url);

const FILES = [
  'setup.sh',
  'taste-run',
  'bait.mjs',
  'find-bait.sh',
  'collect.mjs',
  'shorten.mjs',
  'self-check.sh',
  'env-hook.cjs',
  'runner/package-tools.mjs',
  'runner/run-import.mjs',
  'runner/run-usage.mjs',
];

export type Asset = { name: string; content: Buffer };

/** The scripts that go onto a test Sprite, and a version that changes whenever one of them does. */
export function loadAssets(): { files: Asset[]; version: string } {
  const files = FILES.map((path) => ({
    name: path.slice(path.lastIndexOf('/') + 1),
    content: readFileSync(new URL(path, folder)),
  }));
  const hash = createHash('sha256');
  for (const file of files) hash.update(file.name).update('\0').update(file.content).update('\0');
  return { files, version: hash.digest('hex').slice(0, 12) };
}
