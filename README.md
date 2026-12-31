# TasteTester

A food taster for npm packages: an agent tries them on a throwaway computer before they touch yours.

**Try it at [taste-main-caqfb.sprites.app](https://taste-main-caqfb.sprites.app)**. You need no account. Or use it
from your terminal:

```sh
npm install -g https://taste-main-caqfb.sprites.app/cli.tgz    # once
taste add dotenv                                               # instead of: npm install dotenv
```

Kings had someone try their food first, in case it was poisoned. Developers don't: we type `npm install`, and a
stranger's code can open our files and saved passwords.

With TasteTester, an agent tries the package first. It reads the README, writes scripts and uses the package like you
would. It does that on a [Sprite](https://fly.io/sprites), a throwaway computer at [Fly.io](https://fly.io) that holds
only fake secrets. What the package does there is recorded and shown in a few tags, such as "Opens AWS logins" or
"Contacts example.com on install". If there is nothing to know, the command installs that exact version on your computer.
If there is, it shows you the tags and asks first.

## The problem

Installing a package runs other people's code with your permissions. npm can ask whether you trust an install script,
but it does not show you what the script does. And it does not look at all at what happens later, when your program
loads the package and calls it. That is where a careful attacker would hide. To see that part, somebody has to use the
package. That is the job of the agent.

## How a test works

1. **Reset.** The test machine goes back to the same clean checkpoint, and the app proves that it did.
2. **Install.** npm installs the exact version with install scripts switched on. Only the npm registry can be reached.
3. **Use.** The network is cut off completely, and the agent uses the package. Functions that it did not reach are called
   with simple sample values.
4. **Label.** Fixed rules turn the recording into tags. Every tag links to what was recorded.
5. **Explain.** The agent describes it in plain words. It never decides the result, and it never says whether something is
   normal for a package: it would believe a thief with a familiar name.

## What the agent does

Every package is used in a different way, so there is no fixed script that could test them all. The agent works it out
for each one. Gemini is its language model. It goes round until it has seen enough, at most four times:

1. **Read.** It gets the README, the functions that were not tried yet, and what happened in the steps before.
2. **Choose.** It tries more functions, runs the command that the package adds, or stops. It always says why.
3. **Write.** It writes a short script with realistic values. The script runs on the test Sprite, never next to the agent.
4. **Look.** It sees what the script printed, which functions were called and what was recorded. Then it chooses again.

This is a real run with `esbuild`, which has 11 functions. The words are the agent's own:

> 1. "Test the core build and transform functions to verify basic bundling and minification capabilities."
> 2. "Test the synchronous API methods including buildSync, transformSync, and analyzeMetafileSync to verify their
>    functionality."
> 3. "Test the remaining functions analyzeMetafile, context, and formatMessagesSync to complete coverage."

Then it stopped by itself, with all 11 functions called. Every report shows the reasons and the scripts of the agent.

It gets no more freedom than that. It has no shell, no network and no keys. Each script is checked before it runs, so that
the package is not blamed for something that the agent did. And when Gemini does not answer, the test goes on without it:
the functions are then called with sample values.

## What Fly.io does here

Everything runs on Sprites: full Linux computers in the cloud that can go back to a saved state within seconds. That is
what makes a clean machine for every single test practical.

| What a test needs           | What Fly.io does                                                                                                     |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| A place for unknown code    | Each test has a full virtual machine to itself, so there is no shared kernel to reach the app or other tests through |
| A clean start               | Fly.io keeps a checkpoint of the untouched machine. Restoring it takes about two seconds                             |
| A network that stays locked | The network policy is enforced outside the machine, where a package cannot switch it off                             |
| A mind for the agent        | The agent calls Gemini through [a connector](#the-gemini-connector), so the key for it is never on the machine       |
| A home for the app          | The website, the agent, the queue and the database are on a Sprite of their own                                      |
| Low cost                    | A Sprite sleeps when nothing happens, so waiting for the next test costs almost nothing                              |

TasteTester is an independent project. It is not made or endorsed by Fly.io.

## What the result means

A tag is a fact, not an accusation. An AWS library has to open AWS logins, a date library does not, and only you know which
of the two you wanted. It works like the allergens on a menu.

| Result                          | When                                                                         |
| ------------------------------- | ---------------------------------------------------------------------------- |
| Nothing unusual seen            | No tags, or only "Runs a script on install", which many ordinary packages do |
| Good to know before you install | Tags for anything that most packages do not do                               |
| Acts like an attack             | Something with no good reason, see below                                     |
| Not tested, Couldn't finish     | Neither is ever shown as a good result                                       |

Only these count as an attack:

- It used one of the fake secrets that we planted, for example in a hostname or a file.
- It hid something from the recording, or went for the controls of the test machine.
- It opened something private and also went to a server that has nothing to do with it. AWS logins and `amazonaws.com`
  belong together, AWS logins and any other server do not.
- It opened something private while it was only being installed.

### What is new in a version

A trusted package that was taken over often shows itself by doing something that it never did before. So when a version has
tags, an older one is tested as well, in exactly the same way and behind all tests that visitors asked for. What only the
newer version did is marked as "New". An install script alone is nothing special, but a new one is a reason to ask.

The older version is the closest one that was already out for a week when the newer one appeared. Whoever takes over a
package often publishes several versions within hours.

Next to the tags you see how often the package is downloaded and since when it exists. A copy with a familiar name is
usually new and hardly used. What counts as private or normal, and the words for it, are in one file:
[`packages/rules/src/settings.ts`](packages/rules/src/settings.ts).

## What it cannot tell you

- "Nothing unusual seen" means exactly that. It is not a promise that a package has no problems.
- Whether a tag is a problem. An attack can also hide behind something that looks fitting, for example by sending what it
  took to a server of the same cloud.
- What is new because of a dependency. Both versions are tested today, so both get the same version of what they depend on.
- What only happens in a web browser. The package is used in Node.js.
- Whether the downloads are real. A robot can push that number up, so it only helps when it is low.
- A package can notice that it is being watched, or wait for a certain day, and behave well until then.
- Only the functions that were called were tested. Each report lists the ones that were not.
- Tests run on Linux. A package may do something else on macOS or Windows.
- Packages that download extra files from places other than npm cannot fetch them here, so that part stays untested.

## Architecture

```mermaid
%%{init: {"flowchart": {"nodeSpacing": 20, "rankSpacing": 24, "padding": 6}}}%%
flowchart LR
  you["<b>You</b><br/>website or<br/>taste command"]

  subgraph fly["Fly.io"]
    subgraph main["Main Sprite: runs the app"]
      direction TB
      api["<b>Website and API</b><br/>React, Fastify"]
      queue[("<b>Queue and results</b><br/>SQLite")]
      agent(["<b>3. Agent</b><br/>reads the README, then<br/>goes round: chooses,<br/>writes a script, looks"])
      rules["<b>4. Fixed rules</b><br/>decide the result"]
      api --> queue --> agent --> rules
    end
    subgraph test["Test Sprite: throwaway"]
      direction TB
      copy["<b>1. Clean copy</b><br/>put back before<br/>and after a test"]
      package["<b>2. The package</b><br/>installed and used,<br/>between fake secrets"]
      recorder["<b>Recorder</b><br/>strace notes files,<br/>servers, programs"]
      copy --> package --> recorder
    end
    connector{{"<b>Connector</b><br/>adds the key"}}
    lock{{"<b>Network lock</b><br/>npm for the install,<br/>then nothing"}}
  end

  gemini["<b>Gemini</b><br/>language model"]
  npm["<b>npm</b><br/>registry"]

  you <--> main
  main <-->|"scripts,<br/>what<br/>happened"| test
  main <--> connector <--> gemini
  test <--> lock <--> npm

  classDef star fill:#4b2447,stroke:#4b2447,color:#ffffff
  class agent star
```

The numbers are the first four steps from [above](#how-a-test-works). The main Sprite never runs an unknown package or
a script that the model wrote. Everything unknown happens on the test Sprite. Scans wait in a queue in SQLite, so a
restart loses nothing.

| Folder             | Job                                                                  |
| ------------------ | -------------------------------------------------------------------- |
| `apps/server`      | Fastify API, limits, queue, live updates. Serves the web app         |
| `apps/web`         | React app                                                            |
| `apps/cli`         | The `taste` command                                                  |
| `packages/sandbox` | The only code that talks to the Sprites API                          |
| `packages/llm`     | The only code that talks to Gemini                                   |
| `packages/agent`   | The agent: chooses what to try, writes the scripts, explains         |
| `packages/trace`   | Turns recordings into files, hosts, programs and variables           |
| `packages/rules`   | Turns those into tags and a result. Plain functions, no side effects |
| `packages/db`      | SQLite schema and queries                                            |
| `packages/config`  | Reads and checks the settings                                        |
| `packages/shared`  | Types and wording that the server, web app and command share         |
| `sandbox-assets`   | Scripts that run on the test Sprite                                  |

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
  no influence on the tags.

## Open to everyone, within limits

There are no accounts. Anyone can read every result and test any package. Each new test costs a little and keeps a test
machine busy, so there are limits. Saved results never count.

| Who                 | Limit                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------- |
| One visitor         | 10 new tests in 24 hours. A cookie with a random number counts them                               |
| One network address | 30 new tests in 24 hours, so deleting the cookie does not help. 3 unfinished tests at a time      |
| Everyone together   | 100 new tests in 24 hours, and 20 waiting in the queue. Older versions for comparing do not count |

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

### With a server that is already running

Two servers must never use the same test Sprite at the same time: each test starts by resetting it. So a second computer
borrows one. In its `.env`:

```sh
TEST_SPRITES=taste-test-2
BORROW_FROM=my-server      # as in: ssh my-server
```

`npm start` then waits until no test runs on that Sprite, and `my-server` goes on with the others. Ctrl+C gives it back. If
the computer goes down before that, run `npm run sandbox:return -- taste-test-2` on `my-server`.

All data is in one SQLite file. `npm run backup` saves a checked copy of it to `data/backups`, also while the app is
running. `npm run backup -- my-server` fetches a copy from another machine through `ssh my-server`.

## The demo package

`fixtures/demo-package` is a small date library that we wrote to show a detection. It does nothing unusual outside the test
machine. Inside it, `format()` opens a fake SSH key without reading it, and then tries to reach a hostname that can never
exist. It is not published anywhere, and is always labelled as a demo.
