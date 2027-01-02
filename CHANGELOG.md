# Changelog

What is added, changed, fixed or removed in each version of Imperius. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the numbers follow [Semantic Versioning](https://semver.org). Before 1.0.0, a minor version can include changes that break your setup: they are marked **Breaking**.

## [Unreleased]

## [0.10.0] - 2027-01-02

### Added

- **Long tasks are split between machines.** With `"shards": 3`, a task runs on up to three cloud sessions at once and gives one verdict.
- **Claude does not finish with unchecked changes.** With `"gate": true`, the plugin reminds Claude before it finishes. It is off by default.
- **Nothing is checked twice.** A task that passed in the last 24 hours on exactly the same files is not run again. `--force` runs it, and `"reuse": false` turns this off for a task.
- **Flaky tests are named.** With `"retries"`, a failed task gets another attempt. If it passes, it is reported as `FLAKY`, with what failed.
- `imperius retry` runs again only what did not pass.
- `imperius log` reads the last results and searches their logs without running anything.
- `--changed` leaves out the tasks whose `"paths"` are as in the default branch.
- `Running` says how long the same tasks usually take.
- `imperius init` recognizes uv, Poetry, Maven, Gradle, Composer and Bundler, and proposes Playwright tests in two shards.

### Fixed

- A finished result is no longer lost if the connection drops while it is downloaded. It keeps trying for ten minutes.

### Changed

- **Breaking:** `retry` and `log` are now commands. A task with one of those names needs another one.

## [0.9.0] - 2027-01-01

### Added

- **Claude knows your tasks from the start.** When a session begins in a project with an `imperius.json`, the plugin tells Claude in one line which tasks it has. In any other project it says nothing.
- **Progress.** Each task is reported as soon as it ends, and `imperius status` shows what is running.
- `imperius stop` stops the runs of your conversation, also in the cloud.
- `--fail-fast` stops at the first task that fails.
- `--parallel` uses one more cloud session, up to three, instead of waiting for another run.

### Changed

- **A failure shows what failed.** The failed tests and the distinct errors of the whole log, instead of its last 40 lines.
- Interrupting a run now stops the cloud within a minute. Before, it went on until the end.
- **Breaking:** `status` and `stop` are now commands. A task with one of those names needs another one.

## [0.4.0] - 2027-01-01

### Added

- **Experimental:** `imperius connect codex:ID` runs in a Codex Cloud task of a paid ChatGPT plan, with the Codex command line and without the desktop app. It is tested with a simulated Codex, **not yet with a real account**: if you try it, [tell us how it went](https://github.com/cStoneDev/imperius/issues).

## [0.3.0] - 2027-01-01

### Added

- **Experimental:** `imperius connect ssh:NAME` runs on a machine reached over SSH, such as the one of a Codex Cloud task in the paid ChatGPT plans. It needs neither Claude Code nor temporary branches on GitHub. It is tested against a real SSH server, **not yet on a Codex machine**: if you try it, [tell us how it went](https://github.com/cStoneDev/imperius/issues).

## [0.2.0] - 2027-01-01

### Added

- `repos`: a task can use other repositories, such as the API of a web application. They are brought from GitHub, or from a folder with `--with`.
- `IMPERIUS_CHROME`: path of the Chromium that the cloud machine includes, for browser tests.
- Experimental: the skill also works from Codex and OpenCode. The tests still run in a Claude Code cloud session.

### Fixed

- A server that a task left running could make the next task fail.

## [0.1.0] - 2027-01-01

First version.

### Added

- `imperius <task...>` and `imperius ci`: run your tests, builds and any other command in a Claude Code cloud session, with your code as it is now, even uncommitted.
- `imperius prs`: checks open pull requests merged into their base, and publishes each verdict on GitHub as a commit status.
- `imperius init` and `imperius doctor`: propose the configuration and check that everything is in place.
- `imperius connect` and `imperius close`: use a cloud session you created, and list the ones to archive.
- `imperius.json`: tasks, installation, time limits, variables, and files to bring back.
- PostgreSQL and Redis ready for your tasks.
- Private files detected by name before anything is sent, and public repositories refused unless you allow them.
- Exit codes that tell "failed" (1) from "could not be checked" (2).
- Claude Code plugin with a skill, and a command for the terminal. Windows, Linux and macOS, with no dependencies.

### Known limits

- Creating the cloud session automatically is experimental on Linux and macOS. `imperius connect` is the alternative.
- No submodules, Git LFS or pull requests from forks.

[Unreleased]: https://github.com/cStoneDev/imperius/compare/v0.10.0...HEAD
[0.10.0]: https://github.com/cStoneDev/imperius/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/cStoneDev/imperius/compare/v0.4.0...v0.9.0
[0.4.0]: https://github.com/cStoneDev/imperius/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/cStoneDev/imperius/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/cStoneDev/imperius/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/cStoneDev/imperius/releases/tag/v0.1.0
