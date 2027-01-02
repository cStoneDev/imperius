// Runs in the cloud machine, alone: it travels inside the temporary branch imperius/<run>,
// next to plan.json. It checks the parent of that commit and answers in imperius/<run>-r.
// Usage, from the repository: node runner.mjs <run>
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'

const RUN = process.argv[2] ?? ''
const MINUTE = Number(process.argv[3]) || 60000 // only the tests shorten it
const TAIL_LINES = 40
const TAIL_CHARS = 20000
const LOG_BYTES = 8 << 20
const FILE_BYTES = 50 << 20 // GitHub rejects files over 100 MB
const ARTIFACT_BYTES = 200 << 20
const REDIS_PORT = 6390
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'uv.lock', 'poetry.lock',
  'Pipfile.lock', 'requirements.txt', 'go.sum', 'Cargo.lock', 'Gemfile.lock', 'composer.lock']
// Any of these, in any folder, may change what an installation produces.
const MANIFEST = /(^|\/)(package\.json|pnpm-workspace\.yaml|\.npmrc|\.yarnrc(\.yml)?|\.nvmrc|\.(node|python|ruby)-version|\.tool-versions|pyproject\.toml|setup\.(py|cfg)|Pipfile|[^/]*requirements[^/]*\.txt|go\.mod|Cargo\.toml|Gemfile|composer\.json)$/

for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'FORCE_COLOR', 'IMPERIUS_FILTER']) delete process.env[name]
process.env.GIT_TERMINAL_PROMPT = '0'
process.env.IMPERIUS_RUN = RUN // marks every process started from here; see takeOver
const IDENTITY = { GIT_AUTHOR_NAME: 'imperius', GIT_AUTHOR_EMAIL: 'imperius@localhost', GIT_COMMITTER_NAME: 'imperius', GIT_COMMITTER_EMAIL: 'imperius@localhost' }

const started = Date.now()
let deadline = started + 110 * MINUTE
const cancelled = () => new Error('the run was cancelled')
let isCancelled = false
let stopStep = null
const outOfTime = () => new Error('the run reached its total time limit')

function call(command, args, options = {}) {
  const timeout = options.timeout ?? deadline - Date.now()
  if (timeout <= 0) throw outOfTime()
  try {
    const output = execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 << 20, killSignal: 'SIGKILL', ...options, timeout })
    return output ? output.trim() : ''
  } catch (error) {
    if (!options.timeout && Date.now() >= deadline) throw outOfTime()
    const detail = String(error.stderr || error.message).trim().split('\n').slice(-5).join('\n')
    throw new Error(`${command} ${args.find((x) => /^[a-z]/.test(x) && !x.includes('=')) ?? ''}: ${detail}`.replace(/\/\/[^/@\s]+@/g, '//'))
  }
}
// The project's own git hooks must not run: they could change what is tested or block the answer.
const git = (cwd, args, options) => call('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd, ...options })

const temp = mkdtempSync(join(tmpdir(), 'imperius-run-'))
const out = join(temp, 'out')
mkdirSync(join(out, 'logs'), { recursive: true })
const result = { version: 1, run: RUN, ok: false, error: null, minutes: 0, pr: null, steps: [], warnings: [] }

// Windows could not download these names, and git would reject the whole result.
const portable = (path) => path.split(sep).map((part) => part.replace(/[<>:"|?*\\\x00-\x1f]/g, '_').replace(/[. ]+$/, '_')
  .replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, '_$1')).join(sep)

function record(name, ok, log, { seconds = 0, timedOut = false } = {}) {
  const text = stripVTControlCharacters(log).trimEnd()
  writeFileSync(join(out, 'logs', `${portable(name)}.log`), `${text}\n`)
  result.steps.push({ name, ok, seconds, timedOut, tail: text.split('\n').slice(-TAIL_LINES).join('\n').slice(-TAIL_CHARS) })
  return ok
}

const readProc = (pid, what) => { try { return readFileSync(`/proc/${pid}/${what}`, 'utf8').split('\0') } catch { return [] } }

const processes = () => (existsSync('/proc') ? readdirSync('/proc') : []).filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid)
const isZombie = (pid) => /\) Z /.test(readProc(pid, 'stat')[0] ?? '')

