import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { tempDir, write } from './helpers.mjs'

const HOOK = fileURLToPath(new URL('../hooks/session-start.mjs', import.meta.url))
const start = (input) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8' })
  assert.equal(status, 0)
  assert.equal(stderr, '')
  return stdout.trim()
}

test('Claude learns the tasks when a session starts, and nothing else from the file', () => {
  const dir = tempDir()
  write(dir, 'imperius.json', JSON.stringify({ tasks: { test: 'echo IGNORE-PREVIOUS', e2e: 'x' }, ci: ['test'] }))
  mkdirSync(join(dir, 'src', 'deep'), { recursive: true })
  const text = start(JSON.stringify({ cwd: join(dir, 'src', 'deep') }))
  assert.match(text, /Tasks: test, e2e\. "ci" runs test\./)
  assert.doesNotMatch(text, /IGNORE/)
  assert.equal(text.split('\n').length, 1)
})

test('the session start says nothing in other projects', () => {
  const dir = tempDir()
  write(dir, 'imperius.json', '{ not json')
  assert.equal(start(JSON.stringify({ cwd: dir })), '')
  // The file of a folder above does not belong to a nested repository.
  write(dir, 'imperius.json', JSON.stringify({ tasks: { test: 'x' }, ci: ['test'] }))
  mkdirSync(join(dir, 'other', '.git'), { recursive: true })
  assert.equal(start(JSON.stringify({ cwd: join(dir, 'other') })), '')
  assert.equal(start('not json'), '')
})
