import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { UserError } from '../src/exec.mjs'
import { cleanWorktree, openRepo, parseRemote, sshHost } from '../src/repo.mjs'
import { fakeTool, makeRepo, tempDir, write } from './helpers.mjs'

process.env.IMPERIUS_HOME = tempDir('imperius-home-')

function setup(options) {
  const made = makeRepo(options)
  process.env.IMPERIUS_GH_CMD = made.gh
  return made
}

test('parseRemote reads GitHub URLs in their usual forms', () => {
  const demo = { owner: 'acme', name: 'demo' }
  assert.deepEqual(parseRemote('https://github.com/acme/demo.git'), demo)
  assert.deepEqual(parseRemote('https://user:secret@github.com/acme/demo/'), demo)
  assert.deepEqual(parseRemote('git@github-personal:acme/demo.git', () => 'github.com'), demo)
  assert.deepEqual(parseRemote('ssh://git@ssh.github.com:443/acme/demo.git', (h) => h), demo)
})

test('parseRemote rejects other hosts and odd names without leaking credentials', () => {
  assert.throws(() => parseRemote('https://gitlab.com/acme/demo.git'), /GitHub/)
  assert.throws(() => parseRemote('git@work:acme/demo.git', () => 'gitlab.com'), /GitHub/)
  assert.throws(() => parseRemote('https://github.com/acme/..'), /GitHub/)
  assert.throws(() => parseRemote('https://github.com/acme/de mo'), /GitHub/)
  assert.throws(() => parseRemote('C:\\repos\\demo.git', () => 'github.com'), /GitHub/)
  assert.throws(() => parseRemote('git@-oProxyCommand=x:acme/demo', () => 'github.com'), /GitHub/)
  assert.throws(() => parseRemote('https://secret@gitlab.com/acme/demo'), (e) => e instanceof UserError && !e.message.includes('secret'))
})

test('sshHost reads the hostname that ssh resolves', () => {
  process.env.IMPERIUS_SSH_CMD = fakeTool(tempDir(), 'ssh', "console.log('user git\\r\\nhostname github.com\\r\\nport 22')")
  try {
    assert.equal(sshHost('github-personal'), 'github.com')
  } finally {
    delete process.env.IMPERIUS_SSH_CMD
  }
})

test('openRepo works from a subfolder of a path with spaces and accents', () => {
  const { root } = setup({ folder: 'mi código ñ', branch: 'trunk', files: { 'src/a.txt': 'a\n' } })
  assert.deepEqual(openRepo(join(root, 'src')), {
    root, owner: 'acme', name: 'demo', slug: 'acme/demo', defaultBranch: 'trunk', isPublic: false,
  })
})

test('openRepo reports public repositories', () => {
  const { root } = setup({ isPublic: true })
  assert.equal(openRepo(root).isPublic, true)
})

test('openRepo fails clearly outside a repository and without origin', () => {
  assert.throws(() => openRepo(tempDir()), (e) => e instanceof UserError && /git repository/.test(e.message))
  const { root, git } = setup()
  git('remote', 'remove', 'origin')
  assert.throws(() => openRepo(root), (e) => e instanceof UserError && /origin/.test(e.message))
})

test('cleanWorktree keeps a detached checkout of the remote default branch', () => {
  const { root, git } = setup({ branch: 'trunk' })
  const repo = openRepo(root)
  write(root, 'README.md', 'local edit\n')
  const dir = cleanWorktree(repo)
  assert.match(dir.replace(join(process.env.IMPERIUS_HOME, 'worktrees'), ''), /^[\\/]acme-demo-[0-9a-f]{8}$/)
  assert.equal(readFileSync(join(dir, 'README.md'), 'utf8'), 'demo\n')

  git('commit', '-q', '-am', 'second')
  git('push', '-q', 'origin', 'trunk')
  write(dir, 'README.md', 'dirty\n')
  assert.equal(cleanWorktree(repo), dir)
  assert.equal(readFileSync(join(dir, 'README.md'), 'utf8'), 'local edit\n')
  assert.equal(git('-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD')
  assert.equal(git('status', '--porcelain'), '')
})

test('cleanWorktree gives each clone its own folder and rebuilds a deleted one', () => {
  const first = setup()
  const dir = cleanWorktree(openRepo(first.root))
  const second = setup({ files: { 'second.txt': '2\n' } })
  assert.notEqual(cleanWorktree(openRepo(second.root)), dir)
  rmSync(dir, { recursive: true, force: true })
  assert.equal(cleanWorktree(openRepo(first.root)), dir)
  assert.ok(existsSync(join(dir, 'README.md')))
})

test('openRepo refuses an origin that also pushes somewhere else', () => {
  const { root, git } = setup()
  git('config', '--add', 'remote.origin.pushurl', 'https://github.com/acme/demo.git')
  assert.equal(openRepo(root).slug, 'acme/demo')
  git('config', '--add', 'remote.origin.pushurl', 'https://gitlab.com/acme/demo.git')
  assert.throws(() => openRepo(root), (e) => e instanceof UserError && /git remote -v/.test(e.message))
  git('config', '--unset-all', 'remote.origin.pushurl')
  git('config', 'remote.origin.pushurl', 'file://nas/share/demo.git')
  assert.throws(() => openRepo(root), UserError)
  git('config', '--unset-all', 'remote.origin.pushurl')
  git('config', '--add', 'remote.origin.url', 'https://github.com/acme/public-mirror.git')
  assert.throws(() => openRepo(root), UserError)
})

test('cleanWorktree leaves the other worktrees of the user registered', () => {
  const { dir, root, git } = setup()
  git('worktree', 'add', '-q', join(dir, 'unplugged'))
  rmSync(join(dir, 'unplugged'), { recursive: true, force: true })
  cleanWorktree(openRepo(root))
  assert.match(git('worktree', 'list', '--porcelain'), /unplugged/)
})

test('git hook variables and programs in the current folder are ignored', () => {
  const { root, dir, git } = setup()
  cleanWorktree(openRepo(root))
  write(root, 'staged.txt', 'x')
  git('add', 'staged.txt')
  const code = `const { cleanWorktree, openRepo } = await import(${JSON.stringify(new URL('../src/repo.mjs', import.meta.url).href)}); cleanWorktree(openRepo(process.cwd()))`
  for (const name of ['git.cmd', 'gh.cmd', 'claude.cmd']) write(root, name, `@echo ran> "${join(dir, 'ran.txt')}"\r\n`)
  execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: root, env: { ...process.env, GIT_DIR: join(root, '.git'), GIT_INDEX_FILE: join(root, '.git', 'index') }, stdio: 'pipe' })
  assert.match(git('status', '--porcelain'), /^A {2}staged\.txt/)
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main')
  assert.ok(!existsSync(join(dir, 'ran.txt')))
})
