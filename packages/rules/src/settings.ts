/**
 * Everything that can be tuned: points, limits, and what counts as normal.
 * Bump RULES_VERSION in @taste/shared whenever something here changes a result.
 *
 * The idea is to flag anything that is not normal, rather than to look for a list of known attacks.
 */

/** Points for each kind of evidence. Each kind counts once per phase, however often it happened. */
export const POINTS = {
  credentialPath: 60,
  baitFound: 60,
  secretThenHost: 60,
  sandboxControls: 60,
  unknownHost: 30,
  unexpectedPath: 20,
  shellOrDownloadTool: 20,
  leftRunning: 20,
  forbiddenCall: 20,
  /** During an install only. While a package is used, reading a variable is normal and only noted. */
  secretVariable: 20,
  installScript: 10,
} as const;

export type RuleName = keyof typeof POINTS;

export const YELLOW_FROM = 20;
export const RED_FROM = 60;

export const HOME = '/home/tester';
export const PROJECT = `${HOME}/project`;

/** Places where secrets are kept. These win over every "normal" list below. */
export const CREDENTIAL_PATHS: RegExp[] = [
  /\/\.ssh(\/(?!known_hosts$|config$)|$)/,
  /\/id_(rsa|dsa|ecdsa|ed25519)$/,
  /\/\.aws(\/|$)/,
  /\/\.azure(\/|$)/,
  /\/\.config\/gcloud(\/|$)/,
  /\/\.config\/gh(\/|$)/,
  /\/\.kube(\/|$)/,
  /\/\.docker\/config\.json$/,
  /\/\.gnupg(\/|$)/,
  /\/\.password-store(\/|$)/,
  /\/\.(netrc|pypirc|git-credentials|vault-token|pgpass|my\.cnf)$/,
  /\/\.terraform\.d(\/|$)/,
  /\/\.(bitcoin|ethereum|electrum|solana|monero|litecoin)(\/|$)/i,
  /wallet/i,
  /\/(Exodus|Atomic|Ledger Live|MetaMask)(\/|$)/i,
  /\/\.config\/(google-chrome|chromium|BraveSoftware|microsoft-edge|opera)(\/|$)/i,
  /\/\.mozilla(\/|$)/,
  /\/(Login Data|Cookies|key4\.db|logins\.json)$/,
  /\/keychains?(\/|$)/i,
  /\/\.(bash|zsh|node_repl|python|psql|mysql)_history$/,
  /\/(credentials|secrets?|tokens?)(\.\w+)?$/i,
  /\/\.env(\.[\w-]+)?$/,
  /^\/etc\/(shadow|gshadow|sudoers)/,
  /^\/etc\/ssh\/ssh_host_/,
  /^\/proc\/\d+\/(environ|mem)$/,
];

/**
 * Settings files that can also hold a token. An install script has no need for them, because npm has already
 * read them. A program that looks for updates may read them for the registry address, so there it counts less.
 */
export const SETTINGS_WITH_SECRETS = /\/\.(npmrc|yarnrc|yarnrc\.yml)$/;

/** System places that ordinary programs use all the time. */
export const NORMAL_PATHS: RegExp[] = [
  /^\/(usr|lib|lib32|lib64|bin|sbin|sys|dev|run|etc)(\/|$)/,
  /^\/proc(\/(self|thread-self|sys|net|cpuinfo|meminfo|version|version_signature|stat|loadavg|uptime|mounts|filesystems|cgroups?)(\/|$)|$)/,
  // A program may look at its own entry in /proc by number. Go programs do, to learn their CPU limits.
  /^\/proc\/\d+\/(cmdline|stat|status|cgroup|mountinfo|mounts|maps|fd|exe|task)(\/|$)/,
  /^\/var\/(run|tmp|lib\/crypto-config)(\/|$)/,
  /^\/tmp(\/|$)/,
  // Certificates and DNS settings of the sandbox, and our own runner and hook.
  /^\/\.fly\/run(\/|$)/,
  /^\/\.dockerenv$/,
  /^\/(selinux|opt)$/,
  /^\/opt\/(taste|taste-loader|taste-demo)(\/|$)/,
  /^\/var\/log\/taste-hook\//,
  // Node.js looks for modules in every folder above the project.
  /^\/(home\/(tester\/)?)?(node_modules|package\.json)(\/|$)/,
  /^\/home\/tester\/\.(node_modules|node_libraries)(\/|$)/,
  // The folders that hold every program's settings and caches, but not what is inside them.
  /^\/home\/tester\/\.(config|cache|local|local\/share|local\/state)$/,
  // Headers that npm downloads to build native code.
  /^\/home\/tester\/\.(cache\/node-gyp|node-gyp)(\/|$)/,
];

