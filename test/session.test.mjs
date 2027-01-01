import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { connect, dispatch, firstPrompt, forget, launchSystem, listSessions, order, parseSessionId } from '../src/session.mjs'
import { acquire, readSessions } from '../src/state.mjs'
import { UserError } from '../src/exec.mjs'
import { fakeTool, tempDir } from './helpers.mjs'

const OWN = 'session_01OwnAAAAAAAAAAAAAAAAAAA'
const LINKED = 'session_01LinkBBBBBBBBBBBBBBBBBB'
const NEW = 'session_01NewCCCCCCCCCCCCCCCCCCC'
const NEWER = 'session_01NewDDDDDDDDDDDDDDDDDDD'
const repo = { root: '.', owner: 'acme', name: 'demo', slug: 'acme/demo', defaultBranch: 'main', isPublic: false }
const RUN = 'abcd1234-m0abc123'
const STATE = pathToFileURL(join(import.meta.dirname, '..', 'src', 'state.mjs')).href

let dir
// A `claude` that answers `-p --cloud` like the real one, and can stand in for session creation.
const FAKE = `
import { appendFileSync, writeFileSync, readFileSync } from 'node:fs'
const args = process.argv.slice(2)
const env = process.env
if (args[0] === '-p') {
  const id = args[2]
  appendFileSync(env.FAKE_LOG, JSON.stringify({ args, input: readFileSync(0, 'utf8') }) + '\\n')
  if ((env.FAKE_DEAD || '').includes(id)) { console.log(JSON.stringify({ ok: false, session_id: id, error: 'gone' })); process.exit(1) }
  if ((env.FAKE_NET || '').includes(id)) { console.error('fetch failed: Recv failure'); process.exit(1) }
  console.log(JSON.stringify({ ok: true, session_id: id, url: 'https://claude.ai/code/' + id }))
} else {
  writeFileSync(env.FAKE_LOG + '.create', JSON.stringify({ args, pid: process.pid, cwd: process.cwd(), tty: process.stdout.isTTY === true }))
  if (env.FAKE_TRUST) { console.log('Do you trust the files in this folder?'); setInterval(() => {}, 1000) }
  else console.log('\\x1b[32mCreated\\x1b[0m https://claude.ai/code/${NEW}?m=0')
}
`

beforeEach(() => {
  dir = tempDir()
  process.env.IMPERIUS_HOME = join(dir, 'home with space')
  process.env.IMPERIUS_CLAUDE_CMD = fakeTool(dir, 'claude', FAKE)
  process.env.FAKE_LOG = join(dir, 'log')
  process.env.CLAUDE_CODE_SESSION_ID = 'local-1'
  delete process.env.CODEX_THREAD_ID
  delete process.env.OPENCODE_SESSION_ID
  delete process.env.FAKE_DEAD
  delete process.env.FAKE_NET
  delete process.env.FAKE_TRUST
})

