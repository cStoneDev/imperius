import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { main } from '../src/cli.mjs'
import { acquire, updateSessions } from '../src/state.mjs'
import { caller } from '../src/session.mjs'
import { fakeTool, makeRepo, tempDir, write } from './helpers.mjs'

const SESSION = 'session_01ABCDEFGHJKLMNPQRSTUVWX'
const CONFIG = JSON.stringify({ tasks: { test: 'npm test', build: 'npm run build', e2e: 'e2e' }, ci: ['test', 'build'] })

// Plays the cloud: reads the order from stdin, notes the plan and pushes a prepared result branch.
const CLAUDE = `
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
if (process.argv[2] === '--version') { console.log('fake'); process.exit() }
if (process.argv[2] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: process.env.FAKE_AUTH ?? 'claude.ai' })); process.exit() }
const { remote, log, modes } = JSON.parse(readFileSync(process.env.FAKE_CLOUD, 'utf8'))
const git = (args, input = '') => execFileSync('git', ['-C', remote, ...args], { input, encoding: 'utf8' }).trim()
const run = /node \\/tmp\\/imperius-(\\S+)\\.mjs/.exec(readFileSync(0, 'utf8'))[1]
const plan = JSON.parse(git(['show', 'imperius/' + run + ':.imperius/plan.json']))
const turn = readFileSync(log, 'utf8').split('\\n').filter((l) => l.startsWith('run ')).length
appendFileSync(log, 'run ' + JSON.stringify(plan) + '\\n')
const mode = modes[Math.min(turn, modes.length - 1)]
if (mode !== 'silent') {
  const ok = mode !== 'red'
  const pr = mode === 'moved' ? { ...plan.pr, sha: '0'.repeat(40) } : plan.pr
  const fails = (name, i) => (mode === 'shard2' ? plan.shards[name]?.[0] === 2 : !ok && i === 0)
  const steps = plan.tasks.map((name, i) => ({ name, ok: !fails(name, i), seconds: 1, timedOut: false, tail: 'output of ' + name, ...(mode === 'flaky' && { attempts: 2 }) }))
  const text = mode === 'broken' ? '{' : JSON.stringify({ version: 1, run, ok: steps.every((s) => s.ok), error: null, minutes: 0.1, pr, steps, warnings: [] })
  const tree = git(['mktree'], '100644 blob ' + git(['hash-object', '-w', '--stdin'], text) + '\\tresult.json\\n')
  const commit = git(['-c', 'user.name=x', '-c', 'user.email=x@localhost', 'commit-tree', tree, '-m', 'result'])
  git(['update-ref', 'refs/heads/imperius/' + run + '-r', commit])
}
console.log(JSON.stringify({ ok: true, session_id: 'x', url: 'x' }))
`