// Processes whose environment holds all these values.
const marked = (...values) => processes()
  .filter((pid) => { const env = readProc(pid, 'environ'); return values.every((value) => env.includes(value)) })
  .map(Number)

// Kills what `find` returns until there is nothing left. False if something is still there at the end.
async function killAll(find) {
  const giveUp = Date.now() + 10000
  for (let pids = find(); pids.length; pids = find()) {
    if (Date.now() > giveUp) return false
    for (const pid of pids) try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
    await sleep(20)
  }
  return true
}

// A server that a task leaves in another process group would meet the next task. So would one that
// is dead but still listed, which Vite takes for a running one: give the system time to remove it.
async function runTask(name, { run, timeout, retries = 0 }, cwd, env, [shard, shards] = [1, 1]) {
  const before = new Set(processes())
  for (let attempt = 1; ; attempt++) {
    await step(name, run, cwd, { ...env, IMPERIUS_TASK: name, IMPERIUS_SHARD: String(shard), IMPERIUS_SHARDS: String(shards) }, timeout * MINUTE)
    const last = result.steps.at(-1)
    if (attempt > 1) last.attempts = attempt
    // Out of time is not bad luck, and a new attempt must not take the place of a known failure.
    if (last.ok || last.timedOut || attempt > retries || deadline - Date.now() < 2 * last.seconds * 1000 + MINUTE) break
    result.steps.pop()
    renameSync(join(out, 'logs', `${name}.log`), join(out, 'logs', `${name}.attempt-${attempt}.log`))
    await killAll(() => marked(`IMPERIUS_RUN=${RUN}`, `IMPERIUS_TASK=${name}`))
  }
  await killAll(() => marked(`IMPERIUS_RUN=${RUN}`, `IMPERIUS_TASK=${name}`))
  for (let i = 0; i < 200 && processes().some((pid) => !before.has(pid) && isZombie(pid)); i++) await sleep(100)
}

// Runs a shell command in its own process group, which never outlives it.
function step(name, command, cwd, env, limit = Infinity) {
  const left = deadline - Date.now()
  if (left <= 0) throw outOfTime()
  if (isCancelled) throw cancelled()
  const allowed = Math.min(limit, left)
  return new Promise((done, reject) => {
    const begin = Date.now()
    let chunks = []
    let size = 0
    let cut = false
    let timedOut = false
    let grace
    const child = spawn('bash', ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL') } catch { /* nothing left */ } }
    stopStep = kill
    const timer = setTimeout(() => { timedOut = true; kill() }, allowed)
    const keep = (chunk) => {
      chunks.push(chunk)
      size += chunk.length
      if (size < 2 * LOG_BYTES) return
      chunks = [Buffer.concat(chunks).subarray(-LOG_BYTES)]
      size = LOG_BYTES
      cut = true
    }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('exit', () => {
      clearTimeout(timer)
      kill()
      // A process that left the group may still hold the output open.
      grace = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy() }, 1000)
    })
    child.on('close', (code) => {
      clearTimeout(grace)
      stopStep = null
      if (isCancelled) return reject(cancelled())
      try {
        let log = Buffer.concat(chunks).toString('utf8')
        if (cut) log = `[imperius] the beginning of this log was dropped\n${log}`
        if (timedOut) log += `\n[imperius] stopped after ${+(allowed / MINUTE).toFixed(1)} minutes`
        const ok = record(name, code === 0 && !timedOut, log, { seconds: Math.round((Date.now() - begin) / 1000), timedOut })
        if (timedOut && left <= limit) reject(outOfTime())
        else done(ok)
      } catch (error) { reject(error) }
    })
  })
}

