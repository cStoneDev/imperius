import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { UserError } from '../src/exec.mjs'
import { publish, selectPulls } from '../src/pulls.mjs'
import { fakeTool, tempDir } from './helpers.mjs'

const repo = { root: '.', slug: 'acme/demo' }
const context = 'imperius'
const sha = (n) => n.toString(16).padStart(40, '0')
const pr = (number, over = {}) => ({
  number, draft: false, user: { login: 'ana' }, body: 'text ][ "quoted" \\',
  head: { sha: sha(number), repo: { full_name: 'acme/demo' } }, base: { ref: 'main' }, ...over,
})
const fork = { head: { sha: sha(3), repo: { full_name: 'eve/demo' } } }
const status = (state, created_at, name = context) => ({ state, context: name, created_at })

// A fake gh answering from { <endpoint>: [page, page...] }; pages are concatenated like `gh api --paginate`.
function fakeGh(pages) {
  const dir = tempDir()
  const log = join(dir, 'calls.jsonl')
  const data = join(dir, 'data.json')
  writeFileSync(data, JSON.stringify(pages))
  process.env.IMPERIUS_GH_CMD = fakeTool(dir, 'gh', `
import { appendFileSync, readFileSync } from 'node:fs'
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n')
const endpoint = args.find((a) => a.startsWith('repos/'))
const pages = JSON.parse(readFileSync(${JSON.stringify(data)}, 'utf8'))[endpoint]
if (!pages) { console.error('HTTP 404: Not Found ' + endpoint); process.exit(1) }
for (const page of args.includes('--paginate') ? pages : pages.slice(0, 1)) process.stdout.write(JSON.stringify(page))
`)
  return () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : []
}

const list = 'repos/acme/demo/pulls?state=open&per_page=100'
const statuses = (n) => `repos/acme/demo/commits/${sha(n)}/statuses?per_page=100`
const numbers = (pulls) => pulls.map((p) => p.number)

function fixtures() {
  const all = [pr(1), pr(2, { draft: true }), pr(3, fork), pr(4, { user: { login: 'dependabot[bot]' } }),
    pr(5), pr(6), pr(7), pr(8, { head: { sha: sha(8), repo: null } }), pr(9)]
  const pages = { [list]: [all.slice(0, 4), all.slice(4)] }
  for (const n of [1, 4, 5, 6, 7, 9]) pages[statuses(n)] = [[]]
  pages[statuses(5)] = [[status('success', '2027-01-01T10:00:00Z')]]
  // Newest first, over two pages; only the newest status of our context counts.
  pages[statuses(6)] = [[status('success', '2027-01-01T12:00:00Z', 'other')], [status('failure', '2027-01-01T11:00:00Z')]]
  pages[statuses(7)] = [[status('pending', '2027-01-01T11:00:00Z'), status('success', '2027-01-01T10:00:00Z')]]
  return pages
}

test('pending pull requests, across pages', () => {
  const calls = fakeGh(fixtures())
  assert.deepEqual(selectPulls(repo, { numbers: [], dependabot: false, context }), [
    { number: 1, sha: sha(1), base: 'main' },
    { number: 7, sha: sha(7), base: 'main' },
    { number: 9, sha: sha(9), base: 'main' },
  ])
  assert.ok(calls()[0].includes('--paginate'))
})

test('--dependabot includes Dependabot', () => {
  fakeGh(fixtures())
  assert.deepEqual(numbers(selectPulls(repo, { dependabot: true, context })), [1, 4, 7, 9])
})

test('numbers are checked even with a status, as a draft or by Dependabot', () => {
  fakeGh(Object.fromEntries([2, 4, 5].map((n) => [`repos/acme/demo/pulls/${n}`, [pr(n, { draft: n === 2 })]])))
  assert.deepEqual(numbers(selectPulls(repo, { numbers: [5, '2', 4, 5], context })), [5, 2, 4])
})

test('a fork, an unknown number or a bad number is a UserError that explains it', () => {
  fakeGh({ 'repos/acme/demo/pulls/3': [pr(3, fork)] })
  assert.throws(() => selectPulls(repo, { numbers: [3], context }), (e) => e instanceof UserError && /#3.*fork/.test(e.message))
  assert.throws(() => selectPulls(repo, { numbers: [99], context }), (e) => e instanceof UserError && /404/.test(e.message))
  assert.throws(() => selectPulls(repo, { numbers: ['1/../x'], context }), UserError)
})

const fields = (args) => Object.fromEntries(args.flatMap((a, i) => args[i - 1] === '-f' ? [[a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]] : []))
const pull = { number: 1, sha: sha(1), base: 'main' }
const step = (name, ok) => ({ name, ok, seconds: 1, timedOut: false, tail: '' })
const posting = () => fakeGh({ [`repos/acme/demo/statuses/${sha(1)}`]: [{}] })

test('publish reports success and failure on the pull sha', () => {
  let calls = posting()
  assert.equal(publish(repo, pull, context, 0, { steps: [step('test', true)] }), true)
  assert.equal(calls()[0][1], `repos/acme/demo/statuses/${sha(1)}`)
  assert.deepEqual(fields(calls()[0]), { state: 'success', context, description: 'Passed: test' })
  calls = posting()
  publish(repo, pull, context, 1, { steps: [step('lint', true), step('test', false)] })
  assert.deepEqual(fields(calls()[0]), { state: 'failure', context, description: 'Failed: test' })
})

test('publish says nothing when it could not check', () => {
  const calls = posting()
  assert.equal(publish(repo, pull, context, 2, undefined), false)
  assert.deepEqual(calls(), [])
})

test('the description is clean and at most 140 characters', () => {
  const calls = posting()
  publish(repo, pull, context, 1, { steps: [step(`\x1b[31m\n${'x'.repeat(300)}`, false)] })
  const { description } = fields(calls()[0])
  assert.equal(description.length, 140)
  assert.doesNotMatch(description, /[\x00-\x1f]/)
})

test('a status that cannot be published is a UserError', () => {
  fakeGh({})
  assert.throws(() => publish(repo, pull, context, 0, { steps: [step('test', true)] }), UserError)
})