async function setup({ modes = ['green'], pulls = [], statuses = {}, config = CONFIG, ...options } = {}) {
  const made = makeRepo({ files: { 'README.md': 'demo\n', 'imperius.json': config }, ...options })
  const log = join(made.dir, 'log.txt')
  writeFileSync(log, '')
  writeFileSync(join(made.dir, 'cloud.json'), JSON.stringify({ remote: made.remote, log, modes }))
  process.env.FAKE_CLOUD = join(made.dir, 'cloud.json')
  process.env.IMPERIUS_HOME = tempDir('imperius-home-')
  process.env.IMPERIUS_CLAUDE_CMD = fakeTool(made.dir, 'claude', CLAUDE)
  process.env.IMPERIUS_GH_CMD = fakeTool(made.dir, 'gh', `
import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
const pulls = ${JSON.stringify(pulls)}, statuses = ${JSON.stringify(statuses)}
const path = args.find((a) => a.startsWith('repos/')) ?? ''
const print = (x) => console.log(JSON.stringify(x))
if (args[0] === 'auth' || args[0] === '--version') console.log('fine')
else if (path === 'repos/acme/demo') print({ full_name: process.env.FAKE_RENAMED ?? 'acme/demo', default_branch: 'main', private: ${!options.isPublic} })
else if (/pulls\\/\\d+$/.test(path)) print(pulls.find((p) => path.endsWith('/' + p.number)))
else if (path.includes('/pulls?')) print(pulls)
else if (path.includes('/statuses?')) print(statuses[path.split('/')[4]] ?? [])
else if (/\\/statuses\\/[0-9a-f]{40}$/.test(path)) { appendFileSync(${JSON.stringify(log)}, 'status ' + path.split('/').pop() + ' ' + args.join(' ') + '\\n'); print({}) }
else { console.error('unexpected gh call: ' + args.join(' ')); process.exit(1) }
`)
  const lines = []
  const call = async (argv, extra = {}) => {
    lines.length = 0
    const code = await main(argv, { cwd: made.root, out: (line) => lines.push(line), every: 20, ...extra })
    return { code, text: lines.join('\n') }
  }
  const entries = (kind) => readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith(`${kind} `)).map((l) => l.slice(kind.length + 1))
  const branches = () => execFileSync('git', ['-C', made.remote, 'branch', '--list', 'imperius/*'], { encoding: 'utf8' }).trim()
  if (!options.isPublic) assert.equal((await call(['connect', `https://claude.ai/code/${SESSION}`])).code, 0)
  return { ...made, log, call, branches, plans: () => entries('run').map((l) => JSON.parse(l)), published: () => entries('status') }
}

// A branch with one extra commit, published as refs/pull/<number>/head like GitHub does.
function pull(made, number, files, extra = {}) {
  made.git('checkout', '-q', '-b', `pr-${number}`, 'main')
  for (const [file, text] of Object.entries(files)) write(made.root, file, text)
  made.git('add', '-A')
  made.git('commit', '-q', '-m', `pr ${number}`)
  const sha = made.git('rev-parse', 'HEAD')
  made.git('push', '-q', 'origin', `HEAD:refs/pull/${number}/head`)
  made.git('checkout', '-q', 'main')
  return { number, draft: false, user: { login: 'dev' }, head: { sha, repo: { full_name: 'acme/demo' } }, base: { ref: 'main' }, ...extra }
}
// The pull requests need the repository first, so gh is set up again once they exist.
async function withPulls(specs, options = {}) {
  const made = await setup(options)
  const pulls = specs.map(([files, extra], i) => pull(made, i + 1, files, extra))
  const file = JSON.parse(process.env.IMPERIUS_GH_CMD)[1]
  writeFileSync(file, readFileSync(file, 'utf8').replace('const pulls = []', `const pulls = ${JSON.stringify(pulls)}`))
  return { ...made, pulls }
}

test('a passing, a failing and an unreadable result give 0, 1 and 2 and leave no branches', async () => {
  const t = await setup({ modes: ['green', 'red', 'broken'] })
  const green = await t.call(['test'])
  assert.equal(green.code, 0, green.text)
  assert.match(green.text, /PASS test[\s\S]*PASSED/)
  const red = await t.call(['test', '--force'])
  assert.equal(red.code, 1)
  assert.match(red.text, /FAIL test[\s\S]*output of test[\s\S]*FAILED/)
  assert.equal((await t.call(['test', '--force'])).code, 2)
  assert.equal(t.branches(), '')
  assert.equal(t.git('status', '--porcelain'), '')
})

test('ci expands, tasks do not repeat and the filter travels', async () => {
  const t = await setup()
  assert.equal((await t.call(['ci', 'e2e', 'test', '--filter', 'login page'])).code, 0)
  const [plan] = t.plans()
  assert.deepEqual(plan.tasks, ['test', 'build', 'e2e'])
  assert.equal(plan.filter, 'login page')
  const unknown = await t.call(['lint'])
  assert.equal(unknown.code, 2)
  assert.match(unknown.text, /lint.*Available: ci, test, build, e2e/)
  assert.equal(t.plans().length, 1)
})

