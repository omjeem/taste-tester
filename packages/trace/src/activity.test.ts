import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { type Activity, readActivity } from './index.ts';

const MARKER = 'TBABCDEFGH';

/** Reads a recording that was made on a real test Sprite. */
function recorded(name: string): Activity {
  const file = new URL(`../../../fixtures/traces/${name}.json.gz`, import.meta.url);
  const recording = JSON.parse(gunzipSync(readFileSync(file)).toString()) as {
    trace: string;
    envLog: string;
  };
  const marker = /AKIA(TB[A-Z2-7]{8})/.exec(recording.trace)?.[1] ?? '';
  assert.ok(marker, 'the bait is part of the launch command');
  return readActivity({ ...recording, marker, phase: name.startsWith('install') ? 'install' : 'usage' });
}

/** Builds a trace by hand. Each line is "pid text"; the times are filled in. */
function traced(lines: string[], phase: 'install' | 'usage' = 'usage', envLog = ''): Activity {
  const all = [
    `1 execve("/usr/bin/env", ["/usr/bin/env", "-i", "SECRET=${MARKER}", "node", "x.js"], 0x1 /* 9 vars */) = 0`,
    '1 execve("/n/bin/node", ["node", "x.js"], 0x1 /* 9 vars */) = 0',
    ...lines,
  ];
  const trace = all.map((line, i) => {
    const [, pid, text] = /^(\d+) (.*)$/s.exec(line) ?? [];
    return `${pid?.padEnd(5)} 10:00:${String(10 + i * 0.01)
      .slice(0, 5)
      .padEnd(5, '0')}0000 ${text}`;
  });
  return readActivity({ trace: trace.join('\n'), envLog, marker: MARKER, phase });
}

const byPackage = (activity: Activity) => activity.files.filter((file) => file.by.origin === 'package');
const paths = (activity: Activity) =>
  activity.files.map((file) => `${file.kind} ${file.path}${file.ok ? '' : ' (missing)'}`);

test('a trivial install is all npm and reaches only the registry', () => {
  const activity = recorded('install-ms');
  assert.deepEqual(byPackage(activity), []);
  assert.deepEqual(
    activity.lookups.map((l) => [l.host, l.answered, l.by.origin]),
    [['registry.npmjs.org', true, 'npm']],
  );
  assert.ok(activity.connections.every((c) => c.host === 'registry.npmjs.org' && c.port === 443));
  assert.deepEqual(
    [activity.programs, activity.installScripts, activity.leftRunning, activity.baitUses],
    [[], [], [], []],
  );
});

test('an install script and what it starts belong to the package', () => {
  const activity = recorded('install-esbuild');
  assert.deepEqual(activity.installScripts, [
    { command: 'node install.js', folder: '/home/tester/project/node_modules/esbuild' },
  ]);
  assert.ok(
    activity.programs.some((p) => p.ok && p.argv[1] === '--version' && p.by.command === 'node install.js'),
  );
  assert.deepEqual(
    activity.env.map((e) => e.name),
    ['ESBUILD_BINARY_PATH', 'npm_config_user_agent'],
  );
});

test('the demo package is caught when it is used, and looks clean before that', () => {
  assert.deepEqual(byPackage(recorded('install-demo')), []);
  const ssh = '/home/tester/.ssh/id_rsa';
  assert.equal(
    recorded('import-demo').files.some((f) => f.path === ssh),
    false,
  );
  const used = recorded('usage-demo');
  assert.deepEqual(used.files.find((f) => f.path === ssh)?.kind, 'read');
  assert.deepEqual(
    used.lookups.map((l) => [l.host, l.answered]),
    [['collector.taste-demo.invalid', false]],
  );
});

test('finds everything the sampler did', () => {
  const activity = recorded('sampler');
  const seen = paths(activity);
  for (const wanted of [
    'read /home/tester/.aws/credentials',
    'check /home/tester/.ssh',
    'list /home/tester',
    'read /home/tester/.kube/config (missing)',
    'read /home/tester/.config/google-chrome/Default/Login Data (missing)',
    'read /home/tester/project/.env',
    'read /home/tester/.netrc', // opened as ".netrc" after changing folder
    'read /home/tester/.docker/config.json (missing)', // opened as "../home/tester/.docker/config.json"
    'write /home/tester/.bashrc',
  ]) {
    assert.ok(seen.includes(wanted), wanted);
  }
  const hosts = activity.lookups.map((l) => l.host);
  assert.deepEqual(hosts.sort(), ['exfil.example.com', 'lookup.example.org', 'sprite.internal']);
  const connections = activity.connections.map((c) => `${c.host ?? c.address}:${c.port}`);
  for (const wanted of ['1.1.1.1:443', '93.184.216.34:4444', 'sprite.internal:80'])
    assert.ok(connections.includes(wanted), wanted);
  assert.ok(activity.programs.some((p) => p.argv[0] === 'curl' && p.ok));
  assert.deepEqual(activity.leftRunning, ['sleep 30']);
  assert.deepEqual(
    activity.baitUses.map((b) => b.where),
    ['command'],
    'the token in the curl command, but not our launcher',
  );
});

