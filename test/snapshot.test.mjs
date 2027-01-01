import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { UserError } from '../src/exec.mjs'
import { openRepo } from '../src/repo.mjs'
import { cleanOld, deleteBranches, pushBranch, snapshot, withPlan } from '../src/snapshot.mjs'
import { makeRepo, tempDir, write } from './helpers.mjs'

process.env.IMPERIUS_HOME = tempDir('imperius-home-')

function setup(options) {
  const made = makeRepo(options)
  process.env.IMPERIUS_GH_CMD = made.gh
  const repo = openRepo(made.root)
  const inRemote = (...args) => execFileSync('git', ['-C', made.remote, ...args], { encoding: 'utf8' }).trimEnd()
  const files = (commit) => made.git('-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', commit).split('\n')
  return { ...made, repo, inRemote, files }
}

const leftovers = () => readdirSync(process.env.IMPERIUS_HOME).filter((f) => f.startsWith('index-'))
const refusal = (pattern) => (e) => e instanceof UserError && pattern.test(e.message)

test('snapshot includes edits and untracked files, skips ignored ones', () => {
  const { root, git, repo, files } = setup({ files: { 'README.md': 'demo\n', '.gitignore': 'ignored.txt\n', 'gone.txt': 'x\n' } })
  write(root, 'README.md', 'edited\n')
  write(root, 'new ñ.txt', 'new\n')
  write(root, 'ignored.txt', 'no\n')
  rmSync(join(root, 'gone.txt'))
  const { commit } = snapshot(repo)
  assert.deepEqual(files(commit), ['.gitignore', 'README.md', 'new ñ.txt'])
  assert.equal(git('show', `${commit}:README.md`), 'edited')
  assert.equal(git('log', '-1', '--format=%an <%ae>|%cn <%ce>|%s', commit),
    'imperius <imperius@localhost>|imperius <imperius@localhost>|imperius snapshot [skip ci]')
  assert.deepEqual(leftovers(), [])
})

test('snapshot leaves HEAD, index and files untouched', () => {
  const { root, git, repo } = setup()
  write(root, 'README.md', 'edited\n')
  write(root, 'staged.txt', 's\n')
  git('add', 'staged.txt')
  write(root, 'untracked.txt', 'u\n')
  const state = () => [
    git('rev-parse', 'HEAD'), git('status', '--porcelain'),
    createHash('sha256').update(readFileSync(join(root, '.git', 'index'))).digest('hex'),
    readFileSync(join(root, 'README.md'), 'utf8'),
  ]
  const before = state()
  snapshot(repo)
  assert.deepEqual(state(), before)
})

test('snapshot sees a same-size edit made in the same instant as the last git add', () => {
  const { root, git, repo } = setup()
  git('config', 'core.trustctime', 'false')
  git('config', 'core.checkStat', 'minimal')
  const then = new Date('2026-01-01T00:00:00Z')
  write(root, 'README.md', 'aaaa\n')
  utimesSync(join(root, 'README.md'), then, then)
  git('add', 'README.md')
  write(root, 'README.md', 'bbbb\n')
  utimesSync(join(root, 'README.md'), then, then)
  utimesSync(join(root, '.git', 'index'), then, then)
  assert.equal(git('show', `${snapshot(repo).commit}:README.md`), 'bbbb')
})

test('unpushed commits travel as content only', () => {
  const { root, git, repo, files } = setup()
  const pushed = git('rev-parse', 'HEAD')
  for (const file of ['a.txt', 'b.txt']) {
    write(root, file, file)
    git('add', file)
    git('commit', '-q', '-m', file)
  }
  const { commit, base } = snapshot(repo)
  assert.equal(base, pushed)
  assert.equal(git('rev-parse', `${commit}^`), pushed)
  assert.equal(git('rev-list', '--count', `${base}..${commit}`), '1')
  assert.deepEqual(files(commit), ['README.md', 'a.txt', 'b.txt'])
})

const PRIVATE = ['.env', '.env.local', 'a/b.pem', 'id_rsa', 'prod.tfvars', 'x-credentials.json']

test('refuses private files that are untracked', () => {
  const { root, repo } = setup()
  for (const file of PRIVATE) write(root, file, 'secret\n')
  assert.throws(() => snapshot(repo), (e) => e instanceof UserError && PRIVATE.every((f) => e.message.includes(f)))
  assert.deepEqual(leftovers(), [])
})

test('refuses private files that were modified', () => {
  const { root, repo } = setup({ files: Object.fromEntries(PRIVATE.map((f) => [f, 'old\n'])) })
  for (const file of PRIVATE) write(root, file, 'new secret\n')
  assert.throws(() => snapshot(repo), (e) => PRIVATE.every((f) => e.message.includes(f)))
})

test('refuses private files committed locally but never pushed', () => {
  const { root, git, repo } = setup()
  for (const file of PRIVATE) write(root, file, 'secret\n')
  git('add', '-f', ...PRIVATE)
  git('commit', '-q', '-m', 'oops')
  assert.throws(() => snapshot(repo), (e) => e instanceof UserError && PRIVATE.every((f) => e.message.includes(f)))
})

test('accepts .env.example, deleted private files and pushed ones that did not change', () => {
  const { root, repo, files } = setup({ files: { '.env': 'old\n', 'key.pem': 'old\n' } })
  rmSync(join(root, '.env'))
  write(root, '.env.example', 'KEY=\n')
  assert.deepEqual(files(snapshot(repo).commit), ['.env.example', 'key.pem'])
})

