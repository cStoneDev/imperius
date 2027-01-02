import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { makeRepo, tempDir, write } from './helpers.mjs'

const RUNNER = fileURLToPath(new URL('../src/runner.mjs', import.meta.url))
const linux = { skip: process.platform !== 'linux' && 'the runner only works on Linux' }
const installed = (name) => spawnSync('which', [name]).status === 0
// CI sets IMPERIUS_TEST_SERVICES so that a missing service fails instead of being skipped.
const service = (name) => ({
  skip: linux.skip || (!process.env.IMPERIUS_TEST_SERVICES && (process.getuid() !== 0 || !installed(name)) && `needs root and ${name}`),
})

let count = 0
const newRun = () => `test${String(++count).padStart(4, '0')}-${Date.now().toString(36)}`

const configure = ({ tasks, ...rest }) => ({
  install: null, services: [], env: {}, artifacts: [], timeout: 110, statusContext: 'imperius', ci: Object.keys(tasks),
  tasks: Object.fromEntries(Object.entries(tasks).map(([name, task]) => [name, typeof task === 'string' ? { run: task, timeout: 20 } : task])),
  ...rest,
})

// Builds the input branch by hand on top of HEAD. Returns how to launch the runner for it.
function send(repo, settings, { minute, plan = {}, tasks } = {}) {
  const { root, dir, git } = repo
  const run = newRun()
  const config = configure(settings)
  const base = git('rev-parse', 'HEAD')
  git('checkout', '-q', '--detach')
  mkdirSync(join(root, '.imperius'), { recursive: true })
  copyFileSync(RUNNER, join(root, '.imperius/runner.mjs'))
  write(root, '.imperius/plan.json', JSON.stringify({ version: 1, run, config, tasks: tasks ?? config.ci, filter: null, pr: null, ...plan }))
  git('add', '-f', '.imperius')
  git('commit', '-q', '-m', 'plan [skip ci]')
  git('push', '-q', 'origin', `HEAD:refs/heads/imperius/${run}`)
  git('checkout', '-q', '--force', '--detach', base)

  const home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
  return { run, args: [RUNNER, run, ...(minute ? [String(minute)] : [])], options: { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } } }
}

// Sends a run, waits for it and reads what it pushed.
function launch(repo, settings, extra) {
  const { run, args, options } = send(repo, settings, extra)
  const child = spawnSync(process.execPath, args, options)
  const branch = `imperius/${run}-r`
  const bare = (...args) => execFileSync('git', ['--git-dir', repo.remote, ...args], { encoding: 'utf8' })
  const show = (file) => bare('show', `${branch}:${file}`)
  assert.equal(bare('branch', '--list', branch).trim(), branch, `no result branch:\n${child.stdout}${child.stderr}`)
  const result = JSON.parse(show('result.json'))
  assert.equal(result.version, 1)
  assert.equal(result.run, run)
  const word = result.error !== null ? 'error' : result.ok ? 'passed' : 'failed'
  assert.equal(child.stdout.trimEnd().split('\n').at(-1), `imperius ${run}: ${word}`)
  assert.equal(child.status, { passed: 0, failed: 1, error: 2 }[word])
  return { result, show, run, branch, bare, files: bare('ls-tree', '-r', '--name-only', branch).trim().split('\n') }
}
const names = (result) => result.steps.map((step) => step.name)

test('passes', linux, () => {
  const { result, show, branch, bare } = launch(makeRepo(), { tasks: { test: 'echo "[$CI] [$NO_COLOR] $(cat README.md)"' } })
  assert.equal(result.ok, true)
  assert.equal(result.error, null)
  assert.equal(result.pr, null)
  assert.equal(typeof result.minutes, 'number')
  assert.deepEqual(result.warnings, [])
  assert.deepEqual(result.steps, [{ name: 'test', ok: true, seconds: result.steps[0].seconds, timedOut: false, tail: '[true] [1] demo' }])
  assert.match(show('logs/test.log'), /\[true\] \[1\] demo/)
  const log = bare('log', '--format=%an <%ae> %s', branch).trim()
  assert.match(log, /^imperius <imperius@localhost> .*\[skip ci\]$/)
})

