# Imperius reference

[Back to the README](../README.md) · [Español](reference.es.md)

## Requirements

- Windows, Linux or macOS, with Node.js 22 or later and git.
- [Claude Code](https://code.claude.com/docs/en/overview), signed in with a claude.ai account on a plan that includes [cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web).
- The [GitHub CLI](https://cli.github.com), signed in with `gh auth login`.
- A repository on github.com with a remote named `origin`, where you can push and delete branches named `imperius/*`.
- Cloud sessions with access to that repository. To grant it, install the Claude GitHub App or run `/web-setup` in Claude Code. See [GitHub authentication options](https://code.claude.com/docs/en/claude-code-on-the-web#github-authentication-options). If you have several GitHub accounts, the one that counts is the one connected to Claude, which may not be the one `gh` uses.

## Install

### As a Claude Code plugin

In a Claude Code session:

```text
/plugin marketplace add cStoneDev/imperius
/plugin install imperius@imperius
```

Or from your shell:

```bash
claude plugin marketplace add cStoneDev/imperius
claude plugin install imperius@imperius
```

The plugin includes the command, so it works on its own. Ask Claude to check your changes, or type `/imperius:imperius ci`.

When a session starts in a project with an `imperius.json`, the plugin tells Claude which tasks it has, in one line. In any other project it says nothing.

### In your terminal

To use `imperius` in your own terminal:

```bash
git clone https://github.com/cStoneDev/imperius
npm install --global ./imperius
```

Run `git pull` in that folder to update it. The examples below use this form. With the plugin alone, type `/imperius:imperius` followed by the same arguments.

## First steps

1. In your repository, create `imperius.json` and review the commands it proposes:

   ```bash
   imperius init
   ```

2. Check that everything is in place. This sends nothing:

   ```bash
   imperius doctor
   ```

3. Run a task:

   ```bash
   imperius test
   ```

The first run creates a cloud session. Claude Code may ask whether you trust a folder named `worktrees/<owner>-<repository>-<id>`: it is a clean checkout of your default branch that Imperius keeps in its own data folder. Imperius never answers for you. On Windows the question appears in a minimized window. On Linux and macOS, run `claude` once in the folder shown, accept, and repeat the command.

`doctor` cannot see whether cloud sessions have access to your repository. The first run will tell you.

## Commands

| Command | What it does |
|---|---|
| `imperius init` | Creates `imperius.json` for this project. It never overwrites one. |
| `imperius doctor` | Checks Node.js, git, Claude Code, the GitHub CLI, the repository and `imperius.json`. |
| `imperius <task...>` | Runs one or more tasks, for example `imperius test build`. |
| `imperius ci` | Runs the tasks listed in `ci`. `imperius ci e2e` adds another. |
| `imperius retry` | Runs again the tasks that did not pass last time, with the same filter. |
| `imperius log [task] [TEXT]` | Reads the last result again without running anything. With a text, shows the lines of that log that contain it. `--all` lists the last runs. |
| `imperius prs [numbers]` | Checks [pull requests](#pull-requests). |
| `imperius connect <link>` | Uses a [cloud session you created](#connect-the-manual-way). |
| `imperius status` | Shows what this computer is running for this repository, and how each task went. |
| `imperius stop` | Stops the runs of this conversation or terminal, also in the cloud. |
| `imperius close` | Lists the cloud sessions to archive. |

| Option | What it does |
|---|---|
| `--filter TEXT` | Reaches your tasks as the variable `IMPERIUS_FILTER`. Your commands decide how to use it. |
| `--changed` | Runs only the tasks whose [`paths`](#task-options) differ from the default branch. |
| `--force` | Runs also what [already passed](#what-already-passed) on these same files. |
| `--fail-fast` | Stops at the first task that fails, so you know sooner. The output names the tasks that did not run. |
| `--parallel` | Does not wait for another run: it uses one more cloud session, up to three. Each one spends plan usage. It has no effect with `connect codex:` or `connect ssh:`. |
| `--with NAME=DIR` | Uses the files of a folder for [another repository](#several-repositories). It can be repeated. |
| `--allow-public` | Allows a run on a public repository. Read [Privacy](#privacy) first. |
| `--dependabot` | With `prs`, includes Dependabot pull requests. |
| `--all` | With `close`, lists the sessions of every repository. With `log`, lists the last runs. |
| `--done` | With `close`, forgets the listed sessions. |
| `--help`, `--version` | Show the help or the version. |

| Exit code | Meaning |
|---|---|
| `0` | Passed |
| `1` | Something failed |
| `2` | It could not be checked |

Each task is reported as soon as it ends. The final output has one line per task, what failed and the folder with the full logs and artifacts. What failed means the lines of the log that name a failed test or an error, with repeated ones counted. If Imperius recognizes none, it shows the end of the log.

## `imperius.json`

It lives in the root of the repository and is committed to git.

```json
{
  "install": "npm ci",
  "services": ["postgres"],
  "env": { "NODE_ENV": "test" },
  "tasks": {
    "test": "npm test",
    "build": "npm run build",
    "e2e": {
      "run": "npx playwright test --shard=$IMPERIUS_SHARD/$IMPERIUS_SHARDS",
      "timeout": 30,
      "shards": 3,
      "retries": 1,
      "paths": ["web/**", "package-lock.json"]
    }
  },
  "ci": ["test", "build"],
  "artifacts": ["test-results/**/*.png"],
  "timeout": 60,
  "statusContext": "imperius"
}
```

| Key | Default | Meaning |
|---|---|---|
| `tasks` | Required | Names and commands. A task is a command, or an object with `run` and other [options](#task-options). Names use lowercase letters, digits and dashes. |
| `ci` | Every task | Tasks that `imperius ci` and `imperius prs` run. |
| `install` | None | Command that runs before the tasks. If it fails, no task runs. It is skipped while your lockfiles and manifests do not change, so put database migrations in a task. |
| `services` | None | `postgres`, `redis` or both. Your commands receive `DATABASE_URL` and `REDIS_URL`. |
| `env` | None | Variables for your commands. For test values only: this file is in git. |
| `artifacts` | None | Patterns of files to bring back. Only files written by the tasks of that run are collected. |
| `timeout` | `60` | Limit for the whole run, in minutes. |
| `statusContext` | `"imperius"` | Name of the commit status on pull requests. `prs` reads it from the default branch. |
| `gate` | `false` | With `true`, [Claude does not finish](#the-gate) with changes that were not checked. |
| `repos` | None | [Other repositories](#several-repositories) that some tasks need. |

- Time limits go from 1 to 110 minutes. A task that reaches its own limit fails. A run that reaches the total limit ends with `2`.
- Commands run with `bash` in the root of the repository, on Linux, whatever your system is. `CI=true` is set.
- Tasks run in order, and a failure does not stop the next ones.
- An unknown key or a wrong value is an error before anything is sent.
- These names are reserved: `ci`, `prs`, `init`, `doctor`, `connect`, `close`, `status`, `stop`, `retry`, `log`, `help`, `version`, `install` and `merge`.
- The installation is reused in the same cloud machine while the install command, `env`, the Node.js version, the lockfiles and the manifests such as `package.json` do not change. Without a lockfile it always runs.
- Artifacts over 50 MB each, or 200 MB in total, are left out with a warning.

Other services can be started inside a task, for example with Docker. The [Claude Code documentation](https://code.claude.com/docs/en/cloud-environments#installed-tools) lists what the cloud machine includes.

### Task options

| Key | Default | Meaning |
|---|---|---|
| `run` | Required | The command. |
| `timeout` | `20` | Limit in minutes. |
| `shards` | `1` | Splits the task between up to three cloud machines. Your command receives `IMPERIUS_SHARD` (1, 2, 3) and `IMPERIUS_SHARDS` (the total), which are both 1 when it is not split. |
| `retries` | `0` | Further attempts if it fails, up to 3. If one passes, the task passes and is reported as `FLAKY`, with what failed the first time. A task that runs out of time is not tried again. |
| `paths` | None | Patterns of the files this task checks, for `--changed`. Without it, the task always runs. A change in `imperius.json` runs every task. |
| `reuse` | `true` | With `false`, the task runs even if it already passed on the same files. Use it if it depends on something outside the repository. |
| `repos` | None | [Other repositories](#several-repositories) it needs. |

The first machine runs every task, with the first part of the split ones. The others only install and run their part, so a split task cannot use what another task built. Each machine is one cloud session and spends plan usage. With `connect` there is only one machine, and nothing is split.

### What already passed

If a task passed in the last 24 hours on exactly the same files, with the same filter, Imperius says so and does not run it again. Committing does not matter, because it does not change the files. Flaky passes and pull requests are never reused. The record is on your computer, and only holds what was run from it.

### The gate

With `"gate": true`, when Claude is about to finish and the files have changed since the session started, the plugin compares them with the record. If the tasks of `ci` have not run on them as they are now, Claude is asked to run them or to tell you that the changes are not checked.

It runs nothing by itself, speaks once for each state of the files and does not count what was already changed when the session started. It only works in Claude Code.

## Several repositories

A task can need another repository, such as the API that a web application calls:

```json
{
  "repos": {
    "api": { "repo": "my-org/my-api", "install": "npm ci" }
  },
  "tasks": {
    "test": "npm test",
    "e2e": { "run": "npx playwright test", "timeout": 40, "repos": ["api"] }
  }
}
```

- Only the tasks that name it in `repos` bring it. They receive its folder in `IMPERIUS_REPO_API`, and its `install` runs there.
- It is the default branch on GitHub. To use your copy, uncommitted changes included: `imperius e2e --with api=../my-api`.
- `prs` always uses the default branch of the other repositories.
- Its files travel inside the temporary branch of the repository you run from, so whoever can read that one could see them during the run. Claude needs no access to it. A private repository never travels through a public one.

## Browser tests

The cloud machine includes Chromium, and its path is in `IMPERIUS_CHROME`. To use it with Playwright without downloading another:

```js
use: { launchOptions: { executablePath: process.env.IMPERIUS_CHROME } }
```

Locally the variable does not exist and Playwright uses its own browser. Start your servers inside the task or with `webServer`, and list the screenshots and traces in `artifacts` to bring them back.

## Pull requests

```bash
imperius prs          # open ones without a verdict yet
imperius prs 12 15    # exactly these, even if they already have one
```

- Each pull request is merged into its base in the cloud, and the tasks in `ci` run on the result.
- `imperius.json` is read from the base branch, so a pull request cannot weaken its own checks.
- Your computer publishes the result with `gh`, as a commit status on the exact commit that was checked. If the pull request receives another commit before it is fetched in the cloud, the result is `2` and nothing is published.
- They run one at a time, and each status is published when its run ends. An interruption does not lose the earlier ones.
- Without numbers, drafts, Dependabot and forks are skipped. Pull requests from forks are never checked: their code would run with access to your repository.
- The status stays when the base branch moves on. To check again, give the number.

The status comes from a run you started, under your GitHub account. It does not replace CI that runs on its own.

## `connect`: the manual way

Claude Code only creates cloud sessions from a real terminal. Imperius opens a minimized window on Windows and a pseudoterminal, with `script`, on Linux and macOS. **Automatic creation is experimental on Linux and macOS.** It may also stop working on any system if Claude Code changes.

If no session is ready in two minutes, Imperius prints the exact command to create one by hand and exits with `2`. Run it, copy the link and connect it from your repository:

```bash
imperius connect https://claude.ai/code/session_...
```

A connected session works the same on the three systems. It is used when there is no automatic session already in use, until it stops accepting messages or you forget it.

## Codex Cloud

With a paid ChatGPT plan, the runs can use OpenAI's cloud instead of Claude's. You need the browser and the [Codex command line](https://learn.chatgpt.com/docs/developer-commands), not the desktop app nor Claude Code.

1. On the Codex web page, prepare an environment with your repository. It needs Node.js 22, access to github.com, and PostgreSQL or Redis if your tasks use them.
2. Create a task in that environment, with this message: `Run echo $CODEX_THREAD_ID and reply only with what it prints`.
3. In your terminal, from your repository:

```bash
codex login                # only once
imperius connect codex:ID  # what the task replied
imperius ci
```

- Create the task on the web. The ones created from the command line [cannot write](https://github.com/openai/codex/issues/68605), so they cannot even fetch your code.
- The code and the result travel in temporary branches, as with Claude, so that environment must be able to push to your repository. On a public one you need `--allow-public`.
- Each run is a message to that task and spends your plan's allowance. If the command line loses the connection, the run goes on: [`a run in a Codex task survives a lost connection`](../test/codex.test.mjs).
- The connection is used for every run of this repository until you connect another one or run `imperius close --done`.
- **Experimental.** It is tested with a simulated Codex, not yet with a real account.

## Any machine over SSH

Instead of a Claude session, a run can use a machine you reach over SSH. OpenAI offers that access to the machine of each [Codex Cloud task](https://learn.chatgpt.com/docs/environments/cloud-environments), in its paid plans. You do not need Claude Code for this, but with Codex you need its desktop app once.

1. In Codex, create a cloud task and ask it to leave git and Node.js 22 installed. Add PostgreSQL or Redis if your tasks use them.
2. In the desktop app, open that task and choose **Set up SSH**. Give the profile a name, such as `codex-demo`, and run the command it copies, to accept the machine's key.
3. From your repository:

```bash
imperius connect ssh:codex-demo
imperius ci
```

- Your code goes straight to that machine and the result comes straight back. No branch is pushed to GitHub, so a public repository does not need `--allow-public`. `prs` still publishes its statuses there.
- No agent takes part: Imperius starts the command itself.
- The connection is used for every run of this repository until you connect another one or run `imperius close --done`.
- `postgres` needs to connect as root, and PostgreSQL as Debian and Ubuntu install it.
- **Experimental.** It is tested against a real SSH server ([`a run on a machine sends nothing to GitHub and brings the result back`](../test/machine.test.mjs)), not yet against a Codex machine. How long that machine stays awake without an active Codex turn is not documented.

## How it works

1. Imperius builds a commit with the files on your disk, using a separate git index. Its parent is the last commit of your branch that is already on GitHub. Local commits you have not pushed travel as content, not as history.
2. It adds the runner and the plan, and pushes them to a temporary branch, `imperius/<run>`.
3. It asks the cloud session to start the runner. The session is told not to edit, commit or diagnose anything.
4. The runner installs, starts the services, runs the tasks and pushes the result to `imperius/<run>-r`. An empty branch, `imperius/<run>-s`, tells your computer that it has started and how each task went.
5. Your computer downloads the result and deletes the three branches. Branches left behind by an interruption are deleted by a later run, once they are a day old. If you interrupt a run, or use `imperius stop`, the runner sees that its branch is gone and stops within a minute.

The verdict comes from the exit codes of your commands, not from what the model says.

Each local Claude Code session uses its own cloud session per repository. A normal terminal uses one per repository. Runs that share a session take turns, unless you use `--parallel` or split a task.

Cloud sessions can only be archived on the web. `imperius close` lists the links. After archiving them, run `imperius close --done`.

Sessions, results and the clean checkout are kept in `%LOCALAPPDATA%\imperius` on Windows, `~/Library/Application Support/imperius` on macOS and `~/.local/state/imperius` on Linux. Old results are not deleted for you.

## Privacy

- **What leaves your computer.** The repository files, with your uncommitted changes, go to GitHub in a temporary branch and from there to your cloud session. Logs and artifacts come back the same way.
- **Public repositories.** Anyone can see those branches while they exist. Imperius refuses to run there unless you add `--allow-public`, and that cannot be set in `imperius.json`.
- **Private files are detected by name, not by content.** The run stops for new or changed files such as `.env*` (except `.env.example`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.tfvars`, SSH keys and credential files. A password inside any other file is not detected. Files that are already on GitHub and have not changed are not reported.
- **If a secret was sent, rotate it.** Deleting a branch does not remove its commits from GitHub immediately.
- **Your Claude account.** Imperius runs the official `claude` program with your own sign-in. It does not read or store your credentials.

### Other services that react to branches

The temporary commits carry `[skip ci]`, which GitHub Actions honors for the `push` and `pull_request` events. Workflows that start on other events, such as `create` or `delete`, can still run.

Hosting services may try to deploy the temporary branches. To exclude them:

**Vercel**, in `vercel.json`:

```json
{
  "git": {
    "deploymentEnabled": { "imperius/*": false }
  }
}
```

**Netlify**, only if you deploy all branches. Under branch deploys, choose individual branches, or add this to `netlify.toml`:

```toml
[build]
  ignore = 'case "$BRANCH" in imperius/*) exit 0 ;; *) exit 1 ;; esac'
```

An `ignore` command replaces Netlify's own detection of unchanged sites: with this one, every other branch is always built.

Both services read the file from the branch they are about to deploy, so commit it first.

## Limits

- **Not official.** Imperius is an independent project. It is not made, endorsed or supported by Anthropic.
- **It uses your plan.** Cloud sessions count toward the usage limits of your Claude plan. Waiting for the result does not: your computer only asks git.
- **Individual use.** Anthropic states that the advertised limits of its plans [assume ordinary, individual usage](https://code.claude.com/docs/en/legal-and-compliance#usage-policy). Use Imperius to check your own work, with your own account. Read the [legal terms](https://code.claude.com/docs/en/legal-and-compliance) and decide whether your use fits.
- **It depends on a feature that may change.** A Claude Code update can break it.
- **Network.** The [network access](https://code.claude.com/docs/en/cloud-environments#network-access) of your cloud environment applies. If a download is blocked, for example the Playwright browsers, allow its domain there.
- **Machine.** Anthropic documents [approximate limits](https://code.claude.com/docs/en/cloud-environments#resource-limits) of 4 vCPUs, 16 GB of memory and 30 GB of disk.
- **Ignored files survive between runs** in the same cloud machine, as `node_modules` does. A cache in an ignored folder can influence the next run.
- **Not supported:** submodules, Git LFS, pull requests from forks, git servers other than github.com.
- **No secrets.** There is no mechanism to send them to the tasks.

## Development

Imperius has no dependencies. To run its tests:

```bash
npm test
```

The runner tests need Linux, and the service tests also need root, PostgreSQL and Redis. They are skipped elsewhere.

### Releases

Every change is written under "Unreleased" in the [changelog](../CHANGELOG.md), as added, changed, fixed or removed. To prepare a version:

```bash
node scripts/release.mjs 0.2.0
```

It moves those notes to the new version and updates the numbers of the package and the plugin. Commit that to `main` and push the tag `v0.2.0`: a workflow runs the tests and publishes the GitHub release with the same notes.

## Evidence

Each claim names the automated test behind it.

| Benefit | How | Evidence |
|---|---|---|
| **It checks code you have not committed** | Edits and new files are included. Ignored files are not. | [snapshot includes edits and untracked files, skips ignored ones](../test/snapshot.test.mjs) |
| **It does not touch your work** | Your branch, your index and your files stay as they were. | [snapshot leaves HEAD, index and files untouched](../test/snapshot.test.mjs) |
| **Pull requests are checked already merged** | Each one is merged into its base first. A conflict counts as a failure. | [pr merges into base](../test/runner.test.mjs), [pr conflict is a failed step named merge](../test/runner.test.mjs) |
| **Unchecked never means passed** | A lost, incomplete or contradictory result has its own exit code, `2`, and publishes no status. | [exitCode](../test/results.test.mjs), [publish says nothing when it could not check](../test/pulls.test.mjs) |
| **Files that look private stop the run** | If a new or changed file is named like a secret, nothing is sent. | [refuses private files that are untracked](../test/snapshot.test.mjs), [refuses private files committed locally but never pushed](../test/snapshot.test.mjs) |
| **You read what failed, not the whole log** | The lines about what passed are left out. | [a log is reduced to what failed](../test/digest.test.mjs), [the usual tools are recognized](../test/digest.test.mjs) |
| **A long task is split between machines** | One verdict. If a part could not be checked, neither could the task. | [a task with shards runs on several machines and gives one verdict](../test/cli.test.mjs), [a part that is not checked leaves the whole task unchecked](../test/cli.test.mjs) |
| **Claude does not forget to check** | With `gate`, it is reminded before it finishes. | [with "gate", Claude does not finish with changes that were not checked](../test/gate.test.mjs) |
| **Nothing is checked twice** | The same files, the same task and the same filter. | [what already passed on the same files is not run again](../test/cli.test.mjs), [a task is run again on the same files if it failed, was flaky or must not be reused](../test/cli.test.mjs) |
| **Flaky tests are not hidden** | They pass, with a notice and both logs. | [a failed task gets another attempt, and both logs are kept](../test/runner.test.mjs) |
| **You know how it goes before it ends** | Each task is reported as it finishes. | [progress is shown as each task ends, status repeats it and stop ends the run](../test/cli.test.mjs) |
| **Cancelling stops the cloud too** | The task in progress is killed. | [a task is stopped soon after the run is cancelled](../test/runner.test.mjs) |
| **Each run starts with an empty database** | If you ask for PostgreSQL or Redis, they are ready before your tasks start. | [postgres gives an empty database per run](../test/runner.test.mjs), [redis is empty per run](../test/runner.test.mjs) |