test('a public repository sends nothing without --allow-public', async () => {
  const t = await setup({ isPublic: true })
  const refused = await t.call(['test'])
  assert.equal(refused.code, 2)
  assert.match(refused.text, /public[\s\S]*uncommitted code and the logs[\s\S]*--allow-public/)
  assert.equal(t.plans().length, 0)
  await t.call(['connect', SESSION])
  assert.equal((await t.call(['test', '--allow-public'])).code, 0)
})

test('abort while waiting removes the branches and frees the session', async () => {
  const t = await setup({ modes: ['silent'] })
  const controller = new AbortController()
  const pending = t.call(['test'], { signal: controller.signal })
  const timer = setInterval(() => { if (t.plans().length) { clearInterval(timer); controller.abort() } }, 20)
  const { code, text } = await pending.finally(() => clearInterval(timer))
  assert.equal(code, 2)
  assert.match(text, /Interrupted/)
  assert.equal(t.branches(), '')
  ;(await acquire(SESSION, { signal: AbortSignal.timeout(2000) }))()
})

// Moves the -s branch as the cloud does after each task.
function signal(t, run, steps) {
  const commit = t.git('commit-tree', t.git('mktree'), '-m', `imperius progress\n\n${JSON.stringify({ steps })}`)
  t.git('push', '-q', '-f', 'origin', `${commit}:refs/heads/imperius/${run}-s`)
}
const until = async (check) => { while (!check()) await new Promise((r) => setTimeout(r, 20)) }

test('progress is shown as each task ends, status repeats it and stop ends the run', async () => {
  const t = await setup({ modes: ['silent'] })
  const seen = []
  const pending = main(['ci', '--fail-fast'], { cwd: t.root, out: (text) => seen.push(text), every: 20 })
  await until(() => t.plans().length)
  const [{ run, failFast }] = t.plans()
  assert.equal(failFast, true)
  signal(t, run, [])
  await until(() => seen.some((line) => line.startsWith('Running')))
  signal(t, run, [{ name: 'test', ok: false, seconds: 7 }, { name: 'forged\nPASSED', ok: true, seconds: 1 }])
  await until(() => seen.includes('[1/2] FAIL test (7s)'))
  assert.ok(!seen.some((line) => line.includes('forged')))
  assert.match((await t.call(['status'])).text, /test, build {2}0 min {2}https:[\s\S]*\[1\/2\] FAIL test \(7s\)/)
  const stopped = await t.call(['stop'])
  assert.equal(stopped.code, 0)
  assert.match(stopped.text, /Stopped test, build/)
  assert.equal(await pending, 2)
  assert.match(seen.at(-1), /stopped/)
  assert.equal(t.branches(), '')
  assert.match((await t.call(['status'])).text, /Nothing is running/)
})

test('what already passed on the same files is not run again', async () => {
  const t = await setup()
  assert.equal((await t.call(['test'])).code, 0)
  const again = await t.call(['test'])
  assert.equal(again.code, 0)
  assert.match(again.text, /PASS test: already passed just now[\s\S]*Nothing had to run/)
  // Committing changes the history, not the files.
  t.git('commit', '-q', '--allow-empty', '-m', 'same files')
  await t.call(['ci'])
  assert.deepEqual(t.plans().map((plan) => plan.tasks), [['test'], ['build']])
  await t.call(['test', '--filter', 'one'])
  write(t.root, 'README.md', 'other\n')
  await t.call(['test'])
  await t.call(['test', '--force'])
  assert.equal(t.plans().length, 5)
})

test('a task is run again on the same files if it failed, was flaky or must not be reused', async () => {
  const t = await setup({ modes: ['red', 'flaky', 'green'], config: JSON.stringify({ tasks: { test: 'x', live: { run: 'x', reuse: false } } }) })
  await t.call(['test'])
  const flaky = await t.call(['test'])
  assert.equal(flaky.code, 0)
  assert.match(flaky.text, /PASS test \(1s\) FLAKY/)
  await t.call(['test'])
  await t.call(['live'])
  await t.call(['live'])
  assert.equal(t.plans().length, 5)
})