test('keeps going after a failure', linux, () => {
  const { result, show } = launch(makeRepo(), { tasks: { a: 'for i in $(seq 1 60); do echo "line $i"; done; exit 3', b: 'echo fine' } })
  assert.equal(result.ok, false)
  assert.equal(result.error, null)
  assert.deepEqual(result.steps.map((s) => [s.name, s.ok]), [['a', false], ['b', true]])
  assert.deepEqual(result.steps[0].tail.split('\n'), Array.from({ length: 40 }, (_, i) => `line ${i + 21}`))
  assert.match(show('logs/a.log'), /^line 1\n/)
})

test('install failure skips tasks', linux, () => {
  const { result } = launch(makeRepo(), { install: 'echo broken; exit 1', tasks: { test: 'true' } })
  assert.equal(result.ok, false)
  assert.equal(result.error, null)
  assert.deepEqual(result.steps.map((s) => [s.name, s.ok, s.tail]), [['install', false, 'broken']])
})

test('install repeats only when its inputs change', linux, () => {
  const repo = makeRepo({ files: { 'package-lock.json': '1', '.gitignore': 'deps/\n' } })
  const settings = { install: 'mkdir -p deps && echo ready > deps/ok', tasks: { test: 'cat deps/ok' } }
  const again = (change = {}) => {
    const { result } = launch(repo, { ...settings, ...change })
    assert.equal(result.ok, true, JSON.stringify(result))
    return names(result)
  }
  assert.deepEqual(again(), ['install', 'test'])
  assert.deepEqual(again(), ['test'])
  assert.deepEqual(again({ install: `${settings.install} # new` }), ['install', 'test'])
  write(repo.root, 'package-lock.json', '2')
  repo.git('commit', '-qam', 'lock')
  assert.deepEqual(again({ install: `${settings.install} # new` }), ['install', 'test'])
  write(repo.root, 'web/package.json', '{}')
  repo.git('add', '-A')
  repo.git('commit', '-qm', 'manifest in a subfolder')
  assert.deepEqual(again({ install: `${settings.install} # new` }), ['install', 'test'])
  assert.deepEqual(again({ install: `${settings.install} # new`, tasks: { test: 'rm -r deps' } }), ['test'])
  assert.deepEqual(again({ install: `${settings.install} # new` }), ['install', 'test'], 'what it installed is gone')
})

test('install always runs without a lockfile', linux, () => {
  const repo = makeRepo()
  for (let i = 0; i < 2; i++) assert.deepEqual(names(launch(repo, { install: 'true', tasks: { test: 'true' } }).result), ['install', 'test'])
})

test('starts from a clean tree but keeps ignored files', linux, () => {
  const repo = makeRepo({ files: { 'README.md': 'demo\n', '.gitignore': 'cache/\n' } })
  launch(repo, { tasks: { test: 'mkdir cache && touch cache/x left && echo changed > README.md' } })
  const { result } = launch(repo, { tasks: { test: 'test -f cache/x && test ! -e left && grep -q demo README.md' } })
  assert.equal(result.ok, true)
})

const alive = (text) => readdirSync('/proc').filter((pid) => /^\d+$/.test(pid)).some((pid) => {
  try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim() === text } catch { return false }
})
async function gone(text) {
  for (let i = 0; i < 20 && alive(text); i++) await sleep(25)
  return !alive(text)
}

test('task timeout kills the whole process group', linux, async () => {
  const { result } = launch(makeRepo(), { tasks: { slow: { run: 'sleep 100.25 & wait', timeout: 1 }, next: 'true' } }, { minute: 400 })
  assert.equal(result.error, null)
  assert.equal(result.ok, false)
  assert.deepEqual(result.steps.map((s) => [s.name, s.ok, s.timedOut]), [['slow', false, true], ['next', true, false]])
  assert.ok(await gone('sleep 100.25'))
})

