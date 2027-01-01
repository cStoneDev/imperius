import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { borrowed, companions } from '../src/companions.mjs'
import { parseConfig } from '../src/config.mjs'
import { UserError } from '../src/exec.mjs'
import { openRepo } from '../src/repo.mjs'
import { pushBranch, snapshot, withPlan } from '../src/snapshot.mjs'
import { fakeTool, makeRepo, tempDir, write } from './helpers.mjs'

const RUN = '0123abcd-mabcdefg'
const CONFIG = parseConfig('{"tasks":{"test":"x","e2e":{"run":"y","repos":["api"]}},"repos":{"api":{"repo":"acme/api","install":"npm ci"}}}')

// Two repositories, acme/demo and acme/api, both reachable by their GitHub address.
function setup({ mainPublic = false, apiPublic = false } = {}) {
  process.env.IMPERIUS_HOME = tempDir('imperius-home-')
  const main = makeRepo()
  const api = makeRepo({ folder: 'api', files: { 'server.js': 'published\n' } })
  const url = 'https://github.com/acme/api.git'
  const rewrite = `url.${pathToFileURL(api.remote).href}.insteadOf`
  api.git('remote', 'set-url', 'origin', url)
  api.git('config', rewrite, url)
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: rewrite, GIT_CONFIG_VALUE_0: url })
  const info = { 'repos/acme/demo': { full_name: 'acme/demo', default_branch: 'main', private: !mainPublic }, 'repos/acme/api': { full_name: 'acme/api', default_branch: 'main', private: !apiPublic } }
  process.env.IMPERIUS_GH_CMD = fakeTool(main.dir, 'gh', `console.log(JSON.stringify(${JSON.stringify(info)}[process.argv[3]]))`)
  return { main, api, repo: openRepo(main.root) }
}
const refusal = (pattern) => (e) => e instanceof UserError && pattern.test(e.message)

test('only the tasks that ask for another repository bring it', () => {
  const { repo } = setup()
  assert.deepEqual(companions(repo, CONFIG, ['test']), [])
  const [api] = companions(repo, CONFIG, ['test', 'e2e'])
  assert.deepEqual([api.name, api.install], ['api', 'npm ci'])
})

test('another repository travels in the branch of the run, and only there', () => {
  const { main, api, repo } = setup()
  write(api.root, 'server.js', 'edited\n')
  const sent = (folders) => {
    const list = companions(repo, CONFIG, ['e2e'], folders)
    const objects = borrowed(list)
    pushBranch(repo, withPlan(repo, snapshot(repo).commit, { run: RUN }, { companions: list, objects }), RUN, objects)
    const text = execFileSync('git', ['-C', main.remote, 'show', `imperius/${RUN}:.imperius/repos/api/server.js`], { encoding: 'utf8' })
    execFileSync('git', ['-C', main.remote, 'branch', '-D', `imperius/${RUN}`], { stdio: 'pipe' })
    return text
  }
  assert.equal(sent([]), 'published\n', 'the default branch on GitHub')
  assert.equal(sent([`api=${api.root}`]), 'edited\n', 'the files of the folder')
  assert.equal(main.git('status', '--porcelain'), '')
  assert.equal(api.git('status', '--porcelain'), ' M server.js')
  const blob = api.git('rev-parse', 'HEAD:server.js')
  assert.throws(() => main.git('cat-file', '-e', blob), 'its files are not copied into the repository')
})

test('a private repository never travels through a public one', () => {
  const { repo } = setup({ mainPublic: true })
  assert.throws(() => companions(repo, CONFIG, ['e2e']), refusal(/private[\s\S]*Nothing was sent/))
  const open = setup({ mainPublic: true, apiPublic: true })
  assert.equal(companions(open.repo, CONFIG, ['e2e']).length, 1)
})

test('private files of another repository stop the run', () => {
  const { api, repo } = setup()
  write(api.root, '.env', 'x')
  assert.throws(() => companions(repo, CONFIG, ['e2e'], [`api=${api.root}`]), refusal(/\.env/))
})

test('--with accepts only the right folder for a repository in use', () => {
  const { main, api, repo } = setup()
  for (const [tasks, value, pattern] of [
    [['e2e'], 'api', /name=folder/],
    [['e2e'], `web=${api.root}`, /"web"/],
    [['e2e'], `api=${main.root}`, /acme\/demo, not acme\/api/],
    [['test'], `api=${api.root}`, /none of these tasks/],
  ]) assert.throws(() => companions(repo, CONFIG, tasks, [value]), refusal(pattern), value)
})
