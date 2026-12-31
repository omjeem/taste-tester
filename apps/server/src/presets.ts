import { DEMO_NAME } from './registry.ts';

export type Preset = {
  package: string;
  /** Set when the example is about one version. Otherwise it is whichever was tested last. */
  version: string | null;
  about: string;
  demo: boolean;
};

/** Examples for the landing page. */
export const PRESETS: Preset[] = [
  {
    package: 'swagger-ui-dist',
    version: '5.18.0',
    about:
      'Shows API documentation in a web page. Version 5.18.0 was the first one to run a script on install, for usage statistics. The version before did not.',
    demo: false,
  },
  {
    package: DEMO_NAME,
    version: null,
    about: 'A demo package we wrote. It misbehaves on purpose, so you can see a detection.',
    demo: true,
  },
  { package: 'chalk', version: null, about: 'Colours text in the terminal.', demo: false },
  { package: 'esbuild', version: null, about: 'A fast bundler. It runs an install script.', demo: false },
  { package: 'dotenv', version: null, about: 'Loads settings from a .env file.', demo: false },
];