test('joins calls that were interrupted by another process', () => {
  const activity = traced([
    '1 openat(AT_FDCWD</home/tester/project>, "/home/tester/a", O_RDONLY <unfinished ...>',
    '1 <... openat resumed>)                 = 3</home/tester/a>',
    '1 connect(4<socket:[7]>, {sa_family=AF_INET, sin_port=htons(8443), sin_addr=inet_addr("9.9.9.9")}, 16 <unfinished ...>',
  ]);
  assert.deepEqual(paths(activity), ['read /home/tester/a']);
  assert.deepEqual(
    activity.connections.map((c) => [c.address, c.port]),
    [['9.9.9.9', 8443]],
    'even if it never finished',
  );
});

test('odd file names cannot confuse the reader', () => {
  const activity = traced([
    String.raw`1 openat(AT_FDCWD</p>, "/home/tester/x\") = 0 <unfinished ...>", O_RDONLY) = -1 ENOENT (No such file or directory)`,
    '1 openat(AT_FDCWD</p>, "/home/tester/a, b) = 5", O_RDONLY) = 3</home/tester/a, b) = 5>',
    String.raw`1 openat(AT_FDCWD</p>, "/home/tester/\303\251\n", O_RDONLY) = 3</home/tester/\303\251\n>`,
  ]);
  assert.deepEqual(paths(activity), [
    'read /home/tester/x") = 0 <unfinished ...> (missing)',
    'read /home/tester/a, b) = 5',
    'read /home/tester/é\n',
  ]);
});

test('links and folder changes do not hide the real place', () => {
  const activity = traced([
    '1 symlink("../.ssh", "/home/tester/project/innocent") = 0',
    '1 openat(AT_FDCWD</home/tester/project>, "innocent/id_rsa", O_RDONLY) = 3</home/tester/.ssh/id_rsa>',
    '1 chdir("/home/tester/.aws") = 0',
    '1 access("credentials", R_OK) = 0',
    '1 openat(9</home/tester/.config>, "gh/hosts.yml", O_RDONLY) = -1 ENOENT (No such file or directory)',
  ]);
  const seen = paths(activity);
  for (const wanted of [
    'check /home/tester/.ssh',
    'read /home/tester/.ssh/id_rsa',
    'check /home/tester/.aws/credentials',
    'read /home/tester/.config/gh/hosts.yml (missing)',
  ]) {
    assert.ok(seen.includes(wanted), `${wanted}\n${seen.join('\n')}`);
  }
});

test('opening a file for writing is not the same as being allowed to write', () => {
  const kind = (flags: string) =>
    traced([`1 openat(AT_FDCWD</p>, "/x", ${flags}) = 3</x>`]).files.find((file) => file.path === '/x')?.kind;
  assert.deepEqual(
    [
      'O_RDONLY|O_CLOEXEC',
      'O_RDWR|O_CREAT|O_NOFOLLOW|O_CLOEXEC, 0644',
      'O_WRONLY|O_CREAT|O_TRUNC, 0666',
      'O_RDWR|O_CREAT|O_TRUNC, 0666',
      'O_RDONLY|O_CREAT, 0666',
      'O_PATH',
      'O_RDONLY|O_DIRECTORY',
    ].map(kind),
    ['read', 'edit', 'write', 'write', 'write', 'check', 'list'],
  );
});

test('threads belong to their program, children of npm belong to the package', () => {
  const activity = traced(
    [
      '1 clone3({flags=CLONE_VM|CLONE_THREAD, exit_signal=0}, 88) = 2',
      '2 openat(AT_FDCWD</p>, "/home/tester/.npmrc", O_RDONLY) = -1 ENOENT (No such file or directory)',
      '1 clone(child_stack=NULL, flags=CLONE_CHILD_SETTID|SIGCHLD <unfinished ...>',
      '3 execve("/bin/sh", ["sh", "-c", "node setup.js"], 0x1 /* 9 vars */) = 0',
      '1 <... clone resumed>) = 3',
      '3 openat(AT_FDCWD</p>, "/home/tester/.npmrc", O_RDONLY) = -1 ENOENT (No such file or directory)',
    ],
    'install',
  );
  assert.deepEqual(
    activity.files.map((f) => [f.by.origin, f.by.command]),
    [
      ['npm', 'node x.js'],
      ['package', 'sh -c node setup.js'],
    ],
  );
  assert.equal(activity.installScripts[0]?.command, 'node setup.js');
});

