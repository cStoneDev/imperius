import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { UserError } from '../src/exec.mjs'
import { collect, download, exitCode, summarize, waitFor } from '../src/results.mjs'
import { makeRepo, tempDir, write } from './helpers.mjs'

const RUN = 'abcd1234-m0abcde'
const good = { version: 1, run: RUN, ok: true, error: null, minutes: 1, pr: null, steps: [{ name: 'test', ok: true, seconds: 3, timedOut: false, tail: '' }], warnings: [] }

process.env.IMPERIUS_HOME = join(tempDir(), 'home with spaces')

function setup() {
  const made = makeRepo({ folder: 'my demo' })
  return { ...made, repo: { root: made.root, slug: 'acme/demo' } }
}

// Pushes imperius/<RUN>-r with exactly these entries, without touching the working copy.
function publishBranch({ root }, entries) {
  const call = (args, input) => execFileSync('git', args, { cwd: root, input, encoding: 'utf8', stdio: 'pipe' }).trim()
  const build = (node) => call(['mktree'], Object.entries(node).map(([name, value]) => {
    if (value.mode) return `${value.mode} blob ${call(['hash-object', '-w', '--stdin'], value.text)}\t${name}\n`
    if (typeof value === 'string') return `100644 blob ${call(['hash-object', '-w', '--stdin'], value)}\t${name}\n`
    return `040000 tree ${build(value)}\t${name}\n`
  }).join(''))
  const commit = call(['commit-tree', build(entries), '-m', 'result'])
  call(['push', '-q', '-f', 'origin', `${commit}:refs/heads/imperius/${RUN}-r`])
}

const json = (over = {}) => JSON.stringify({ ...good, ...over })

test('exitCode', () => {
  assert.equal(exitCode({ ok: true, error: null, steps: [{ ok: true }] }), 0)
  assert.equal(exitCode({ ok: false, error: null, steps: [{ ok: false }] }), 1)
  assert.equal(exitCode({ ok: true, error: null, steps: [] }), 2)
  assert.equal(exitCode({ ok: false, error: 'boom', steps: [{ ok: true }] }), 2)
  assert.equal(exitCode({ ok: false, error: null, steps: [{ ok: true }] }), 2)
  assert.equal(exitCode({ ok: true, error: null, steps: [{ ok: false }] }), 2)
  assert.equal(exitCode({ ok: false, error: '', steps: [{ ok: false }] }), 2)
  assert.equal(exitCode({ ok: false, error: null, steps: [{ ok: 'no' }] }), 2)
  assert.equal(exitCode({}), 2)
})

test('download extracts the result branch without creating refs', async () => {
  const made = setup()
  publishBranch(made, { 'result.json': json(), logs: { 'test.log': 'line\n' } })
  const before = made.git('for-each-ref')
  const status = made.git('status', '--porcelain')
  const { dir, result } = download(made.repo, RUN)
  assert.equal(dir, join(process.env.IMPERIUS_HOME, 'results', RUN))
  assert.deepEqual(result, good)
  assert.equal(readFileSync(join(dir, 'logs', 'test.log'), 'utf8'), 'line\n')
  assert.equal(made.git('for-each-ref'), before)
  assert.equal(made.git('status', '--porcelain'), status)
  assert.ok(made.git('ls-remote', 'origin', `refs/heads/imperius/${RUN}-r`))
})

test('download replaces a previous download', () => {
  const made = setup()
  publishBranch(made, { 'result.json': json(), 'old.txt': 'x' })
  download(made.repo, RUN)
  publishBranch(made, { 'result.json': json() })
  assert.deepEqual(readdirSync(download(made.repo, RUN).dir), ['result.json'])
})

test('download rejects bad results', () => {
  const made = setup()
  assert.throws(() => download(made.repo, RUN), UserError, 'missing branch')
  assert.throws(() => download(made.repo, '../x'), UserError)
  const bad = [json({ run: 'zzzz9999-m0abcde' }), json({ version: 2 }), '{', 'null', json({ steps: null }),
    json({ steps: [null] }), json({ steps: [{ name: 'a', ok: 'yes', seconds: 1, timedOut: false, tail: '' }] }),
    json({ warnings: [1] }), json({ ok: 'true' }), json({ error: 5 })]
  for (const text of bad) {
    publishBranch(made, { 'result.json': text })
    assert.throws(() => download(made.repo, RUN), UserError, text)
  }
  publishBranch(made, { 'other.txt': 'x' })
  assert.throws(() => download(made.repo, RUN), UserError)
})

test('download never creates symlinks', () => {
  const made = setup()
  publishBranch(made, { 'result.json': json(), artifacts: { link: { mode: '120000', text: '../../../outside' } } })
  const link = join(download(made.repo, RUN).dir, 'artifacts', 'link')
  assert.equal(lstatSync(link).isSymbolicLink(), false)
})

