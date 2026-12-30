import { DEMO_NAME } from './registry.ts';

export type Preset = { package: string; about: string; demo: boolean };

/** Examples for the landing page. */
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