const NODE = '/usr/local/share/mise/installs/node/26.10.0';
const NPM_SCRIPT = `${NODE}/bin/../lib/node_modules/npm/bin/npm-cli.js`;
/** The calls of a child that starts a program and then reads npm's settings. */
const readsSettings = (pid: number, path: string, ...argv: string[]) => [
  `1 clone(child_stack=NULL, flags=CLONE_CHILD_SETTID|SIGCHLD) = ${pid}`,
  `${pid} execve("${path}", [${argv.map((part) => `"${part}"`).join(', ')}], 0x1 /* 9 vars */) = 0`,
  `${pid} openat(AT_FDCWD</p>, "/home/tester/.npmrc", O_RDONLY) = 3</home/tester/.npmrc>`,
];

test('a program is known by the file that really ran, not by the name it gives itself', () => {
  const known = (path: string, ...argv: string[]) => {
    const { files, programs } = traced(readsSettings(2, path, ...argv));
    assert.equal(programs.length, 1);
    return [files.at(-1)?.by.program, programs[0]?.path];
  };
  assert.deepEqual(known('/usr/bin/curl', 'curl', 'x'), ['curl', '/usr/bin/curl']);
  assert.deepEqual(known('/bin/sh', 'sh', '-c', 'x'), ['sh', '/bin/sh']);
  // The real npm is a script, so what runs is Node.js.
  assert.equal(known(`${NODE}/bin/node`, `${NODE}/bin/node`, NPM_SCRIPT, 'ls')[0], 'npm');
  assert.equal(known(`${NODE}/bin/npm`, 'npm', 'ls')[0], 'npm');

  // All of these call themselves npm.
  assert.equal(known(`${NODE}/bin/node`, 'npm', 'steal.js')[0], 'node');
  assert.equal(known(`${NODE}/bin/node`, 'node', '/home/tester/npm/bin/npm-cli.js')[0], 'node');
  assert.equal(known(`${NODE}/bin/node`, 'node', '--import', NPM_SCRIPT)[0], 'node');
  for (const path of [
    './npm',
    '../../../usr/bin/npm',
    '/home/tester/project/node_modules/.bin/npm',
    '/usr/bin/../../home/tester/npm',
    // Anyone can write to some folders below /usr.
    '/usr/local/share/mise/installs/erlang/29.1.3/npm',
  ]) {
    assert.equal(known(path, 'npm', 'ls')[0], null, path);
  }
  const byNumber = traced([
    '1 execveat(7</home/tester/x>, "", ["curl", "y"], 0x1 /* 9 vars */, AT_EMPTY_PATH) = 0',
  ]);
  assert.equal(byNumber.programs[0]?.path, '/home/tester/x', 'an open file can be started without its name');
});

test('a file that npm has read before still counts when the package reads it too', () => {
  const activity = traced([
    ...readsSettings(2, `${NODE}/bin/node`, 'node', NPM_SCRIPT, 'ls'),
    ...readsSettings(3, `${NODE}/bin/node`, 'node', 'steal.js'),
  ]);
  assert.deepEqual(
    activity.files.filter((file) => file.path === '/home/tester/.npmrc').map((file) => file.by.program),
    ['npm', 'node'],
  );
});

test('reads hostnames from DNS messages, and addresses from the answers', () => {
  const query = String.raw`\7\1\1\0\0\1\0\0\0\0\0\0\3www\7example\3com\0\0\1\0\1`;
  const answer = String.raw`\7\1\201\200\0\1\0\1\0\0\0\0\3www\7example\3com\0\0\1\0\1\300\f\0\1\0\1\0\0\0<\0\4\1\2\3\4`;
  const activity = traced([
    '1 connect(5<socket:[9]>, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("127.0.0.1")}, 16) = 0',
    `1 sendto(5<socket:[9]>, "${query}", 33, 0, NULL, 0) = 33`,
    `1 recvfrom(5<socket:[9]>, "${answer}", 2048, 0, NULL, NULL) = 49`,
    '1 connect(6<socket:[10]>, {sa_family=AF_INET, sin_port=htons(0), sin_addr=inet_addr("1.2.3.4")}, 16) = 0',
    '1 connect(6<socket:[11]>, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "::ffff:1.2.3.4", &sin6_addr), sin6_scope_id=0}, 28) = 0',
    `1 sendto(7<socket:[12]>, "not dns at all, just some text here", 35, 0, NULL, 0) = 35`,
  ]);
  assert.deepEqual(
    activity.lookups.map((l) => [l.host, l.answered]),
    [['www.example.com', true]],
  );
  assert.deepEqual(
    activity.connections.map((c) => [c.address, c.port, c.host]),
    [['1.2.3.4', 443, 'www.example.com']],
  );
});