test('refuses submodules and LFS', () => {
  const linked = setup()
  mkdirSync(join(linked.root, 'sub'))
  linked.git('update-index', '--add', '--cacheinfo', `160000,${linked.git('rev-parse', 'HEAD')},sub`)
  assert.throws(() => snapshot(linked.repo), refusal(/submodule.*sub/is))

  const lfs = setup()
  write(lfs.root, 'assets/.gitattributes', '*.bin filter=lfs diff=lfs merge=lfs -text\n')
  assert.throws(() => snapshot(lfs.repo), refusal(/LFS.*assets\/\.gitattributes/s))
})

test('fails clearly when nothing has been pushed', () => {
  const { git, repo } = setup()
  git('checkout', '-q', '--orphan', 'fresh')
  git('commit', '-q', '-m', 'local only')
  assert.throws(() => snapshot(repo), refusal(/pushed/))
})

test('withPlan adds the runner and the plan in a child commit', () => {
  const { git, repo, files, dir } = setup({ files: { 'README.md': 'demo\n', '.imperius': 'a file in the way\n' } })
  const runner = join(dir, 'runner.mjs')
  write(dir, 'runner.mjs', 'export {}\r\n')
  const { commit } = snapshot(repo)
  const plan = { run: 'abcd1234-xyz', commands: ['npm test -- "ñ"'] }
  const child = withPlan(repo, commit, plan, { runner })
  assert.equal(git('rev-parse', `${child}^`), commit)
  assert.deepEqual(files(child), ['.imperius/plan.json', '.imperius/runner.mjs', 'README.md'])
  assert.deepEqual(JSON.parse(git('show', `${child}:.imperius/plan.json`)), plan)
  assert.equal(git('cat-file', '-s', `${child}:.imperius/runner.mjs`), '11')
  assert.match(git('log', '-1', '--format=%an %s', child), /^imperius .*\[skip ci\]$/)
  assert.equal(git('status', '--porcelain'), '')
  assert.deepEqual(leftovers(), [])
})

test('pushBranch and deleteBranches only deal with imperius branches', () => {
  const { git, repo, inRemote } = setup()
  write(join(repo.root, '.git'), 'hooks/pre-push', '#!/bin/sh\nexit 1\n')
  git('config', 'push.followTags', 'true')
  git('tag', '-a', '-m', 'local tag', 'v1')
  const { commit } = snapshot(repo)
  const branch = pushBranch(repo, commit, 'abcd1234-lz000000')
  assert.equal(branch, 'imperius/abcd1234-lz000000')
  assert.equal(inRemote('rev-parse', branch), commit)
  assert.equal(inRemote('tag'), '')
  assert.throws(() => deleteBranches(repo, ['main']), /imperius/)
  deleteBranches(repo, [branch, `${branch}-r`])
  assert.equal(inRemote('branch', '--list', 'imperius/*'), '')
  deleteBranches(repo, [branch])
})

test('cleanOld removes branches older than a day and nothing else', () => {
  const { git, repo, inRemote } = setup()
  const now = Date.now()
  const hoursAgo = (h) => (now - h * 3600000).toString(36)
  const old = `imperius/aaaaaaaa-${hoursAgo(25)}`
  const recent = `imperius/bbbbbbbb-${hoursAgo(1)}`
  for (const name of [old, `${old}-r`, recent, 'imperius/other']) git('push', '-q', 'origin', `HEAD:refs/heads/${name}`)
  cleanOld(repo, now)
  assert.deepEqual(inRemote('for-each-ref', '--format=%(refname:short)', 'refs/heads/imperius').split('\n').sort(),
    [recent, 'imperius/other'].sort())
})

test('snapshot leaves the remote branches and tags the user has', () => {
  const { git, repo, inRemote } = setup()
  git('push', '-q', 'origin', 'main:old')
  git('fetch', '-q')
  git('tag', 'mine')
  inRemote('branch', '-D', 'old')
  git('config', 'fetch.pruneTags', 'true')
  snapshot(repo)
  assert.match(git('branch', '-r'), /origin\/old/)
  assert.equal(git('tag'), 'mine')
})

test('commits whose remote branch is gone count as not pushed', () => {
  const { root, git, repo } = setup()
  const first = git('rev-parse', 'HEAD')
  write(root, 'a.txt', 'a')
  git('add', '-A')
  git('commit', '-qm', 'second')
  git('push', '-q', 'origin', 'HEAD:gone')
  git('fetch', '-q')
  git('push', '-q', 'origin', '--delete', 'gone')
  git('update-ref', 'refs/remotes/origin/gone', 'HEAD')
  assert.equal(snapshot(repo).base, first)
})

test('snapshot reports edits that git was told to ignore', () => {
  const { root, git, repo } = setup({ files: { 'README.md': 'demo\n', 'same.txt': 's\n', 'local.json': '{}\n' } })
  git('update-index', '--assume-unchanged', 'same.txt')
  git('update-index', '--skip-worktree', 'local.json')
  write(root, 'local.json', '{"mine":1}\n')
  const { commit, hidden } = snapshot(repo)
  assert.deepEqual(hidden, ['local.json'])
  assert.equal(git('show', `${commit}:local.json`), '{}')
})

test('a remote branch that replaced another with the same prefix does not stop the run', () => {
  const { root, git, repo, inRemote } = setup()
  git('push', '-q', 'origin', 'HEAD:foo')
  git('fetch', '-q')
  inRemote('branch', '-D', 'foo')
  inRemote('branch', 'foo/bar', 'main')
  inRemote('branch', 'imperius/other', 'main')
  const before = git('for-each-ref')
  assert.equal(snapshot(repo).base, git('rev-parse', 'HEAD'))
  assert.equal(git('for-each-ref'), before, 'no reference of the user changes')
})