test('a process left behind does not hold the task', linux, async () => {
  const started = Date.now()
  const { result } = launch(makeRepo(), { tasks: { test: 'sleep 100.5 & echo done' } })
  assert.equal(result.ok, true)
  assert.ok(Date.now() - started < 30000)
  assert.ok(await gone('sleep 100.5'))
})

test('a server left in another process group does not reach the next task', linux, () => {
  const { result } = launch(makeRepo(), { tasks: { first: 'setsid sleep 100.6 & sleep 0.3', next: '! pgrep -f "^sleep 100.6"' } })
  assert.deepEqual(result.steps.map((s) => [s.name, s.ok]), [['first', true], ['next', true]])
})

test('total timeout is an error', linux, async () => {
  const { result } = launch(makeRepo(), { timeout: 1, tasks: { slow: 'sleep 100.75', next: 'true' } }, { minute: 1500 })
  assert.equal(result.ok, false)
  assert.match(result.error, /time limit/)
  assert.ok(!names(result).includes('next'))
  assert.ok(await gone('sleep 100.75'))
})

test('a new run stops the abandoned one', linux, async () => {
  const repo = makeRepo()
  const first = send(repo, { tasks: { slow: 'setsid sleep 200.25 & sleep 200.5 & echo started; wait' } })
  const old = spawn(process.execPath, first.args, { ...first.options, stdio: 'ignore' })
  const ended = new Promise((resolve) => old.once('exit', (code, signal) => resolve(signal)))
  for (let i = 0; i < 400 && !(alive('sleep 200.25') && alive('sleep 200.5')); i++) await sleep(25)
  assert.ok(alive('sleep 200.5'))

  const { result, bare } = launch(repo, { tasks: { test: 'echo "$IMPERIUS_RUN"' } })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(await ended, 'SIGKILL')
  assert.ok(!alive('sleep 200.25') && !alive('sleep 200.5'))
  assert.equal(bare('branch', '--list', `imperius/${first.run}-r`), '')
})

test('does not stop a process that only reused the pid', linux, () => {
  const repo = makeRepo()
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
  try {
    write(repo.dir, 'home/.imperius/run.json', JSON.stringify({ run: 'abcd1234-abc', pid: other.pid, script: 'runner.mjs', temp: repo.dir }))
    assert.equal(launch(repo, { tasks: { test: 'true' } }).result.ok, true)
    process.kill(other.pid, 0)
    assert.ok(existsSync(repo.root))
  } finally { other.kill('SIGKILL') }
})

test('collects artifacts', linux, () => {
  const { result, show, files } = launch(makeRepo(), {
    artifacts: ['out/**/*.txt', 'report', 'nothing/*.png'],
    tasks: { test: 'mkdir -p out/deep report && echo one > out/deep/a.txt && echo two > report/index.html && echo no > out/b.log; exit 1' },
  })
  assert.equal(result.error, null)
  assert.equal(result.ok, false)
  assert.equal(show('artifacts/out/deep/a.txt'), 'one\n')
  assert.deepEqual(files.filter((f) => f.startsWith('artifacts/')), ['artifacts/out/deep/a.txt', 'artifacts/report/index.html'])
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /nothing\/\*\.png/)
})

test('artifact names are safe to download on Windows', linux, () => {
  const { files } = launch(makeRepo(), { artifacts: ['out'], tasks: { test: "mkdir out && echo x > 'out/10:30 a?.txt' && echo x > out/aux.txt" } })
  assert.deepEqual(files.filter((f) => f.startsWith('artifacts/')), ['artifacts/out/10_30 a_.txt', 'artifacts/out/_aux.txt'])
})