// Only one run may use this machine, and the local tool never sends a second one while it waits
// for the first. So whatever is still running here was abandoned: stop it and take over.
async function takeOver() {
  const home = join(homedir(), '.imperius')
  const file = join(home, 'run.json')
  let last = null
  try { last = JSON.parse(readFileSync(file, 'utf8')) } catch { /* nobody before, or it ended well */ }
  if (last?.run) {
    // The saved pid may belong to someone else by now, so its command line must match too.
    const isRunner = () => { const args = readProc(last.pid, 'cmdline'); return args.includes(last.run) && args.some((arg) => basename(arg) === last.script) }
    const leftovers = () => [
      ...(isRunner() ? [last.pid] : []),
      ...marked(`IMPERIUS_RUN=${last.run}`),
    ].filter((pid) => pid !== process.pid)
    if (!(await killAll(leftovers))) throw new Error(`could not stop the abandoned run ${last.run}`)
    const old = String(last.temp)
    if (dirname(old) === tmpdir() && basename(old).startsWith('imperius-run-')) rmSync(old, { recursive: true, force: true })
  }
  mkdirSync(home, { recursive: true })
  writeFileSync(`${file}.new`, JSON.stringify({ run: RUN, pid: process.pid, script: basename(process.argv[1]), temp }))
  renameSync(`${file}.new`, file)
  return file
}

function readPlan(text) {
  const plan = JSON.parse(text)
  if (plan.version !== 1) throw new Error(`unsupported plan version: ${plan.version}`)
  if (plan.run !== RUN) throw new Error(`the plan belongs to another run: ${plan.run}`)
  if (!Array.isArray(plan.tasks) || !plan.tasks.length) throw new Error('the plan has no tasks')
  for (const name of plan.tasks) if (!Object.hasOwn(plan.config.tasks, name)) throw new Error(`the plan names an unknown task: ${name}`)
  if (!(plan.config.timeout > 0)) throw new Error('the plan has no time limit')
  return plan
}

const memoryOf = (work) => `${work}.install.json`

// Leaves `commit` in a separate worktree that later runs reuse, so ignored files such as
// installed dependencies survive.
function place(repo, work, commit) {
  const prepare = () => {
    // Left by a git command that was killed.
    rmSync(resolve(work, git(work, ['rev-parse', '--git-path', 'index.lock'])), { force: true })
    git(work, ['reset', '--quiet', '--hard'])
    git(work, ['checkout', '--quiet', '--force', '--detach', commit])
    git(work, ['clean', '-ffdq'])
  }
  // Without its .git file, git would act on whatever repository is above.
  if (existsSync(join(work, '.git'))) {
    try { return prepare() } catch { /* damaged: start over */ }
  }
  rmSync(work, { recursive: true, force: true })
  rmSync(memoryOf(work), { force: true })
  mkdirSync(dirname(work), { recursive: true })
  git(repo, ['worktree', 'prune'])
  git(repo, ['worktree', 'add', '--quiet', '--force', '--detach', work, commit])
}