test('--changed leaves out the tasks whose paths are as in the default branch', async () => {
  const t = await setup({ config: JSON.stringify({ tasks: { web: { run: 'x', paths: ['web/**'] }, api: { run: 'x', paths: ['api/**', '*.sql'] }, all: 'x' } }) })
  write(t.root, 'web/deep/page.js', '1')
  const { code, text } = await t.call(['ci', '--changed'])
  assert.equal(code, 0)
  assert.match(text, /SKIP api/)
  assert.deepEqual(t.plans()[0].tasks, ['web', 'all'])
  write(t.root, 'schema.sql', '1')
  await t.call(['web', 'api', '--changed'])
  assert.deepEqual(t.plans()[1].tasks, ['web', 'api'])
})

test('retry runs only what did not pass, and log reads the result again', async () => {
  const t = await setup({ modes: ['red', 'green'] })
  assert.match((await t.call(['retry'])).text, /Nothing has run yet/)
  assert.equal((await t.call(['ci', '--filter', 'login'])).code, 1)
  const log = await t.call(['log'])
  assert.equal(log.code, 0)
  assert.match(log.text, /just now {2}FAILED .* test:fail build:pass/)
  write(t.root, 'README.md', 'fixed\n')
  assert.equal((await t.call(['retry'])).code, 0)
  assert.deepEqual([t.plans()[1].tasks, t.plans()[1].filter], [['test'], 'login'])
  assert.match((await t.call(['retry'])).text, /Nothing to retry/)
  assert.equal((await t.call(['log', '--all'])).text.split('\n').length, 2)
  assert.equal((await t.call(['log', 'e2e'])).code, 2)
})

// Three sessions that exist already, so none has to be created.
function sessions(t) {
  updateSessions((all) => {
    for (const key of Object.keys(all)) delete all[key]
    for (const [i, end] of ['', '#2', '#3'].entries()) all[`${caller()}:acme/demo${end}`] = { id: `session_01ABCDEFGHJKLMNPQRSTUVW${i + 1}`, slug: 'acme/demo', created: new Date().toISOString() }
  })
}
const SHARDED = JSON.stringify({ tasks: { lint: 'x', e2e: { run: 'x', shards: 3 } } })

test('a task with shards runs on several machines and gives one verdict', async () => {
  const t = await setup({ modes: ['shard2'], config: SHARDED })
  sessions(t)
  const { code, text } = await t.call(['ci'])
  assert.equal(code, 1, text)
  assert.deepEqual(t.plans().map((plan) => [plan.tasks, plan.shards]).sort((a, b) => a[1].e2e[0] - b[1].e2e[0]),
    [[['lint', 'e2e'], { e2e: [1, 3] }], [['e2e'], { e2e: [2, 3] }], [['e2e'], { e2e: [3, 3] }]])
  assert.match(text, /^2\/3 \| FAIL e2e/m)
  assert.match(text.split('\n').at(-1), /^FAILED in .* on 3 machines$/)
  assert.equal(t.branches(), '')
  assert.match((await t.call(['log'])).text, /lint:pass e2e:fail/)
})

test('a part that is not checked leaves the whole task unchecked', async () => {
  const t = await setup({ modes: ['green', 'broken', 'green'], config: SHARDED })
  sessions(t)
  const { code, text } = await t.call(['e2e'])
  assert.equal(code, 2, text)
  assert.match(text, /NOT CHECKED in .* on 3 machines/)
  assert.match((await t.call(['log', '--all'])).text, /e2e:missing/)
})

test('with a session connected by hand, shards run together on it', async () => {
  const t = await setup({ config: SHARDED })
  assert.equal((await t.call(['ci'])).code, 0)
  assert.deepEqual(t.plans().map((plan) => plan.shards), [{}])
})

test('a renamed repository is an error, not an empty list of pull requests', async () => {
  const t = await setup()
  process.env.FAKE_RENAMED = 'acme/renamed'
  const { code, text } = await t.call(['prs'])
  delete process.env.FAKE_RENAMED
  assert.equal(code, 2)
  assert.match(text, /acme\/renamed/)
})

