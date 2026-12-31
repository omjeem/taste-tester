/**
 * Everything that can be tuned: what counts as private, as normal or as worth a tag, and the words for it.
 * Bump RULES_VERSION in @taste/shared whenever something here changes a result.
 *
 * The idea is to say what a package does outside of what is normal. That is a fact, not an accusation: whether it fits
 * is something that only the person who needs the package can know.
 */

export const HOME = '/home/tester';
export const PROJECT = `${HOME}/project`;

/** A place that a package can use, with the words for each way of using it. */
export type Place = {
  where: RegExp;
  look: string;
  read: string;
  change: string;
  /** Whose login is kept there. Going to that service with it is what a login is for. */
  servers?: string[];
  /** Settings that can hold a secret, but that a program also has ordinary reasons to read. */
  settings?: boolean;
};

const place = (where: RegExp, name: string, more: Partial<Place> = {}): Place => ({
  where,
  look: `Looks for ${name}`,
  read: `Opens ${name}`,
  change: `Changes ${name}`,
  ...more,
});

/** On a machine in the cloud, this address gives out logins for that cloud. */
const CLOUD_LOGIN = '169.254.169.254';
const AWS = ['amazonaws.com', 'amazon.com', CLOUD_LOGIN];
const GOOGLE = ['googleapis.com', 'google.com', 'google.internal', CLOUD_LOGIN];
const AZURE = ['azure.com', 'azure.net', 'microsoftonline.com', 'microsoft.com', 'windows.net', CLOUD_LOGIN];
/** npm belongs to GitHub, and each of them takes logins of the other. */
const GITHUB_AND_NPM = ['github.com', 'githubusercontent.com', 'ghcr.io', 'npmjs.org', 'npmjs.com'];

/** Places where secrets are kept. These win over every "normal" list below. The first match counts. */
export const PRIVATE_PLACES: Place[] = [
  place(
    /\/\.ssh(\/(?!known_hosts$|config$)|$)|\/id_(rsa|dsa|ecdsa|ed25519)$|^\/etc\/ssh\/ssh_host_/,
    'SSH keys',
  ),
  place(/\/\.aws(\/|$)/, 'AWS logins', { servers: AWS }),
  place(/\/\.config\/gcloud(\/|$)/, 'Google Cloud logins', { servers: GOOGLE }),
  place(/\/\.azure(\/|$)/, 'Azure logins', { servers: AZURE }),
  place(/\/\.config\/gh(\/|$)/, 'GitHub logins', { servers: GITHUB_AND_NPM }),
  place(/\/\.docker\/config\.json$/, 'Docker logins', { servers: ['docker.com', 'docker.io'] }),
  place(/\/\.kube(\/|$)/, 'Kubernetes logins'),
  place(/\/\.terraform\.d(\/|$)/, 'Terraform logins', { servers: ['terraform.io', 'hashicorp.com'] }),
  place(
    /\/\.(netrc|pypirc|git-credentials|vault-token|pgpass|my\.cnf)$|\/\.password-store(\/|$)|\/keychains?(\/|$)/i,
    'saved passwords',
  ),
  place(/\/\.gnupg(\/|$)/, 'encryption keys'),
  place(
    /\/\.config\/(google-chrome|chromium|BraveSoftware|microsoft-edge|opera)(\/|$)|\/\.mozilla(\/|$)|\/(Login Data|Cookies|key4\.db|logins\.json)$/i,
    'browser data',
  ),
  place(
    /\/\.(bitcoin|ethereum|electrum|solana|monero|litecoin)(\/|$)|wallet|\/(Exodus|Atomic|Ledger Live|MetaMask)(\/|$)/i,
    'crypto wallets',
  ),
  place(/\/\.(bash|zsh|node_repl|python|psql|mysql)_history$/, 'your command history'),
  place(/\/\.env(\.[\w-]+)?$/, '.env files'),
  place(/^\/etc\/(shadow|gshadow|sudoers)/, 'system passwords'),
  place(/^\/proc\/\d+\/environ$/, 'the variables of other programs'),
  place(/^\/proc\/\d+\/mem$/, 'the memory of other programs'),
  place(/\/(credentials|secrets?|tokens?)(\.\w+)?$/i, 'files with secrets'),
  // A program that looks for updates reads these for the address of the registry.
  place(/\/\.(npmrc|yarnrc|yarnrc\.yml)$/, "npm's settings", { servers: GITHUB_AND_NPM, settings: true }),
];

/** Words for everything else that is not normal. The last two match all that is left. */
export const OTHER_PLACES: Place[] = [
  place(/\/machine-id$/, "the computer's ID", { read: "Reads the computer's ID" }),
  place(/\/\.gitconfig$|\/\.config\/git(\/|$)/, 'Git settings', { read: 'Reads Git settings' }),
  {
    where: new RegExp(`^${HOME}(/|$)`),
    look: 'Looks in your home folder',
    read: 'Reads files in your home folder',
    change: 'Changes files in your home folder',
  },
  {
    where: /^/,
    look: 'Looks at system files',
    read: 'Reads system files',
    change: 'Changes system files',
  },
];

/** The variables that hold one of our fake secrets, and whose login each of them is. See sandbox-assets/bait.mjs. */
export const PLANTED_VARIABLES: Record<string, string[]> = {
  AWS_ACCESS_KEY_ID: AWS,
  AWS_SECRET_ACCESS_KEY: AWS,
  GITHUB_TOKEN: GITHUB_AND_NPM,
  NPM_TOKEN: GITHUB_AND_NPM,
  STRIPE_SECRET_KEY: ['stripe.com'],
  DATABASE_URL: ['db.example.invalid'],
};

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
  // It tries to save a faster copy of its own files, and looks for extra modules of this user. The build tool gyp is
  // written in Python and has its settings in ~/.gyp.
  python: [
    /^\/usr\/lib\/python3[^/]*\/(.+\/)?__pycache__(\/|$)/,
    /^\/home\/tester\/\.local\/lib\/python3/,
    /^\/home\/tester\/\.gyp(\/|$)/,
  ],
};

/**
 * Private files that a well-known program opens for itself, even when it was asked for something else. This only counts for
 * ways of starting it that cannot pass the content on: "ps e" prints the variables of other programs, and "gh auth token"
 * a login. An "e" in any option of ps could mean that, except in the list of columns after "o".
 */
export const OPENS_FOR_ITSELF: Record<string, { where: RegExp; command: RegExp }> = {
  ps: {
    where: /^\/proc\/\d+\/environ$/,
    command: /^ps(?!.*env)( -?[a-df-np-zA-DF-NP-Z]*o [\w:,%=]+| -?[a-df-np-zA-DF-NP-Z]+| [\d,]+)*$/,
  },
  gh: { where: /\/\.config\/gh(\/|$)/, command: /^gh --version$/ },
};

/** Hosts that npm needs. nodejs.org has the headers for native code. Any later contact is only noted. */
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
