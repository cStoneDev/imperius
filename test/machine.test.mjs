import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { main } from '../src/cli.mjs'
import { machineName } from '../src/machine.mjs'
import { connect, connectedMachine } from '../src/session.mjs'
import { fakeTool, makeRepo, tempDir, write } from './helpers.mjs'

const linux = { skip: process.platform !== 'linux' && 'the machine runs Linux' }
// With IMPERIUS_TEST_SSH, `codex-demo` is a real server whose user is this one.
const real = Boolean(process.env.IMPERIUS_TEST_SSH)
const repo = { slug: 'acme/demo', root: '.' }

// Stands in for ssh: runs the command here, in the home folder of the other machine.
const SSH = `
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
while (args[0].startsWith('-')) args.splice(0, args[0] === '-o' ? 2 : 1)
const [host, ...command] = args
appendFileSync(process.env.FAKE_SSH_LOG, host + '\\n')
if (host !== 'codex-demo') { console.error('Could not resolve that name'); process.exit(255) }
const home = process.env.FAKE_SSH_HOME
process.exit(spawnSync('bash', ['-c', command.join(' ')], { cwd: home, env: { ...process.env, HOME: home }, stdio: 'inherit' }).status)
`

beforeEach(() => {
  const dir = tempDir()
  process.env.IMPERIUS_HOME = join(dir, 'home')
  process.env.FAKE_SSH_HOME = real ? homedir() : tempDir('imperius-machine-')
  process.env.FAKE_SSH_LOG = join(dir, 'ssh.log')
  if (!real) process.env.IMPERIUS_SSH_CMD = fakeTool(dir, 'ssh', SSH)
  process.env.IMPERIUS_CLAUDE_CMD = fakeTool(dir, 'claude', "throw new Error('Claude must not be used')")
})

async function setup(config, options) {
  const made = makeRepo({ files: { 'README.md': 'demo\n', 'imperius.json': JSON.stringify(config) }, ...options })
  process.env.IMPERIUS_GH_CMD = made.gh
  const call = async (...argv) => {
    const lines = []
    const code = await main(argv, { cwd: made.root, out: (line) => lines.push(line), every: 50 })
    return { code, text: lines.join('\n') }
  }
  return { ...made, call }
}

test('only ssh: and a plain name is a machine', () => {
  assert.equal(machineName('ssh:codex-demo'), 'codex-demo')
  for (const text of ['codex-demo', 'ssh:', 'ssh:-oProxyCommand=x', 'ssh:a b', 'ssh:a;b', 'ssh:a/b', "ssh:a'b", undefined]) assert.equal(machineName(text), null, text)
})

test('connecting a Claude session replaces the machine', () => {
  connect(repo, 'ssh:codex-demo')
  assert.equal(connectedMachine(repo), 'codex-demo')
  connect(repo, 'session_01AbCdEfGhIjKlMnOpQrStUv')
  assert.equal(connectedMachine(repo), null)
})

test('a run on a machine sends nothing to GitHub and brings the result back', linux, async () => {
  const t = await setup({ tasks: { test: 'grep -q edited README.md && mkdir -p out && echo hi > out/a.txt', bad: 'exit 3' }, artifacts: ['out'] }, { isPublic: true })
  const before = execFileSync('git', ['-C', t.remote, 'for-each-ref'], { encoding: 'utf8' })
  assert.equal((await t.call('connect', 'ssh:codex-demo')).code, 0)
  write(t.root, 'README.md', 'edited, not committed\n')
  const green = await t.call('test')
  assert.equal(green.code, 0, green.text)
  assert.match(green.text, /Running test in ssh:codex-demo[\s\S]*PASS test[\s\S]*PASSED/)
  const details = /^Details: (.+)$/m.exec(green.text)[1]
  assert.equal(readFileSync(join(details, 'artifacts', 'out', 'a.txt'), 'utf8'), 'hi\n')
  assert.equal((await t.call('bad')).code, 1)
  assert.equal(execFileSync('git', ['-C', t.remote, 'for-each-ref'], { encoding: 'utf8' }), before)
  const [bare] = readdirSync(join(process.env.FAKE_SSH_HOME, '.imperius', 'remotes'))
  assert.equal(execFileSync('git', ['-C', join(process.env.FAKE_SSH_HOME, '.imperius', 'remotes', bare), 'for-each-ref'], { encoding: 'utf8' }), '')
})

test('a machine that does not answer is an error and is not connected', async () => {
  const t = await setup({ tasks: { test: 'true' } })
  const { code, text } = await t.call('connect', 'ssh:other')
  assert.equal(code, 2)
  assert.match(text, /Could not resolve that name[\s\S]*ssh other/)
  assert.ok(existsSync(process.env.FAKE_SSH_LOG))
  assert.equal(connectedMachine(repo), null)
})
