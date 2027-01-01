import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { notes, promote } from '../scripts/release.mjs'

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const LOG = `# Changelog

## [Unreleased]

### Removed

- Old thing.

## [0.1.0] - 2027-01-01

First.

[Unreleased]: https://github.com/acme/demo/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/acme/demo/releases/tag/v0.1.0
`

test('the current version has its notes in the changelog', () => {
  const { version } = JSON.parse(read('package.json'))
  assert.ok(notes(read('CHANGELOG.md'), version))
  assert.match(read('CHANGELOG.md'), new RegExp(`^\\[${version}\\]: `, 'm'))
})

test('a new version takes what was unreleased', () => {
  const text = promote(LOG, '0.1.0', '0.2.0', '2027-02-03')
  assert.equal(notes(text, 'Unreleased'), '')
  assert.equal(notes(text, '0.2.0'), '### Removed\n\n- Old thing.')
  assert.equal(notes(text, '0.1.0'), 'First.')
  assert.match(text, /^## \[0\.2\.0\] - 2027-02-03$/m)
  assert.match(text, /^\[Unreleased\]: .*\/compare\/v0\.2\.0\.\.\.HEAD\n\[0\.2\.0\]: .*\/compare\/v0\.1\.0\.\.\.v0\.2\.0$/m)
})

test('a version that goes back, repeats or says nothing is refused', () => {
  for (const next of ['0.1.0', '0.0.9', '1', 'v0.2.0']) assert.throws(() => promote(LOG, '0.1.0', next, ''), Error, next)
  assert.throws(() => promote(LOG.replace('### Removed\n\n- Old thing.\n\n', ''), '0.1.0', '0.2.0', ''), /Unreleased/)
  assert.throws(() => notes(LOG, '0.3.0'), /no section/)
})
