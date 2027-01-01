import assert from 'node:assert/strict'
import { test } from 'node:test'
import { digest } from '../src/digest.mjs'

test('a log is reduced to what failed', () => {
  const log = [
    ...Array.from({ length: 300 }, (_, i) => `  ✓  ${i} e2e/cart.spec.ts:${i}:1 › adds product ${i} (1.2s)`),
    '  ✘  301 e2e/login.spec.ts:10:1 › signs in (15.0s)',
    '[api] GET /health 200',
    '    Error: expect(locator).toBeVisible() failed',
    "    Locator: getByRole('button', { name: 'Sign in' })",
    '  1 failed',
    '  300 passed (4.0m)',
  ].join('\n')
  assert.deepEqual(digest(log), [
    '  ✘  301 e2e/login.spec.ts:10:1 › signs in (15.0s)',
    'Error: expect(locator).toBeVisible() failed',
    "Locator: getByRole('button', { name: 'Sign in' })",
    '  1 failed',
    '  300 passed (4.0m)',
  ])
})

test('the usual tools are recognized', () => {
  for (const line of [
    'src/a.ts(3,7): error TS2322: Type string is not assignable to type number.',
    '  12:5  error  x is not defined  no-undef',
    ' FAIL  src/a.test.ts > adds',
    'FAILED tests/test_a.py::test_add - assert 1 == 2',
    'E   assert 1 == 2',
    '--- FAIL: TestAdd (0.00s)',
    'not ok 3 - adds',
    '✖ adds (1.2ms)',
    'error[E0308]: mismatched types',
    'AssertionError [ERR_ASSERTION]: Expected values to be equal',
    'java.lang.IllegalStateException: boom',
  ]) assert.equal(digest(`fine\n${line}\nfine`).join().trim(), line.trim(), line)
})

test('a log without known marks gives nothing, and a test named after an error that passed is not a failure', () => {
  assert.deepEqual(digest('one\ntwo'), [])
  assert.deepEqual(digest('✓ Error: is shown to the user\nok 1 - TypeError: is caught'), [])
})

test('long lists are cut and repeated messages counted', () => {
  const log = Array.from({ length: 50 }, (_, i) => `✘ test ${i}\n  Error: same cause`).join('\n')
  const lines = digest(log)
  assert.equal(lines.length, 32)
  assert.equal(lines[30], '... and 20 more failures in the log')
  assert.equal(lines[31], 'Error: same cause  (x50)')
})
