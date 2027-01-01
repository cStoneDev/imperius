import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { main } from '../src/cli.mjs'
import { threadOf } from '../src/codex.mjs'
import { codexOrder, connect, connectedMachine, connectedThread } from '../src/session.mjs'
import { fakeTool, makeRepo, tempDir, write } from './helpers.mjs'

const linux = { skip: process.platform !== 'linux' && 'the cloud machine runs Linux' }
const ID = '0199a213-81c0-7800-8aa1-bbab2a035a53'
const repo = { slug: 'acme/demo', root: '.' }

// Plays the task: notes what it is called with and runs the order in its own clone.
const CODEX = `
import { execSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('codex-cli 0.180.0'); process.exit() }
if (args[0] === 'login') process.exit(process.env.FAKE_LOGGED_OUT ? 1 : 0)
const input = readFileSync(0, 'utf8')
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, input }) + '\\n')
console.log(JSON.stringify({ type: 'thread.started', thread_id: '${ID}' }))
if (process.env.FAKE_MODE === 'refused') { console.error('Error: conversation not found'); process.exit(1) }
if (process.env.FAKE_MODE === 'busy' && readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\\n').length === 1) { console.error('Error: remote thread already has an active turn'); process.exit(1) }
console.log(JSON.stringify({ type: 'turn.started' }))
if (process.env.FAKE_CLONE) execSync(input.slice(input.indexOf('git fetch')), { cwd: process.env.FAKE_CLONE, shell: 'bash', env: { ...process.env, HOME: process.env.FAKE_MACHINE } })
// It loses the connection: the run must not depend on it.
console.error('Error: app-server stream disconnected')
process.exit(1)
`

beforeEach(() => {
  const dir = tempDir()
  process.env.IMPERIUS_HOME = join(dir, 'home')
  process.env.FAKE_LOG = join(dir, 'log')
  process.env.FAKE_MACHINE = tempDir('imperius-machine-')
  process.env.IMPERIUS_CODEX_CMD = fakeTool(dir, 'codex', CODEX)
  process.env.IMPERIUS_CLAUDE_CMD = fakeTool(dir, 'claude', "throw new Error('Claude must not be used')")
  for (const name of ['FAKE_MODE', 'FAKE_CLONE', 'FAKE_LOGGED_OUT']) delete process.env[name]
})

const sent = () => (existsSync(process.env.FAKE_LOG) ? readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').map(JSON.parse) : [])

function setup(options) {
  const made = makeRepo({ files: { 'README.md': 'demo\n', 'imperius.json': JSON.stringify({ tasks: { test: 'grep -q edited README.md' } }) }, ...options })
  process.env.IMPERIUS_GH_CMD = made.gh
  const call = async (argv, extra) => {
    const lines = []
    const code = await main(argv, { cwd: made.root, out: (line) => lines.push(line), every: 50, ...extra })
    return { code, text: lines.join('\n') }
  }
  return { ...made, call }
}

test('a Codex task is known by its id or by a link that has it', () => {
  for (const text of [`codex:${ID}`, `codex:https://chatgpt.com/codex/tasks/${ID}?x=1`, `codex:${ID.toUpperCase()}`]) assert.equal(threadOf(text), ID)
  for (const text of [ID, 'codex:', 'codex:abc', `ssh:${ID}`, undefined]) assert.equal(threadOf(text), null)
})

test('a Codex task, a machine and a Claude session replace each other', () => {
  connect(repo, 'ssh:codex-demo')
  assert.equal(connect(repo, `codex:${ID}`), `codex:${ID}`)
  assert.equal(connectedThread(repo), ID)
  assert.equal(connectedMachine(repo), null)
  connect(repo, 'session_01AbCdEfGhIjKlMnOpQrStUv')
  assert.equal(connectedThread(repo), null)
})

test('the order for Codex is one line that ends with the command', () => {
  const text = codexOrder(repo, 'aaaaaaaa-b1')
  assert.doesNotMatch(text, /[\r\n]|7200000/)
  assert.match(text, /twice.*last line: git fetch -q origin imperius\/aaaaaaaa-b1 && .* aaaaaaaa-b1$/)
})

test('a run in a Codex task survives a lost connection', linux, async () => {
  const t = setup()
  process.env.FAKE_CLONE = join(t.dir, 'cloud')
  execFileSync('git', ['clone', '-q', t.remote, process.env.FAKE_CLONE])
  assert.equal((await t.call(['connect', `codex:${ID}`])).code, 0)
  write(t.root, 'README.md', 'edited, not committed\n')
  const { code, text } = await t.call(['test'])
  assert.equal(code, 0, text)
  assert.match(text, new RegExp(`Running test in codex:${ID}[\\s\\S]*PASSED`))
  assert.deepEqual(sent()[0].args, ['exec', 'resume', '--cloud', '--skip-git-repo-check', '--json', ID, '-'])
  assert.equal(execFileSync('git', ['-C', t.remote, 'branch', '--list', 'imperius/*'], { encoding: 'utf8' }), '')
})

test('an order that Codex refuses is an error and leaves no branches', async () => {
  const t = setup()
  process.env.FAKE_MODE = 'refused'
  await t.call(['connect', `codex:${ID}`])
  const { code, text } = await t.call(['test'])
  assert.equal(code, 2)
  assert.match(text, /conversation not found/)
  assert.equal(sent().length, 1)
  assert.equal(execFileSync('git', ['-C', t.remote, 'branch', '--list', 'imperius/*'], { encoding: 'utf8' }), '')
})

test('a task still closing its last turn gets the order again, and one that never starts is explained', async () => {
  const t = setup()
  process.env.FAKE_MODE = 'busy'
  await t.call(['connect', `codex:${ID}`])
  const { code, text } = await t.call(['test'], { startWithin: 300 })
  assert.equal(code, 2)
  assert.equal(sent().length, 2)
  assert.match(text, /create it on the web/)
})

test('without signing in to Codex the task is not connected', async () => {
  const t = setup()
  process.env.FAKE_LOGGED_OUT = '1'
  const { code, text } = await t.call(['connect', `codex:${ID}`])
  assert.equal(code, 2)
  assert.match(text, /codex login/)
  assert.equal(connectedThread(repo), null)
})
