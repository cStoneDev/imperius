import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseConfig, proposeConfig } from '../src/config.mjs'
import { UserError } from '../src/exec.mjs'

test('fills defaults', () => {
  const c = parseConfig('{"tasks":{"test":"npm test","e2e":{"run":"x","timeout":30}}}')
  assert.deepEqual(c, { install: null, services: [], env: {}, artifacts: [], timeout: 60, statusContext: 'imperius', repos: {},
    tasks: { test: { run: 'npm test', timeout: 20, repos: [] }, e2e: { run: 'x', timeout: 30, repos: [] } }, ci: ['test', 'e2e'] })
})
for (const [name, text, pattern] of [
  ['invalid JSON', '{', /imperius\.json/],
  ['no tasks', '{}', /tasks/],
  ['unknown key', '{"tasks":{"a":"x"},"task":{}}', /"task"/],
  ['reserved name', '{"tasks":{"prs":"x"}}', /reserved/],
  ['name of a runner step', '{"tasks":{"install":"x"}}', /reserved/],
  ['bad task name', '{"tasks":{"a b":"x"}}', /a b/],
  ['ci names a missing task', '{"tasks":{"a":"x"},"ci":["b"]}', /"b"/],
  ['ci names an inherited property', '{"tasks":{"a":"x"},"ci":["toString"]}', /toString/],
  ['unknown service', '{"tasks":{"a":"x"},"services":["mysql"]}', /mysql/],
  ['a repository without owner', '{"tasks":{"a":"x"},"repos":{"api":"demo"}}', /owner\/name/],
  ['a task that uses an unknown repository', '{"tasks":{"a":{"run":"x","repos":["api"]}}}', /"api"/],
  ['timeout out of range', '{"tasks":{"a":"x"},"timeout":111}', /1.*110/],
  ['env value that is not text', '{"tasks":{"a":"x"},"env":{"A":1}}', /env/],
]) test(`rejects ${name}`, () => assert.throws(() => parseConfig(text), (e) => e instanceof UserError && pattern.test(e.message)))

const folder = (files) => {
  const dir = mkdtempSync(join(tmpdir(), 'imperius-config-'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  return dir
}
test('proposes npm scripts that exist', () => {
  const dir = folder({ 'package.json': '{"scripts":{"test":"x","build":"y","dev":"z"}}', 'package-lock.json': '{}' })
  assert.deepEqual(proposeConfig(dir), { install: 'npm ci', tasks: { test: 'npm test', build: 'npm run build' }, ci: ['test', 'build'] })
})
test('every proposal is a valid configuration', () => {
  for (const files of [{}, { 'go.mod': '' }, { 'Cargo.toml': '' }, { 'pyproject.toml': '' }, { 'package.json': '{}' },
    { 'package.json': '{"scripts":{"test":"x","test:e2e":"y"}}', 'pnpm-lock.yaml': '' }]) parseConfig(JSON.stringify(proposeConfig(folder(files))))
})