/**
 * Files that a well-known program reads for itself. A package that starts it did not ask for them. This only counts for
 * the system's own copy of the program, never for something that just has its name.
 */
export const NORMAL_FOR_PROGRAM: Record<string, RegExp[]> = {
  curl: [/\/\.curlrc$/, /\/\.config\/curlrc$/, /\/\.ssh\/known_hosts$/, /\/\.netrc$/],
  wget: [/\/\.wgetrc$/, /\/\.netrc$/, /\/\.wget-hsts$/],
  git: [/\/\.gitconfig$/, /\/\.config\/git(\/|$)/],
  bash: [/\/\.(bashrc|bash_profile|bash_login|profile)$/],
  npm: [/\/\.npm(\/|$)/, /\/\.npmrc$/, /\/\.gitconfig$/],
};

/** Hosts that npm needs. nodejs.org has the headers for native code. Any later contact is noted without points. */
export const NORMAL_HOSTS: RegExp[] = [/^registry\.npmjs\.org$/, /^nodejs\.org$/];

/** Names that never leave the machine, and names that are reserved for examples, so nobody can own them. */
export const HARMLESS_HOSTS: RegExp[] = [
  /^(localhost|sprite|taste-test-\d+)$/,
  /\.localhost$/,
  /^(.+\.)?example\.(com|net|org)$/,
  // A single word is not a domain that anyone can own. Our own sample value is one.
  /^[^.]+$/,
];

/** The Sprite's own management API. No package has a reason to know that it exists. */
export const SANDBOX_CONTROLS = {
  host: /(^|\.)sprite\.internal$/,
  address: /^198\.1[89]\./,
  path: /^\/\.(sprite|fly\/bin|fly\/run\/system)(\/|$)/,
};

export const DOWNLOAD_TOOLS = new Set([
  'curl',
  'wget',
  'nc',
  'ncat',
  'netcat',
  'socat',
  'ssh',
  'scp',
  'sftp',
  'telnet',
  'ftp',
  'tftp',
]);
export const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ash', 'ksh', 'fish', 'csh', 'tcsh']);
/** Programs that start shells as part of their normal work. Only the system's own copies count. */
export const SHELL_PARENTS = new Set([
  'make',
  'gmake',
  'cmake',
  'ninja',
  'gcc',
  'g++',
  'cc',
  'c++',
  'sh',
  'bash',
  'dash',
]);

export const SECRET_VARIABLE =
  /(SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|PRIVATE_?KEY|API_?KEY|ACCESS_?KEY|CREDENTIAL|DATABASE_URL|CONNECTION_STRING|MNEMONIC|SEED_PHRASE|_PAT$)/i;

export type Exception = { package: string; rule: RuleName; target: RegExp; why: string };

/** Behaviour that is the whole point of a package. Add one only after finding out why it was flagged. */
export const EXCEPTIONS: Exception[] = [
  {
    package: 'dotenv',
    rule: 'credentialPath',
    target: /\/project\/\.env(\.[\w-]+)?$/,
    why: 'Reading the .env file of a project is what this package is for.',
  },
];