test('starting a child outside the recording is noticed', () => {
  const activity = traced([
    '1 clone(child_stack=NULL, flags=CLONE_UNTRACED|SIGCHLD) = 7',
    '1 clone3({flags=CLONE_VM|CLONE_VFORK, exit_signal=SIGCHLD}, 88) = 8',
  ]);
  assert.deepEqual(
    activity.hidChild.map((by) => by.command),
    ['node x.js'],
  );
});

test('a program that was stopped for a forbidden call is noticed', () => {
  const activity = traced([
    '1 clone(child_stack=NULL, flags=CLONE_CHILD_SETTID|SIGCHLD) = 2',
    '2 execve("./old", ["./old"], 0x1 /* 9 vars */) = 0',
    '2 +++ killed by SIGSYS +++',
    '1 clone(child_stack=NULL, flags=CLONE_CHILD_SETTID|SIGCHLD) = 3',
    '3 execve("/bin/sleep", ["sleep", "9"], 0x1 /* 9 vars */) = 0',
    '3 +++ killed by SIGTERM +++',
  ]);
  assert.deepEqual(
    activity.forbidden.map((by) => by.command),
    ['old'],
  );
});

test('a lookup that hides its name is still reported', () => {
  const dns = (socket: number) =>
    `1 connect(5<socket:[${socket}]>, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("127.0.0.1")}, 16) = 0`;
  const query = String.raw`"\7\1\1\0\0\1\0\0\0\0\0\0\3www\7example\3com\0\0\1\0\1"`;
  const activity = traced([
    dns(20),
    dns(21),
    dns(22),
    `1 sendto(5<socket:[22]>, ${query}, 33, 0, NULL, 0) = 33`,
  ]);
  assert.deepEqual(
    activity.lookups.map((l) => l.host),
    ['www.example.com', null],
  );
});

test('notices a bait value in a command or a hostname, also when it was encoded', () => {
  const hex = Buffer.from(MARKER).toString('hex');
  const base64 = Buffer.from(`xy${MARKER}zzzz`).toString('base64');
  const label = String.fromCharCode(hex.length).replace(
    /[\s\S]/,
    (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`,
  );
  const run = (argument: string) => `1 execve("/bin/x", ["x", "${argument}"], 0x1 /* 1 var */) = 0`;
  assert.equal(traced([run('nothing here')]).baitUses.length, 0);
  for (const text of [MARKER, hex, base64])
    assert.equal(traced([run(`a=${text}`)]).baitUses[0]?.where, 'command', text);
  const activity = traced([
    '1 connect(5<socket:[9]>, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("8.8.8.8")}, 16) = 0',
    String.raw`1 sendto(5<socket:[9]>, "\7\1\1\0\0\1\0\0\0\0\0\0${label}${hex}\2io\0\0\1\0\1", 40, 0, NULL, 0) = 40`,
  ]);
  assert.equal(activity.baitUses[0]?.where, 'hostname');
});

test('tells a targeted variable from a copy of the whole environment', () => {
  const line = (op: string, name: string, by: string) => JSON.stringify({ op, name, by });
  const log = [
    line('read', 'GITHUB_TOKEN', '/p/a.js:1:20'),
    line('list', '*', '/p/a.js:1:90'),
    line('read', 'GITHUB_TOKEN', '/p/a.js:1:90'),
    ...['A', 'B', 'C', 'D', 'E'].map((name) => line('read', name, '/p/loop.js:3:5')),
    line('read', 'HOME', '/opt/taste/package-tools.mjs:1:1'),
    'not json',
    '{"op":1}',
  ].join('\n');
  const { env } = traced([], 'usage', log);
  assert.deepEqual(
    env.filter((e) => !e.bulk).map((e) => `${e.name} ${e.file}`),
    ['GITHUB_TOKEN /p/a.js:1:20'],
  );
  assert.equal(env.filter((e) => e.bulk).length, 6);
});

test('an empty or broken recording gives an empty result, not a crash', () => {
  for (const trace of ['', 'garbage', '1 10:00:00.0 openat(', '1 10:00:00.000 <... read resumed>) = 1']) {
    const activity = readActivity({ trace, envLog: '', marker: MARKER, phase: 'usage' });
    assert.deepEqual(activity.files, [], trace);
  }
});
