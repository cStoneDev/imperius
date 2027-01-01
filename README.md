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
<!-- proof:end -->

## Install

In Claude Code:

```text
/plugin marketplace add cStoneDev/imperius
/plugin install imperius@imperius
```

Then tell Claude: **“Set up Imperius in this project.”**

<details>
<summary>I want it in my terminal</summary>

```bash
npm install --global imperius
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

## Trust

- **Your work is never touched.** Not your branch, not your index, not your files.
- **Secrets stay home.** If a changed file is named like one, nothing is sent.
- **No false greens.** What could not be checked is never reported as passed.

Each claim has [a test behind it](docs/reference.md#evidence).

## Before you start

Imperius is independent, not an Anthropic product. Cloud sessions count toward your Claude plan, whose limits [assume ordinary, individual use](https://code.claude.com/docs/en/legal-and-compliance#usage-policy). Your code travels through a temporary branch of your own GitHub repository. Creating the session automatically is experimental on Linux and macOS.

[Reference](docs/reference.md) · [Privacy](docs/reference.md#privacy) · [Limits](docs/reference.md#limits) · [For AI agents](llms.txt) · [MIT license](LICENSE)
