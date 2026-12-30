import { DEMO_NAME } from './registry.ts';

export type Preset = { package: string; about: string; demo: boolean };

/** Packages that anyone can look at without signing in. */
export const PRESETS: Preset[] = [
  {
    package: DEMO_NAME,
    about: 'A demo package we wrote. It misbehaves on purpose, so you can see a detection.',
    demo: true,
  },
  { package: 'chalk', about: 'Colours text in the terminal.', demo: false },
  { package: 'esbuild', about: 'A fast bundler. It runs an install script.', demo: false },
  { package: 'dotenv', about: 'Loads settings from a .env file.', demo: false },
];

/** One live run of a preset for all visitors together in this time. */
export const PRESET_RUN_EVERY_MS = 10 * 60 * 1000;
