# TasteTester

Test an npm package on a throwaway computer before it touches yours.

```sh
taste add cool-dates      # instead of: npm install cool-dates
```

TasteTester installs and uses the package inside an isolated [Fly.io Sprite](https://fly.io/sprites) that holds only
fake secrets. It records what the package does and shows you a report. If nothing suspicious was seen, the command
installs that exact version on your computer. If something was, it shows you the evidence and asks first.

## The problem

Installing a package runs other people's code with your permissions. npm can ask whether you trust an install script,
but it does not show you what the script does. And it does not look at all at what happens later, when your program
loads the package and calls it. That is where a careful attacker would hide.

## How a test works

1. **Reset.** The test machine goes back to the same clean checkpoint, and the app proves that it did.
2. **Install.** npm installs the exact version with install scripts switched on. Only the npm registry can be reached.
3. **Use.** The network is cut off completely. A language model reads the README and writes short scripts that call the
   package's functions. Functions it did not reach are called with simple sample values.
4. **Score.** Fixed rules turn the recording into points. Every point links to the evidence behind it.
5. **Explain.** The language model describes the evidence in plain words. It never decides the result.

| Points     | Result                                                                 |
| ---------- | ---------------------------------------------------------------------- |
| 0 to 19    | Nothing suspicious seen                                                |
| 20 to 59   | Some unusual behaviour                                                 |
| 60 or more | Suspicious behaviour                                                   |
| none       | Not tested, or couldn't finish. Neither is ever shown as a good result |

Installing and using a package are scored separately, and the overall result is the worse of the two. The points and the
list of normal behaviour are in one file: [`packages/rules/src/settings.ts`](packages/rules/src/settings.ts).

## What it cannot tell you

- "Nothing suspicious seen" means exactly that. It is not a promise that a package has no problems.
- A package can notice that it is being watched, or wait for a certain day, and behave well until then.
- Only the functions that were called were tested. Each report lists the ones that were not.
- Tests run on Linux. A package may do something else on macOS or Windows.
- Packages that download extra files from places other than npm cannot fetch them here, so that part stays untested.

## Architecture

```mermaid
flowchart LR
  cli[taste command] --> main
  web[Web browser] --> main
  main["Main Sprite<br/>Fastify API, web app, queue,<br/>agent, rules, SQLite"] -->|connector| gemini[Gemini]
  main -->|Sprites API| test["Test Sprite<br/>reset for every test"]
```

The main Sprite never runs an unknown package or a script that the model wrote. Everything unknown happens on the test
Sprite. Scans wait in a queue in SQLite, so a restart loses nothing.

| Folder             | Job                                                                    |
| ------------------ | ---------------------------------------------------------------------- |
| `apps/server`      | Fastify API, limits, queue, live updates. Serves the web app           |
| `apps/web`         | React app                                                              |
| `apps/cli`         | The `taste` command                                                    |
| `packages/sandbox` | The only code that talks to the Sprites API                            |
| `packages/llm`     | The only code that talks to Gemini                                     |
| `packages/agent`   | Chooses how to use a package, and explains the evidence                |
| `packages/trace`   | Turns recordings into files, hosts, programs and variables             |
| `packages/rules`   | Turns those into points and a result. Plain functions, no side effects |
| `packages/db`      | SQLite schema and queries                                              |
| `packages/config`  | Reads and checks the settings                                          |
| `packages/shared`  | Types and wording that the server, web app and command share           |
| `sandbox-assets`   | Scripts that run on the test Sprite                                    |

### Why Sprites

- A Sprite is a full virtual machine, so a package cannot reach the app or other tests through a shared kernel.
- Restoring a checkpoint takes about two seconds. That makes a clean machine for every single test practical.
- The network policy is enforced outside the machine, where a package cannot switch it off.
- A Sprite sleeps when nothing happens, so waiting for the next test costs almost nothing.

### The Gemini connector

On the main Sprite, Gemini is called through a [Sprites connector](https://docs.fly.io/sprites/concepts/connectors). The
app sends no key at all: the gateway knows which Sprite is calling and adds the credential. Test Sprites have no access to
the connector. On a developer's computer the app calls Gemini directly with a key from `.env`. Nothing else in the code
knows which of the two is in use.

## How untrusted code is contained

- **A restricted user.** The package runs as a user without `sudo`, without access to other users' files, and without any
  way to gain more rights.
- **No way to the Sprite's own controls.** Programs on a Sprite can normally manage it, and through that become root. For
  the package, that address and socket are blocked. If the app cannot confirm this before a run, it does not run anything.
- **Recorded from outside.** `strace` runs as root and writes to a folder that the package cannot read or change. System
  features that would bypass the recording are switched off.
- **Nothing real to steal.** Keys, tokens and variables on the test machine are fakes. Each one contains a random marker,
  so a copy is found in a command, a hostname or a file, even when it was encoded.
- **Always cleaned.** The machine is reset before and after every test. One that cannot be proven clean is not used again.
- **A limited token.** The app swaps its Sprites token for a weaker copy that only works on the test Sprites, before it
  does anything else. A mistake in the code cannot reach the main Sprite.
- **Text is only text.** READMEs, file names and output can try to influence the model or the page. They are marked as
  data in prompts, shown as plain text in the browser, and stripped of control characters in the terminal. The model has
  no influence on the points.

## Open to everyone, within limits

There are no accounts. Anyone can read every result and test any package. Each new test costs a little and keeps a test
machine busy, so there are limits. Saved results never count.

| Who                 | Limit                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------- |
| One visitor         | 10 new tests in 24 hours. A cookie with a random number counts them                          |
| One network address | 30 new tests in 24 hours, so deleting the cookie does not help. 3 unfinished tests at a time |
| Everyone together   | 100 new tests in 24 hours, and 20 waiting in the queue                                       |

An address that sends more than 300 requests in a minute is told to slow down. One that goes on up to 900 is blocked for
an hour, and for a day if it happens again. See [`apps/server/src/guard.ts`](apps/server/src/guard.ts).

- The database holds a hash of the cookie, and a scrambled form of the network address that nobody can turn back.
  Results do not say who asked for them, and ordinary requests are not logged.
- The address comes from the `fly-client-ip` header, which Fly's proxy sets and a visitor cannot fake. Behind another
  proxy, change that in [`apps/server/src/app.ts`](apps/server/src/app.ts). When the address is unknown, nobody is blocked.
- A flood from thousands of addresses at once cannot be stopped inside the app. It can use up the day's new tests and keep
  the main Sprite busy. Fly's spend limit for Sprites puts a cap on what that can cost.

## Run it on your computer

You need Node.js 22.18 or later, a Fly.io organization with a Sprite whose name starts with `taste-test-`, and a Gemini
API key. The Sprite should be new: its first state is kept as the untouched copy.

```sh
npm install
cp .env.example .env                       # then fill in the empty values
npm run sandbox:prepare -- taste-test-1    # once, and after changes in sandbox-assets
npm run build
npm start                                  # http://localhost:3000
```

```sh
npm test             # all unit tests, using recordings from a real test Sprite
npm run typecheck
npm run lint
npm run test:e2e     # tests two packages on the real Sprite, which uses credit
```

While changing the web app, run `npm run dev` and open http://localhost:5173.

To use the command with your own server:

```sh
npm install -g http://localhost:3000/cli.tgz
TASTE_SERVER=http://localhost:3000 taste check left-pad
```

All data is in one SQLite file. `npm run backup` saves a checked copy of it to `data/backups`, also while the app is
running. `npm run backup -- my-server` fetches a copy from another machine through `ssh my-server`.

## The demo package

`fixtures/demo-package` is a small date library that we wrote to show a detection. It does nothing unusual outside the test
machine. Inside it, `format()` opens a fake SSH key without reading it, and then tries to reach a hostname that can never
exist. It is not published anywhere, and is always labelled as a demo.
