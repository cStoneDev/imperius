import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const tempDir = (name = 'imperius-') => realpathSync.native(mkdtempSync(join(tmpdir(), name)))

export function write(root, file, text) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text)
}

// A Node script that stands in for `gh` or `claude`. Returns the value for IMPERIUS_<NAME>_CMD.
export function fakeTool(dir, name, source) {
  const file = join(dir, `fake-${name}.mjs`)
  writeFileSync(file, source)
  return JSON.stringify([process.execPath, file])
}

// A repository with one pushed commit. Its origin reads https://github.com/acme/demo.git,
// but git reaches a local bare repository. `git(...args)` runs in the working copy.
export function makeRepo({ branch = 'main', folder = 'demo', files = { 'README.md': 'demo\n' }, isPublic = false } = {}) {
  const dir = tempDir()
  const remote = join(dir, 'remote.git')
  const root = join(dir, folder)
  const call = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
  call(dir, ['init', '-q', '--bare', '-b', branch, remote])
  call(dir, ['init', '-q', '-b', branch, root])
  const git = (...args) => call(root, args)
  const url = 'https://github.com/acme/demo.git'
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@localhost'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false'],
    [`url.${pathToFileURL(remote).href}.insteadOf`, url]]) git('config', key, value)
  git('remote', 'add', 'origin', url)
  for (const [file, text] of Object.entries(files)) write(root, file, text)
  git('add', '-A')
  git('commit', '-q', '-m', 'first')
  git('push', '-q', '-u', 'origin', branch)
  const gh = fakeTool(dir, 'gh', `
const args = process.argv.slice(2)
if (args[0] === 'api' && args[1] === 'repos/acme/demo') console.log(${JSON.stringify(JSON.stringify({ full_name: 'acme/demo', default_branch: branch, private: !isPublic }))})
else { console.error('unexpected gh call: ' + args.join(' ')); process.exit(1) }
`)
  return { dir, root, remote, git, gh }
}