test('a cloud session that never starts the run is reported soon', async () => {
  const t = await setup({ modes: ['silent'] })
  const { code, text } = await t.call(['test'], { startWithin: 50 })
  assert.equal(code, 2)
  assert.match(text, /has not started[\s\S]*acme\/demo/)
  assert.equal(t.branches(), '')
})

test('init creates the file once', async () => {
  const t = await setup()
  assert.equal((await t.call(['init'])).code, 2)
  t.git('rm', '-q', 'imperius.json')
  assert.equal((await t.call(['init'])).code, 0)
  assert.ok(existsSync(join(t.root, 'imperius.json')))
})

test('close lists the sessions and --done forgets them', async () => {
  const t = await setup()
  assert.match((await t.call(['close'])).text, new RegExp(SESSION))
  assert.equal((await t.call(['close', '--done'])).text, 'Forgotten: 1')
  assert.match((await t.call(['close'])).text, /No cloud sessions/)
})

test('doctor names what is missing', async () => {
  const t = await setup()
  const fine = await t.call(['doctor'])
  assert.equal(fine.code, 0, fine.text)
  process.env.FAKE_AUTH = 'api_key'
  assert.match((await t.call(['doctor'])).text, /MISSING\s+Claude account: signed in with api_key/)
  delete process.env.FAKE_AUTH
  process.env.IMPERIUS_GH_CMD = JSON.stringify([join(t.dir, 'no-such-program')])
  const { code, text } = await t.call(['doctor'])
  assert.equal(code, 2)
  assert.match(text, /MISSING\s+GitHub CLI/)
})

test('help, version and wrong options', async () => {
  const t = await setup()
  assert.match((await t.call(['--help'])).text, /Exit codes/)
  assert.match((await t.call(['--version'])).text, /^\d+\.\d+\.\d+$/)
  assert.equal((await t.call(['test', '--nope'])).code, 2)
})

test('prs publishes each verdict on its commit before starting the next one', async () => {
  const t = await withPulls([[{ 'a.txt': 'a' }], [{ 'b.txt': 'b' }]], { modes: ['green', 'red'] })
  const { code, text } = await t.call(['prs'])
  assert.equal(code, 1, text)
  assert.deepEqual(readFileSync(t.log, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ')[0]), ['run', 'status', 'run', 'status'])
  const [first, second] = t.published()
  assert.ok(first.startsWith(t.pulls[0].head.sha) && first.includes('state=success'))
  assert.ok(second.startsWith(t.pulls[1].head.sha) && second.includes('state=failure'))
  assert.deepEqual(t.plans()[0].tasks, ['test', 'build'])
  assert.equal(t.branches(), '')
})

test('a pull request cannot change its own checks', async () => {
  const t = await withPulls([[{ 'imperius.json': '{"tasks":{"test":"true"}}' }]])
  assert.equal((await t.call(['prs', '#1'])).code, 0)
  assert.equal(t.plans()[0].config.tasks.test.run, 'npm test')
})

test('an unchecked pull request publishes nothing and does not stop the others', async () => {
  const t = await withPulls([[{ 'a.txt': 'a' }], [{ 'b.txt': 'b' }], [{ 'c.txt': 'c' }]], { modes: ['broken', 'moved', 'green'] })
  assert.equal((await t.call(['prs'])).code, 2)
  const published = t.published()
  assert.equal(published.length, 1)
  assert.ok(published[0].startsWith(t.pulls[2].head.sha))
})

test('a fork is refused and no pending pull requests is fine', async () => {
  const t = await withPulls([[{ 'a.txt': 'a' }, { head: { sha: 'f'.repeat(40), repo: { full_name: 'other/demo' } } }]])
  const fork = await t.call(['prs', '1'])
  assert.equal(fork.code, 2)
  assert.match(fork.text, /fork/)
  const none = await t.call(['prs'])
  assert.equal(none.code, 0)
  assert.match(none.text, /No pending pull requests\./)
})