// True when the pull request is merged on top of the base; a conflict is a failed step.
function mergePull(repo, work, pr) {
  const ref = `refs/imperius/${RUN}-pr`
  git(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', `+refs/pull/${pr.number}/head:${ref}`])
  const head = git(repo, ['rev-parse', '--verify', `${ref}^{commit}`])
  if (head !== pr.sha) throw new Error(`pull request #${pr.number} has moved: expected ${pr.sha}, found ${head}`)
  if (git(repo, ['rev-parse', '--is-shallow-repository']) === 'true') git(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--unshallow', 'origin'])
  const begin = Date.now()
  try {
    git(work, ['merge', '--quiet', '--no-ff', '-m', `Merge pull request #${pr.number} [skip ci]`, head], { env: { ...process.env, ...IDENTITY } })
    return true
  } catch (error) {
    const files = git(work, ['diff', '--name-only', '--diff-filter=U'])
    if (!files) throw error
    return record('merge', false, `Conflicts with ${pr.base}:\n${files}`, { seconds: Math.round((Date.now() - begin) / 1000) })
  }
}

const ignored = (work) => git(work, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']).split('\0').filter(Boolean)

async function install(config, work, env, name = 'install') {
  const memory = memoryOf(work)
  const locks = LOCKFILES.filter((file) => existsSync(join(work, file)))
  const hash = createHash('sha256').update(JSON.stringify([config.install, process.version, config.env]))
  const sources = git(work, ['ls-files', '-z']).split('\0').filter((file) => (LOCKFILES.includes(basename(file)) || MANIFEST.test(file)) && existsSync(join(work, file)))
  for (const file of sources) hash.update(`\0${file}\0`).update(readFileSync(join(work, file)))
  const key = hash.digest('hex')
  try {
    const last = JSON.parse(readFileSync(memory, 'utf8'))
    if (locks.length && last.key === key && last.created.every((file) => existsSync(join(work, file)))) return true
  } catch { /* first time */ }
  rmSync(memory, { force: true })
  if (!(await step(name, config.install, work, env))) return false
  // What is not ignored is wiped before the next run, so it would have to be installed again.
  if (!git(work, ['status', '--porcelain'])) writeFileSync(memory, JSON.stringify({ key, created: ignored(work) }))
  return true
}

// The Chromium that comes with the machine: projects can use it instead of downloading their own.
function chrome() {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers'
  const builds = (existsSync(root) ? readdirSync(root) : []).filter((name) => /^chromium-\d+$/.test(name)).sort((a, b) => b.slice(9) - a.slice(9))
  return [...builds.flatMap((name) => ['chrome-linux64', 'chrome-linux'].map((folder) => join(root, name, folder, 'chrome'))), '/usr/bin/google-chrome'].find((file) => existsSync(file))
}

// The machine's own cluster, with a new empty database.
function startPostgres() {
  const clusters = call('pg_lsclusters', ['-h']).split('\n').filter(Boolean).map((line) => line.trim().split(/\s+/))
    .sort((a, b) => b[3].startsWith('online') - a[3].startsWith('online') || parseFloat(b[0]) - parseFloat(a[0]))
  if (!clusters.length) throw new Error('postgres: this machine has no cluster')
  const [version, name, port, status, owner] = clusters[0]
  // The daemon outlives this run: it must not carry its mark, nor hold a pipe open.
  const { IMPERIUS_RUN, ...env } = process.env
  if (!status.startsWith('online')) call('pg_ctlcluster', [version, name, 'start'], { stdio: 'ignore', env })
  const sql = (...lines) => call('runuser', ['-u', owner, '--', 'psql', '-X', '-p', port, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq', ...lines.flatMap((line) => ['-c', line])], { cwd: '/' })
  if (!sql("select 1 from pg_roles where rolname = 'imperius'")) sql('create role imperius')
  sql(
    "alter role imperius superuser login password 'imperius'",
    'drop database if exists imperius with (force)',
    "create database imperius owner imperius template template0 encoding 'UTF8' locale 'C.UTF-8'",
  )
  return { DATABASE_URL: `postgresql://imperius:imperius@127.0.0.1:${port}/imperius` }
}

let redis = null
async function startRedis() {
  let failure = null
  const flush = () => { try { return call('redis-cli', ['-p', String(REDIS_PORT), 'flushall']) === 'OK' } catch { return false } }
  for (let i = 0; !flush(); i++) {
    if (!redis) {
      redis = spawn('redis-server', ['--port', String(REDIS_PORT), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no', '--dir', temp], { detached: true, stdio: 'ignore' })
      redis.on('error', (error) => { failure = error })
      redis.on('exit', (code) => { failure ??= new Error(`it stopped with code ${code}`) })
      redis.unref()
    }
    await sleep(50)
    if (failure || i > 200) throw new Error(`redis did not start: ${failure?.message ?? 'no answer'}`)
  }
  return { REDIS_URL: `redis://127.0.0.1:${REDIS_PORT}` }
}

// Copies what the tasks wrote after `since`, and only from inside the repository.
function collect(work, patterns, since) {
  const root = realpathSync(work)
  const inside = (path) => {
    const way = relative(root, path)
    return way !== '' && !isAbsolute(way) && way.split(sep)[0] !== '..' && !way.split(sep).some((part) => part.toLowerCase() === '.git')
  }
  const done = new Set()
  let total = 0
  for (const pattern of patterns) {
    const skipped = pattern.includes('node_modules') ? ['.git'] : ['.git', 'node_modules']
    const clean = pattern.replace(/\/+$/, '')
    let found = 0
    for (const match of new Set([clean, `${clean}/**`].flatMap((glob) => globSync(glob, { cwd: root, exclude: (path) => skipped.includes(basename(String(path))) })))) {
      const path = resolve(root, match)
      try {
        const real = realpathSync(path)
        const info = statSync(real)
        if (!info.isFile() || !inside(path) || !inside(real) || info.ctimeMs < since) continue
        found++
        if (done.has(path)) continue
        done.add(path)
        if (info.size > FILE_BYTES || total + info.size > ARTIFACT_BYTES) {
          result.warnings.push(`artifacts: ${relative(root, path)} is too large and was left out`)
          continue
        }
        total += info.size
        const target = join(out, 'artifacts', portable(relative(root, path)))
        mkdirSync(dirname(target), { recursive: true })
        copyFileSync(real, target)
      } catch (error) {
        if (error.code !== 'ENOENT') result.warnings.push(`artifacts: ${match}: ${error.message}`)
      }
    }
    if (!found) result.warnings.push(`artifacts: the tasks wrote nothing that matches "${pattern}"`)
  }
}

// Whoever sent the run deletes its branch to cancel it: stop spending time on it.
function watchForCancel(repo) {
  const gone = () => new Promise((done) => {
    execFile('git', ['ls-remote', '--heads', 'origin', `refs/heads/imperius/${RUN}`], { cwd: repo, timeout: MINUTE }, (error, stdout) => done(!error && !stdout.trim()))
  })
  let busy = false
  return setInterval(async () => {
    if (busy || isCancelled) return
    busy = true
    if (await gone() && await gone()) {
      isCancelled = true
      stopStep?.()
    }
    busy = false
  }, MINUTE / 2)
}

// Tells the computer that is waiting how the run goes. The commits are empty: if that computer has
// just given up, nobody deletes this branch, and it must not hold any code. For the same reason,
// once it has been deleted the lease keeps an update from creating it again.
let lastSignal = ''
function report(repo, next) {
  const steps = result.steps.map(({ name, ok, seconds }) => ({ name, ok, seconds }))
  const message = `imperius ${next ? 'progress' : 'start'} ${RUN} [skip ci]\n\n${JSON.stringify({ steps, next })}`
  const branch = `refs/heads/imperius/${RUN}-s`
  const commit = git(repo, ['commit-tree', git(repo, ['mktree']), '-m', message], { env: { ...process.env, ...IDENTITY } })
  git(repo, ['push', '--quiet', `--force-with-lease=${branch}:${lastSignal}`, 'origin', `${commit}:${branch}`], next ? { timeout: 30000 } : {})
  lastSignal = commit
}

async function check(repo) {
  const ref = `refs/imperius/${RUN}`
  git(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', `+refs/heads/imperius/${RUN}:${ref}`])
  const plan = readPlan(git(repo, ['show', `${ref}:.imperius/plan.json`]))
  report(repo)
  const { config, pr } = plan
  result.pr = pr ?? null
  deadline = started + config.timeout * MINUTE

  const work = join(homedir(), '.imperius', 'work', `${basename(repo)}-${createHash('sha256').update(repo).digest('hex').slice(0, 8)}`)
  place(repo, work, git(repo, ['rev-parse', '--verify', `${ref}^1`]))
  if (pr && !mergePull(repo, work, pr)) return

  const env = { ...process.env, CI: 'true', NO_COLOR: '1' }
  const browser = chrome()
  if (browser) env.IMPERIUS_CHROME = browser
  // Each companion gets its own folder, which also survives between runs.
  const others = (plan.companions ?? []).map((other) => {
    const dir = `${work}-with-${other.name}`
    place(repo, dir, git(repo, ['commit-tree', git(repo, ['rev-parse', '--verify', `${ref}:.imperius/repos/${other.name}`]), '-m', `${other.name} [skip ci]`], { env: { ...process.env, ...IDENTITY } }))
    env[`IMPERIUS_REPO_${other.name.toUpperCase().replaceAll('-', '_')}`] = dir
    return { ...other, dir }
  })
  if (config.services.includes('postgres')) Object.assign(env, startPostgres())
  if (config.services.includes('redis')) Object.assign(env, await startRedis())
  Object.assign(env, config.env)
  if (plan.filter !== null && plan.filter !== undefined) env.IMPERIUS_FILTER = plan.filter

  if (config.install && !(await install(config, work, env))) return
  for (const other of others) if (other.install && !(await install({ install: other.install, env: config.env }, other.dir, env, `install:${other.name}`))) return
  const mark = join(temp, 'mark')
  writeFileSync(mark, '')
  const since = statSync(mark).ctimeMs
  try {
    const tasks = [...new Set(plan.tasks)]
    for (const [i, name] of tasks.entries()) {
      if (result.steps.length) try { report(repo, name) } catch { /* the result is what matters */ }
      await runTask(name, config.tasks[name], work, env, plan.shards?.[name])
      if (plan.failFast && !result.steps.at(-1).ok && i + 1 < tasks.length) {
        result.warnings.push(`not run, because ${name} failed: ${tasks.slice(i + 1).join(', ')}`)
        break
      }
    }
  } finally {
    collect(work, config.artifacts, since)
  }
}

function push(repo) {
  result.minutes = +((Date.now() - started) / 60000).toFixed(1)
  writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2))
  const limits = { timeout: 300000 }
  const env = { ...process.env, ...IDENTITY, GIT_DIR: git(repo, ['rev-parse', '--absolute-git-dir'], limits), GIT_WORK_TREE: out, GIT_INDEX_FILE: join(temp, 'index') }
  const run = (...args) => git(out, ['-c', 'core.autocrlf=false', ...args], { ...limits, env })
  run('read-tree', '--empty')
  run('add', '-A', '-f', '.')
  const commit = run('commit-tree', run('write-tree'), '-m', `imperius result ${RUN} [skip ci]`)
  run('push', '--quiet', 'origin', `${commit}:refs/heads/imperius/${RUN}-r`)
}

// The answer matters more than its attachments: if they are rejected, it goes without them.
async function answer(repo) {
  // Without its input branch the run was cancelled: nobody would delete the result.
  let input = 'unknown'
  try { input = git(repo, ['ls-remote', '--heads', 'origin', `refs/heads/imperius/${RUN}`], { timeout: MINUTE }) } catch { /* answer anyway */ }
  if (!input) return
  try { return push(repo) } catch { await sleep(MINUTE / 30) }
  try { return push(repo) } catch (error) {
    result.warnings.unshift(`logs and artifacts could not be uploaded: ${error.message}`)
    for (const name of ['logs', 'artifacts']) rmSync(join(out, name), { recursive: true, force: true })
    push(repo)
  }
}

let word = 'error'
let state = null
let watch = null
try {
  if (!/^[0-9a-z]{8}-[0-9a-z]+$/.test(RUN)) throw new Error('usage: node runner.mjs <run>')
  const repo = realpathSync(git(process.cwd(), ['rev-parse', '--show-toplevel']))
  try {
    state = await takeOver()
    watch = watchForCancel(repo)
    await check(repo)
    result.ok = result.steps.length > 0 && result.steps.every((x) => x.ok)
  } catch (error) {
    result.ok = false
    result.error = String(error?.message || error || 'unknown error')
  }
  clearInterval(watch)
  if (isCancelled) await killAll(() => marked(`IMPERIUS_RUN=${RUN}`))
  if (redis?.pid) try { process.kill(-redis.pid, 'SIGKILL') } catch { /* already gone */ }
  await answer(repo)
  word = result.error !== null ? 'error' : result.ok ? 'passed' : 'failed'
  for (const name of [RUN, `${RUN}-pr`]) try { git(repo, ['update-ref', '-d', `refs/imperius/${name}`], { timeout: 30000 }) } catch { /* harmless */ }
} catch (error) {
  console.error(error.message)
}
if (state) rmSync(state, { force: true })
try { rmSync(temp, { recursive: true, force: true }) } catch { /* temporary anyway */ }
console.log(`imperius ${RUN}: ${word}`)
process.exitCode = { passed: 0, failed: 1, error: 2 }[word]