const sent = () => (existsSync(process.env.FAKE_LOG) ? readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').map(JSON.parse) : [])
const launcher = (id = NEW, calls = []) => async (job) => { calls.push(job); return `Created https://claude.ai/code/${id}?m=0\n` }
const createDir = () => dir
const go = async (options = {}) => {
  const result = await dispatch(repo, RUN, { createDir, launch: launcher(), ...options })
  result.release()
  return result.id
}
const ids = () => Object.fromEntries(Object.entries(readSessions()).map(([k, s]) => [k, s.id]))

test('parseSessionId reads ids, links and terminal output', () => {
  assert.equal(parseSessionId(OWN), OWN)
  assert.equal(parseSessionId('cse_01AbCdEfGhIjKlMnOpQrStUv'), 'cse_01AbCdEfGhIjKlMnOpQrStUv')
  assert.equal(parseSessionId(`https://claude.ai/code/${OWN}?m=0`), OWN)
  assert.equal(parseSessionId(`\x1b[2mView:\x1b[0m \x1b]8;;x\x07https://claude.ai/code/\x1b[36m${OWN}\x1b[39m\r\nResume with: claude`), OWN)
  assert.equal(parseSessionId(`https://claude.ai/code/${OWN.slice(0, 15)}\r\n  ${OWN.slice(15)}\r\nResume`), OWN)
  assert.equal(parseSessionId(`https://claude.ai/code/sess\n${OWN.slice(4)}?m=0`), OWN)
  assert.equal(parseSessionId(`${OWN}\nResume`), OWN)
})

test('parseSessionId returns null for ordinary text', () => {
  for (const text of ['', 'hello world', 'session_ended', 'the session_id is missing', undefined]) assert.equal(parseSessionId(text), null)
})

test('prompts are one line without double quotes', () => {
  for (const text of [order(repo, RUN), firstPrompt(repo, RUN)]) assert.doesNotMatch(text, /["\r\n]|trust/i)
})

test('order fetches the run branch and starts the runner', () => {
  const text = order(repo, RUN)
  for (const part of [`git fetch -q origin imperius/${RUN}`, `/tmp/imperius-${RUN}.mjs`, '7200000']) assert.ok(text.includes(part), part)
  assert.ok(text.endsWith(`node /tmp/imperius-${RUN}.mjs ${RUN}`))
  assert.ok(firstPrompt(repo, RUN).endsWith(text))
})

test('order rejects values that are not safe to run', () => {
  assert.ok(!order({ ...repo, name: 'a;rm' }, RUN).includes('a;rm'))
  assert.throws(() => order(repo, 'x && y'), UserError)
})

test('a new session is created, saved and reused', async () => {
  const calls = []
  assert.equal(await go({ launch: launcher(NEW, calls) }), NEW)
  assert.equal(calls[0].cwd, dir)
  assert.equal(calls[0].prompt, firstPrompt(repo, RUN))
  assert.equal(sent().length, 0)
  assert.equal(await go({ launch: () => assert.fail('must not create') }), NEW)
  assert.deepEqual(sent()[0].args, ['-p', '--cloud', NEW, '--output-format', 'json'])
  assert.equal(sent()[0].input, order(repo, RUN))
})

test('dispatch tries own, connected and new, forgetting the ones that are gone', async () => {
  await go({ launch: launcher(OWN) })
  connect(repo, `https://claude.ai/code/${LINKED}`)
  assert.equal(await go(), OWN)
  process.env.FAKE_DEAD = OWN
  assert.equal(await go(), LINKED)
  assert.deepEqual(ids(), { 'connected:acme/demo': LINKED })
  process.env.FAKE_DEAD = LINKED
  assert.equal(await go(), NEW)
  assert.deepEqual(ids(), { 'local-1:acme/demo': NEW })
  assert.deepEqual(sent().map((c) => c.args[2]), [OWN, OWN, LINKED, LINKED])
})

test('a send that may have arrived is an error and keeps the session', async () => {
  await go({ launch: launcher(OWN) })
  process.env.FAKE_NET = OWN
  await assert.rejects(go({ launch: () => assert.fail('must not create') }), (error) => error instanceof UserError && error.message.includes(OWN))
  assert.deepEqual(ids(), { 'local-1:acme/demo': OWN })
  delete process.env.FAKE_NET
  assert.equal(await go(), OWN)
})

test('each local session gets its own cloud session, terminal without one', async () => {
  await go({ launch: launcher(NEW) })
  process.env.CLAUDE_CODE_SESSION_ID = 'local-2'
  await go({ launch: launcher(NEWER) })
  delete process.env.CLAUDE_CODE_SESSION_ID
  await go({ launch: launcher(OWN) })
  assert.deepEqual(ids(), { 'local-1:acme/demo': NEW, 'local-2:acme/demo': NEWER, 'terminal:acme/demo': OWN })
})

test('a Codex or OpenCode conversation gets its own cloud session', async () => {
  delete process.env.CLAUDE_CODE_SESSION_ID
  process.env.OPENCODE_SESSION_ID = 'open-1'
  await go({ launch: launcher(NEW) })
  delete process.env.OPENCODE_SESSION_ID
  process.env.CODEX_THREAD_ID = 'codex-1'
  await go({ launch: launcher(NEWER) })
  assert.deepEqual(ids(), { 'open-1:acme/demo': NEW, 'codex-1:acme/demo': NEWER })
  assert.deepEqual(listSessions({ repo }).map((s) => s.id), [NEWER])
})

test('listSessions and forget', async () => {
  await go({ launch: launcher(NEW) })
  connect(repo, LINKED)
  const mine = listSessions({ repo })
  assert.deepEqual(mine.map((s) => [s.id, s.url]), [NEW, LINKED].map((id) => [id, `https://claude.ai/code/${id}`]))
  assert.equal(listSessions({ all: true }).length, 2)
  assert.equal(listSessions({ all: true, repo: { slug: 'acme/other' } }).length, 0)
  forget(mine.map((s) => s.key))
  assert.deepEqual(ids(), {})
  assert.throws(() => connect(repo, 'not a link'), UserError)
})

test('two dispatches create a single session and take turns', async () => {
  const calls = []
  const launch = launcher(NEW, calls)
  const first = await dispatch(repo, RUN, { createDir, launch })
  let second
  const pending = dispatch(repo, RUN, { createDir, launch }).then((r) => { second = r })
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(second, undefined)
  assert.equal(sent().length, 0)
  first.release()
  await pending
  second.release()
  assert.equal(second.id, NEW)
  assert.equal(calls.length, 1)
})

test('with parallel, a busy session is not waited for, up to three', async () => {
  const ids = [NEW, NEWER, 'session_01NewEEEEEEEEEEEEEEEEEEE']
  const runs = []
  for (const id of ids) runs.push(await dispatch(repo, RUN, { createDir, launch: launcher(id, []), parallel: true }))
  assert.deepEqual(runs.map((run) => run.id), ids)
  let fourth
  const pending = dispatch(repo, RUN, { createDir, launch: () => assert.fail('must not create'), parallel: true }).then((r) => { fourth = r })
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(fourth, undefined)
  runs[0].release()
  await pending
  assert.equal(fourth.id, NEW)
  fourth.release()
  runs[2].release()
  // A free one is used again instead of creating more.
  const again = await dispatch(repo, RUN, { createDir, launch: () => assert.fail('must not create'), parallel: true })
  assert.equal(again.id, NEW)
  again.release()
  runs[1].release()
  assert.equal(listSessions({ repo }).length, 3)
})

test('second acquire waits for the first', async () => {
  const release = await acquire('k', { poll: 5 })
  let got = false
  const second = acquire('k', { poll: 5 }).then((r) => { got = true; return r })
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(got, false)
  release()
  ;(await second)()
  assert.equal(got, true)
})

test('acquire stops waiting when aborted', async () => {
  const release = await acquire('k')
  await assert.rejects(acquire('k', { poll: 5, signal: AbortSignal.timeout(30) }), { name: 'TimeoutError' })
  release()
})

const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid

test('a lock older than any run is free even if its pid is in use', async () => {
  const locks = join(process.env.IMPERIUS_HOME, 'locks', 'old')
  mkdirSync(locks, { recursive: true })
  writeFileSync(join(locks, '1'), String(process.ppid))
  const past = new Date(Date.now() - 4 * 3600000)
  utimesSync(join(locks, '1'), past, past)
  ;(await acquire('old', { signal: AbortSignal.timeout(2000), poll: 10 }))()
})

test('a lock left by a dead process is recovered by one process at a time', async () => {
  const locks = join(process.env.IMPERIUS_HOME, 'locks', 'k')
  mkdirSync(locks, { recursive: true })
  writeFileSync(join(locks, '1'), String(deadPid()))
  const trace = join(dir, 'trace')
  const child = `
import { appendFileSync } from 'node:fs'
import { acquire } from ${JSON.stringify(STATE)}
const release = await acquire('k', { poll: 2 })
appendFileSync(process.argv[1], 'in\\n')
await new Promise((r) => setTimeout(r, 30))
appendFileSync(process.argv[1], 'out\\n')
release()
`
  const codes = await Promise.all(Array.from({ length: 5 }, () => new Promise((resolve) => {
    spawn(process.execPath, ['--input-type=module', '-e', child, trace], { stdio: 'inherit' }).on('close', resolve)
  })))
  assert.deepEqual(codes, [0, 0, 0, 0, 0])
  assert.equal(readFileSync(trace, 'utf8'), 'in\nout\n'.repeat(5))
  assert.equal(readdirSync(locks).length, 1)
})

test('concurrent writers do not lose sessions', async () => {
  const child = `
import { updateSessions } from ${JSON.stringify(STATE)}
for (let i = 0; i < 5; i++) updateSessions((all) => { all[process.argv[1] + i] = { id: 'x' } })
`
  await Promise.all(['a', 'b', 'c', 'd'].map((name) => new Promise((resolve) => {
    spawn(process.execPath, ['--input-type=module', '-e', child, name], { stdio: 'inherit' }).on('close', resolve)
  })))
  assert.equal(Object.keys(readSessions()).length, 20)
})

test('creation failure explains the manual way', async () => {
  const where = join(dir, 'clean tree')
  await assert.rejects(dispatch(repo, RUN, { createDir: () => where, launch: async () => 'Error: something odd\n' }), (error) => {
    assert.ok(error instanceof UserError)
    for (const part of ['claude --model sonnet --effort low --cloud "', where, 'imperius connect <link>', 'something odd']) assert.ok(error.message.includes(part), part)
    assert.doesNotMatch(error.message, /trust/i)
    return true
  })
  await assert.rejects(go({ launch: async () => 'Do you trust the files in this folder?' }), /[Tt]rust/)
  assert.deepEqual(ids(), {})
  assert.equal(await go(), NEW, 'the lock was released')
})

const created = () => JSON.parse(readFileSync(process.env.FAKE_LOG + '.create', 'utf8'))
const alive = (pid) => {
  try { process.kill(pid, 0) } catch { return false }
  // A dead process that nobody has collected yet still answers to signal 0 on Linux.
  try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')) } catch { return process.platform !== 'linux' }
}

test('the system launcher runs claude in a terminal and returns its output', async () => {
  const prompt = firstPrompt(repo, RUN)
  const cwd = join(dir, 'work tree')
  mkdirSync(cwd)
  const text = await launchSystem({ cwd, prompt, timeout: 60000 })
  assert.equal(parseSessionId(text), NEW)
  const call = created()
  assert.deepEqual(call.args, ['--model', 'sonnet', '--effort', 'low', '--cloud', prompt])
  assert.equal(call.tty, true)
  assert.match(call.cwd, /work tree$/)
})

test('the system launcher closes what it opened when time runs out', async () => {
  process.env.FAKE_TRUST = '1'
  const text = await launchSystem({ cwd: dir, prompt: 'hello', timeout: 8000 })
  assert.match(text, /trust/)
  assert.equal(alive(created().pid), false)
})