test('never collects from outside the repository', linux, () => {
  const outside = tempDir()
  writeFileSync(join(outside, 'secret.txt'), 'secret')
  const { result, files } = launch(makeRepo(), {
    artifacts: ['link/*.txt', 'file.txt', `${outside}/*.txt`, '../**/*.txt', 'broken', '.git'],
    env: { OUTSIDE: outside },
    tasks: { test: 'ln -s "$OUTSIDE" link && ln -s "$OUTSIDE/secret.txt" file.txt && ln -s missing broken' },
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(files.filter((f) => f.startsWith('artifacts/')), [])
  assert.equal(result.warnings.length, 6)
})

test('does not collect artifacts from an earlier run', linux, () => {
  const repo = makeRepo({ files: { '.gitignore': 'out/\n' } })
  launch(repo, { artifacts: ['out/*'], tasks: { test: 'mkdir out && echo old > out/old.txt' } })
  const { files } = launch(repo, { artifacts: ['out/*'], tasks: { test: 'sleep 0.05; echo new > out/new.txt' } })
  assert.deepEqual(files.filter((f) => f.startsWith('artifacts/')), ['artifacts/out/new.txt'])
})

test('passes IMPERIUS_FILTER and env', linux, () => {
  const tasks = { test: 'echo "$IMPERIUS_FILTER|$SHADE|${IMPERIUS_FILTER-unset}"' }
  const repo = makeRepo()
  const filtered = launch(repo, { env: { SHADE: 'deep blue' }, tasks }, { plan: { filter: 'a "b" $c' } })
  assert.equal(filtered.result.steps[0].tail, 'a "b" $c|deep blue|a "b" $c')
  assert.equal(launch(repo, { tasks }).result.steps[0].tail, '||unset')
})

test('runs only the tasks in the plan', linux, () => {
  const { result } = launch(makeRepo(), { tasks: { a: 'true', b: 'true' } }, { tasks: ['b'] })
  assert.deepEqual(names(result), ['b'])
})

test('.imperius is not in the tested tree', linux, () => {
  const { result } = launch(makeRepo(), { tasks: { test: 'test ! -e .imperius && test -z "$(git status --porcelain)"' } })
  assert.equal(result.ok, true)
})

test('an unusable plan is an error', linux, () => {
  const repo = makeRepo()
  for (const [options, message] of [
    [{ plan: { version: 2 } }, /version/], [{ plan: { run: 'other' } }, /another run/],
    [{ tasks: [] }, /no tasks/], [{ tasks: ['missing'] }, /missing/], [{ plan: { config: null } }, /./],
  ]) {
    const { result } = launch(repo, { tasks: { test: 'true' } }, options)
    assert.equal(result.ok, false)
    assert.match(result.error, message)
  }
})

test('still reports when logs and artifacts are rejected', linux, () => {
  const repo = makeRepo()
  const hook = join(repo.remote, 'hooks/pre-receive')
  mkdirSync(join(repo.remote, 'hooks'), { recursive: true })
  writeFileSync(hook, '#!/bin/sh\nwhile read old new ref; do ! git ls-tree -r --name-only "$new" | grep -q ^logs/ || exit 1; done\n')
  chmodSync(hook, 0o755)
  const { result, files } = launch(repo, { tasks: { test: 'true' } }, { minute: 2000 })
  assert.equal(result.ok, true)
  assert.deepEqual(files, ['result.json'])
  assert.match(result.warnings[0], /could not be uploaded/)
})

// A pull request whose branch changes `file`; the base moves on with `baseFile`.
function withPull({ file, baseFile }) {
  const repo = makeRepo({ files: { 'a.txt': 'start\n' } })
  const { git, root } = repo
  git('checkout', '-q', '-b', 'feature')
  write(root, file, 'from the pull request\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'feature')
  const sha = git('rev-parse', 'HEAD')
  git('push', '-q', 'origin', 'HEAD:refs/pull/7/head')
  git('checkout', '-q', 'main')
  write(root, baseFile, 'from the base\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  git('push', '-q', 'origin', 'main')
  return { repo, pr: { number: 7, sha, base: 'main' } }
}

test('pr merges into base', linux, () => {
  const { repo, pr } = withPull({ file: 'b.txt', baseFile: 'c.txt' })
  const { result } = launch(repo, { tasks: { test: 'cat b.txt c.txt' } }, { plan: { pr } })
  assert.equal(result.ok, true)
  assert.deepEqual(result.pr, pr)
  assert.equal(result.steps[0].tail, 'from the pull request\nfrom the base')
})

test('pr merges into base from a shallow clone', linux, () => {
  const { repo, pr } = withPull({ file: 'b.txt', baseFile: 'c.txt' })
  const url = repo.git('config', '--get-regexp', '^url\\.').split(' ')[0].replace(/^url\.(.*)\.insteadof$/i, '$1')
  const root = join(repo.dir, 'shallow')
  execFileSync('git', ['clone', '-q', '--depth', '1', url, root])
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@localhost')
  const { result } = launch({ ...repo, root, git }, { tasks: { test: 'cat b.txt c.txt' } }, { plan: { pr } })
  assert.equal(result.ok, true, JSON.stringify(result))
})

test('pr conflict is a failed step named merge', linux, () => {
  const { repo, pr } = withPull({ file: 'a.txt', baseFile: 'a.txt' })
  const { result, show } = launch(repo, { tasks: { test: 'true' } }, { plan: { pr } })
  assert.equal(result.ok, false)
  assert.equal(result.error, null)
  assert.deepEqual(result.steps.map((s) => [s.name, s.ok]), [['merge', false]])
  assert.match(result.steps[0].tail, /a\.txt/)
  assert.match(show('logs/merge.log'), /a\.txt/)
  assert.equal(launch(repo, { tasks: { test: 'grep -q base a.txt' } }).result.ok, true, 'the next run is not affected')
})

test('pr moved is an error', linux, () => {
  const { repo, pr } = withPull({ file: 'b.txt', baseFile: 'c.txt' })
  const { result } = launch(repo, { tasks: { test: 'true' } }, { plan: { pr: { ...pr, sha: repo.git('rev-parse', 'main') } } })
  assert.equal(result.ok, false)
  assert.match(result.error, /#7 has moved/)
  assert.deepEqual(result.steps, [])
})

test('postgres gives an empty database per run', service('pg_lsclusters'), () => {
  const repo = makeRepo()
  for (let i = 0; i < 2; i++) {
    const { result } = launch(repo, { services: ['postgres'], tasks: { test: 'psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -Atc "create table t (x int)" -c "show server_encoding"' } })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.match(result.steps[0].tail, /UTF8/)
  }
})

test('redis is empty per run', service('redis-server'), async () => {
  const repo = makeRepo()
  const check = () => {
    const { result } = launch(repo, { services: ['redis'], tasks: { test: 'redis-cli -u "$REDIS_URL" dbsize; redis-cli -u "$REDIS_URL" set a 1' } })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.steps[0].tail, '0\nOK')
  }
  check()
  check()
  // One left behind by a run that was cut short, with data in it.
  const cwd = tempDir()
  const left = spawn('redis-server', ['--port', '6390', '--save', ''], { cwd, stdio: 'ignore' })
  const closed = new Promise((resolve) => left.once('close', resolve))
  try {
    for (let i = 0; i < 100 && spawnSync('redis-cli', ['-p', '6390', 'set', 'old', '1']).status !== 0; i++) await sleep(50)
    check()
  } finally {
    left.kill('SIGKILL')
    await closed
    if (existsSync(cwd)) rmSync(cwd, { recursive: true })
  }
})

test('the start signal carries no code', linux, () => {
  const { run, bare } = launch(makeRepo(), { tasks: { test: 'true' } })
  assert.equal(bare('rev-list', '--count', `imperius/${run}-s`).trim(), '1')
  assert.equal(bare('ls-tree', '-r', `imperius/${run}-s`), '')
})

test('progress is published after each task and fail-fast skips the rest', linux, () => {
  const repo = makeRepo()
  const look = `git --git-dir "${repo.remote}" for-each-ref --format='%(contents:body)' 'refs/heads/imperius/*-s'`
  const { result, show } = launch(repo, { tasks: { one: 'true', two: `${look}; false`, three: 'true' } }, { plan: { failFast: true } })
  assert.match(show('logs/two.log'), /\{"steps":\[\{"name":"one","ok":true,"seconds":\d+\}\],"next":"two"\}/)
  assert.deepEqual(names(result), ['one', 'two'])
  assert.deepEqual(result.warnings, ['not run, because two failed: three'])
  assert.equal(result.ok, false)
})

test('a failed task gets another attempt, and both logs are kept', linux, () => {
  const { result, show } = launch(makeRepo(), { tasks: {
    flaky: { run: 'echo "shard $IMPERIUS_SHARD of $IMPERIUS_SHARDS"; test -e seen || { touch seen; echo "Error: first"; exit 1; }', timeout: 20, retries: 2 },
    broken: { run: 'false', timeout: 20, retries: 1 },
  } }, { plan: { shards: { flaky: [2, 3] } } })
  assert.deepEqual(result.steps.map(({ name, ok, attempts }) => [name, ok, attempts]), [['flaky', true, 2], ['broken', false, 2]])
  assert.match(show('logs/flaky.attempt-1.log'), /shard 2 of 3\nError: first/)
  assert.doesNotMatch(show('logs/flaky.log'), /first/)
})

test('a task is stopped soon after the run is cancelled', linux, () => {
  const repo = makeRepo()
  const { run, args, options } = send(repo, { tasks: { slow: `for b in $(git --git-dir "${repo.remote}" for-each-ref --format='%(refname)' refs/heads/imperius); do git --git-dir "${repo.remote}" update-ref -d $b; done; sleep 60`, next: 'true' } }, { minute: 1000 })
  const begin = Date.now()
  const child = spawnSync(process.execPath, args, options)
  assert.equal(child.stdout.trimEnd().split('\n').at(-1), `imperius ${run}: error`)
  assert.ok(Date.now() - begin < 30000)
  assert.equal(execFileSync('git', ['--git-dir', repo.remote, 'branch', '--list', 'imperius/*'], { encoding: 'utf8' }).trim(), '')
})

test('a cancelled run leaves no result behind', linux, () => {
  const repo = makeRepo()
  const { run, args, options } = send(repo, { tasks: { test: `git --git-dir "${repo.remote}" update-ref -d refs/heads/imperius/$(git --git-dir "${repo.remote}" for-each-ref --format='%(refname:lstrip=3)' 'refs/heads/imperius/*' | grep -v -- '-s$')` } })
  spawnSync(process.execPath, args, options)
  const left = execFileSync('git', ['--git-dir', repo.remote, 'branch', '--list', 'imperius/*'], { encoding: 'utf8' }).trim()
  assert.equal(left, `imperius/${run}-s`)
})

test('another repository has its own folder, installation and variable', linux, () => {
  const repo = makeRepo({ files: { 'README.md': 'demo\n', '.gitignore': '.imperius/\n' } })
  // What the local tool adds to the branch, next to the plan.
  const run = () => {
    write(repo.root, '.imperius/repos/my-api/package-lock.json', '1')
    write(repo.root, '.imperius/repos/my-api/.gitignore', 'deps\n')
    return launch(repo, { tasks: { e2e: 'cat "$IMPERIUS_REPO_MY_API/deps" && test ! -e .imperius' } }, { plan: { companions: [{ name: 'my-api', install: 'echo installed > deps' }] } }).result
  }
  const first = run()
  assert.equal(first.ok, true, JSON.stringify(first))
  assert.deepEqual(names(first), ['install:my-api', 'e2e'])
  assert.equal(first.steps[1].tail, 'installed')
  assert.deepEqual(names(run()), ['e2e'], 'the installation is reused')
})

test('tasks know where the browser of the machine is', linux, () => {
  const repo = makeRepo()
  const browsers = join(repo.dir, 'browsers')
  for (const version of ['chromium-999/chrome-linux/chrome', 'chromium-1200/chrome-linux64/chrome']) write(browsers, version, '')
  process.env.PLAYWRIGHT_BROWSERS_PATH = browsers
  const { result } = launch(repo, { tasks: { e2e: 'echo "$IMPERIUS_CHROME"' } })
  delete process.env.PLAYWRIGHT_BROWSERS_PATH
  assert.equal(result.steps[0].tail, join(browsers, 'chromium-1200/chrome-linux64/chrome'))
})
