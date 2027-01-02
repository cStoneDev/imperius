import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { saveResult } from '../src/history.mjs'
import { forgetRun, saveRun } from '../src/runs.mjs'
import { treeOf } from '../src/snapshot.mjs'
import { makeRepo, tempDir, write } from './helpers.mjs'

const config = (gate) => JSON.stringify({ tasks: { test: 'x', lint: 'x', e2e: 'x' }, ci: ['test', 'lint'], gate })
function setup(gate = true) {
  process.env.IMPERIUS_HOME = tempDir('imperius-home-')
  const { root, git } = makeRepo({ files: { 'a.txt': '1\n', 'imperius.json': config(gate) } })
  const hook = (name, extra = {}) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL(`../hooks/${name}.mjs`, import.meta.url))], { input: JSON.stringify({ cwd: root, session_id: 's1', ...extra }), encoding: 'utf8' })
    assert.equal(status, 0)
    assert.equal(stderr, '')
    return stdout.trim()
  }
  const checked = (...tasks) => saveResult({ slug: 'acme/demo', tree: treeOf({ root }), code: 0, tasks: tasks.map(([name, state]) => ({ name, state, logs: [] })) })
  return { root, git, hook, checked }
}

test('with "gate", Claude does not finish with changes that were not checked', () => {
  const t = setup()
  write(t.root, 'a.txt', 'left by the user\n')
  t.hook('session-start')
  assert.equal(t.hook('stop'), '', 'what was there before is not its work')
  write(t.root, 'a.txt', '2\n')
  const { decision, reason } = JSON.parse(t.hook('stop'))
  assert.equal(decision, 'block')
  assert.match(reason, /test, lint\./)
  assert.equal(t.hook('stop', { stop_hook_active: true }), '', 'it speaks once for the same files')
  // A fix after a failed check needs its own check.
  t.checked(['test', 'fail'], ['lint', 'pass'])
  write(t.root, 'a.txt', '3\n')
  t.checked(['test', 'pass'])
  assert.match(t.hook('stop', { stop_hook_active: true }), /block.*finishing/)
  write(t.root, 'a.txt', '4\n')
  t.checked(['test', 'pass'], ['lint', 'skip'])
  t.git('commit', '-qam', 'the same files')
  assert.equal(t.hook('stop'), '')
  assert.equal(t.git('status', '--porcelain'), '')
})

test('the gate waits for a run in progress and does not insist forever', () => {
  const t = setup()
  t.hook('session-start')
  write(t.root, 'a.txt', '2\n')
  saveRun({ run: 'aaaaaaaa-1', slug: 'acme/demo', caller: 's1', started: Date.now() })
  assert.equal(t.hook('stop'), '')
  forgetRun('aaaaaaaa-1')
  const blocks = Array.from({ length: 7 }, (_, i) => { write(t.root, 'a.txt', `again ${i}\n`); return t.hook('stop', { stop_hook_active: true }) !== '' })
  assert.deepEqual(blocks, [true, true, true, true, true, false, false])
})

test('without "gate", or without a session start, it says nothing', () => {
  const off = setup(false)
  off.hook('session-start')
  write(off.root, 'a.txt', '2\n')
  assert.equal(off.hook('stop'), '')
  const late = setup()
  write(late.root, 'a.txt', '2\n')
  assert.equal(late.hook('stop'), '')
})
