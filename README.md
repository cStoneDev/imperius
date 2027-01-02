<p align="center">
  <img src="docs/assets/banner.svg" alt="Imperius. You command. The cloud obeys." width="100%">
</p>

<p align="center">
  <b>Your tests, builds and pull request checks, run by Claude Code in the cloud.<br>Your computer stays free.</b>
</p>

<p align="center">
  <a href="https://github.com/cStoneDev/imperius/actions/workflows/ci.yml"><img src="https://github.com/cStoneDev/imperius/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  &nbsp;Windows · Linux · macOS · zero dependencies · <a href="README.es.md">Español</a>
</p>

<!-- proof:start -->
<p align="center"><img src="docs/assets/numbers.svg" alt="97% less CPU time: 6 min 54 s → 10.4 s. 77% less peak memory: 2.2 GB → 500 MB. 61% less total time: 6 min 42 s → 2 min 35 s" width="100%"></p>

<p align="center"><sub>

Installing, type-checking, building and testing [Vue 3.5.13](bench/workload.sh) on Windows 11, Intel Core i3-7100, 12 GB. Median of 3 local and 3 cloud runs, 2027-01-01. [Raw data and how to repeat it](bench/README.md).

</sub></p>
<!-- proof:end -->

## Install

In Claude Code:

```text
/plugin marketplace add cStoneDev/imperius
/plugin install imperius@imperius
```

Then tell Claude: **“Set up Imperius in this project.”**

<details>
<summary>I use Codex or OpenCode</summary>

First install the command, as in “I want it in my terminal”. Then:

```bash
# Codex
codex plugin marketplace add cStoneDev/imperius
codex plugin add imperius@imperius

# OpenCode
npx skills add cStoneDev/imperius -g -a opencode
```

The tests run in Claude Code's cloud by default. **With a paid ChatGPT plan, they can run in OpenAI's cloud instead**: [connect a Codex Cloud task](docs/reference.md#codex-cloud). This support is experimental: it has not been tried inside those two agents or with a real Codex account yet.
</details>

<details>
<summary>I want it in my terminal</summary>

```bash
git clone https://github.com/cStoneDev/imperius
npm install --global ./imperius
imperius init      # proposes an imperius.json
imperius doctor    # checks that everything is in place
```

You need Node.js 22, git, the GitHub CLI and Claude Code with a claude.ai account.
</details>

## Command

```bash
imperius test       # your code as it is now, even uncommitted
imperius ci         # everything your project calls CI
imperius prs        # every open pull request, merged into its base
```

A real `imperius prs`, shortened. Each verdict also appears on its pull request.

```text
Pull request #2
FAIL test (15s)
    ✖ every proposal is a valid configuration
PASS package (0s)
FAILED in 0.3 min

Pull request #1
PASS test (16s)
PASS package (0s)
PASSED in 0.3 min
```

## Made for Claude

- **It cannot forget to check.** Turn on `"gate"`, and Claude is stopped before it says "done" on code that nobody has checked.
- **Long suites, several machines.** With `"shards": 3`, a real browser suite went from 12 minutes of work to a verdict in 4 and a half.
- **Nothing runs twice.** Did these exact files already pass? The answer is instant and spends nothing.
- **It reads only what failed.** A real run wrote 1,600 lines. Claude got 50: the failed tests and their causes.
- **Flaky tests have a name.** With `"retries"`, they pass, but never in silence.

```bash
imperius ci --changed      # only what your changes affect
imperius retry             # only what failed
imperius log e2e "login"   # search the last log, without running anything
```

## Trust

- **Your work is never touched.** Not your branch, not your index, not your files.
- **Secrets stay home.** If a changed file is named like one, nothing is sent.
- **No false greens.** What could not be checked is never reported as passed.

Each claim has [a test behind it](docs/reference.md#evidence).

## Before you start

Imperius is independent, not an Anthropic product. Cloud sessions count toward your Claude plan, whose limits [assume ordinary, individual use](https://code.claude.com/docs/en/legal-and-compliance#usage-policy). Your code travels through a temporary branch of your own GitHub repository. Creating the session automatically is experimental on Linux and macOS.

[Reference](docs/reference.md) · [Privacy](docs/reference.md#privacy) · [Limits](docs/reference.md#limits) · [Changelog](CHANGELOG.md) · [For AI agents](llms.txt) · [MIT license](LICENSE)