test('download never writes outside the folder', () => {
  const made = setup()
  publishBranch(made, { 'result.json': json(), '..': { 'escaped.txt': 'x' } })
  assert.throws(() => download(made.repo, RUN), UserError)
  assert.equal(existsSync(join(process.env.IMPERIUS_HOME, 'results', 'escaped.txt')), false)
})

test('summarize', () => {
  const text = summarize({ ...good, ok: false, warnings: ['no artifacts'], steps: [
    good.steps[0],
    { name: 'build', ok: false, seconds: 9, timedOut: false, tail: 'one\ntwo' },
  ] }, '/tmp/detail')
  assert.match(text, /^PASS test \(3s\)$/m)
  assert.match(text, /^FAIL build \(9s\)$/m)
  assert.match(text, /^ +one\n +two$/m)
  assert.match(text, /^WARNING no artifacts$/m)
  assert.ok(text.includes('/tmp/detail'))
})

test('summarize shows the failures of the whole log instead of its end', () => {
  const dir = tempDir()
  write(dir, 'logs/e2e.log', `✘ signs in\n${'✓ fine\n'.repeat(100)}`)
  const step = { name: 'e2e', ok: false, seconds: 9, timedOut: false, tail: '✓ fine\n✓ fine' }
  const text = summarize({ ...good, ok: false, steps: [step] }, dir)
  assert.match(text, /^ {4}✘ signs in$/m)
  assert.doesNotMatch(text, /fine/)
  // A name that leaves the folder is never read.
  write(dir, 'secret.log', '✘ secret')
  assert.doesNotMatch(summarize({ ...good, ok: false, steps: [{ ...step, name: '../secret' }] }, dir), /✘ secret/)
})

test('summarize strips terminal control sequences and forged lines', () => {
  const evil = '\x1b[31mred\x1b[0m \x1b]0;title\x07\x1b]8;;http://x\x1b\\link\x9b2J\rover\b'
  const text = summarize({ ...good, ok: false, error: `${evil}\nPASS fake`, warnings: [`${evil}\nPASS fake`],
    steps: [{ name: 'a\nPASS fake', ok: false, seconds: 1, timedOut: true, tail: evil }] }, 'd')
  assert.doesNotMatch(text, /[\x00-\x09\x0b-\x1f\x7f-\x9f]/)
  assert.doesNotMatch(text, /title|\[31m/)
  assert.doesNotMatch(text, /^PASS/m)
  assert.match(text, /red link/)
  assert.match(text, /timed out/)
})

const soon = (ms) => ({ deadline: Date.now() + ms, every: 10 })

test('waitFor sees the branch', async () => {
  const made = setup()
  publishBranch(made, { 'result.json': json() })
  assert.equal(await waitFor(made.repo, RUN, soon(20000)), true)
})

test('waitFor gives up at the deadline', async () => {
  assert.equal(await waitFor(setup().repo, RUN, soon(100)), false)
})

test('waitFor stops as soon as signal aborts', async () => {
  const { repo } = setup()
  const started = Date.now()
  const signal = AbortSignal.timeout(300)
  assert.equal(await waitFor(repo, RUN, { deadline: started + 60000, every: 60000, signal }), false)
  assert.equal(await waitFor(repo, RUN, { deadline: started + 60000, signal: AbortSignal.abort() }), false)
  assert.ok(Date.now() - started < 10000)
})

test('waitFor survives an outage and leaves the event loop free', async () => {
  const made = setup()
  publishBranch(made, { 'result.json': json() })
  made.git('remote', 'set-url', 'origin', join(made.dir, 'gone.git'))
  setTimeout(() => made.git('remote', 'set-url', 'origin', 'https://github.com/acme/demo.git'), 200)
  assert.equal(await waitFor(made.repo, RUN, soon(20000)), true)
})

test('a pass that lacks a requested task was not checked', () => {
  const result = { ok: true, error: null, steps: [{ name: 'test', ok: true }] }
  assert.equal(exitCode(result, ['test']), 0)
  assert.equal(exitCode(result, ['test', 'build']), 2)
})

test('a result survives a connection that drops while it is downloaded', async () => {
  let calls = 0
  const get = () => { if (++calls < 4) throw Object.assign(new UserError('offline'), { network: true }); return 'result' }
  assert.equal(await collect(null, RUN, { every: 1, get }), 'result')
  await assert.rejects(collect(null, RUN, { every: 1, patience: 20, get: () => { throw Object.assign(new UserError('offline'), { network: true }) } }), /offline/)
  calls = 0
  await assert.rejects(collect(null, RUN, { every: 1, get: () => { calls++; throw new UserError('malformed') } }), /malformed/)
  assert.equal(calls, 1)
})
