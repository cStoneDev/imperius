import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { UserError } from './exec.mjs'

export const FILE = 'imperius.json'
// Commands, plus the steps the runner adds on its own.
export const RESERVED = ['ci', 'prs', 'init', 'doctor', 'connect', 'close', 'status', 'stop', 'help', 'version', 'install', 'merge']
const KEYS = ['install', 'services', 'env', 'tasks', 'ci', 'artifacts', 'timeout', 'statusContext', 'repos']
const SERVICES = ['postgres', 'redis']
const MAX_MINUTES = 110

const fail = (text) => { throw new UserError(`${FILE}: ${text}`) }
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const isText = (x) => typeof x === 'string' && x.trim() !== ''

function minutes(value, where) {
  if (!Number.isFinite(value) || value < 1 || value > MAX_MINUTES) fail(`${where} must be a number of minutes from 1 to ${MAX_MINUTES}`)
  return value
}
function textList(value, where) {
  if (!Array.isArray(value) || !value.every(isText)) fail(`"${where}" must be a list of strings`)
  return value
}
function knownKeys(object, allowed, where) {
  for (const key of Object.keys(object)) if (!allowed.includes(key)) fail(`unknown key "${key}"${where}. Allowed: ${allowed.join(', ')}`)
}

// Other repositories that tasks may need: { name: "owner/repository" } or { name: { repo, install } }.
function parseRepos(raw) {
  if (!isObject(raw)) fail('"repos" must map names to repositories')
  return Object.fromEntries(Object.entries(raw).map(([name, value]) => {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) fail(`repository "${name}" must use lowercase letters, digits and dashes, starting with a letter`)
    const { repo, install = null, ...rest } = isText(value) ? { repo: value } : isObject(value) ? value : {}
    knownKeys(rest, ['repo', 'install'], ` in repository "${name}"`)
    if (!isText(repo) || !/^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/.test(repo)) fail(`repository "${name}" must be written as owner/name`)
    if (install !== null && !isText(install)) fail(`"install" of repository "${name}" must be a command`)
    return [name, { repo, install }]
  }))
}

export function parseConfig(text) {
  let raw
  try { raw = JSON.parse(text) } catch (error) { fail(`not valid JSON (${error.message})`) }
  if (!isObject(raw)) fail('must be a JSON object')
  knownKeys(raw, KEYS, '')
  const { install = null, services = [], env = {}, artifacts = [], timeout = 60, statusContext = 'imperius' } = raw
  const repos = parseRepos(raw.repos ?? {})

  if (!isObject(raw.tasks) || !Object.keys(raw.tasks).length) fail('"tasks" needs at least one task')
  const tasks = {}
  for (const [name, value] of Object.entries(raw.tasks)) {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) fail(`task "${name}" must use lowercase letters, digits and dashes, starting with a letter`)
    if (RESERVED.includes(name)) fail(`"${name}" is a reserved name and cannot be a task`)
    const task = isText(value) ? { run: value } : value
    if (!isObject(task) || !isText(task.run)) fail(`task "${name}" needs a command`)
    knownKeys(task, ['run', 'timeout', 'repos'], ` in task "${name}"`)
    const uses = [...new Set(textList(task.repos ?? [], 'repos'))]
    for (const other of uses) if (!Object.hasOwn(repos, other)) fail(`task "${name}" uses "${other}", which is not in "repos"`)
    tasks[name] = { run: task.run, timeout: minutes(task.timeout ?? 20, `"timeout" of task "${name}"`), repos: uses }
  }

  const ci = textList(raw.ci ?? Object.keys(tasks), 'ci')
  if (!ci.length) fail('"ci" cannot be empty')
  for (const name of ci) if (!Object.hasOwn(tasks, name)) fail(`"ci" names "${name}", which is not a task`)
  if (install !== null && !isText(install)) fail('"install" must be a command')
  for (const name of textList(services, 'services')) if (!SERVICES.includes(name)) fail(`unknown service "${name}". Available: ${SERVICES.join(', ')}`)
  if (!isObject(env) || !Object.values(env).every((x) => typeof x === 'string')) fail('"env" must map names to strings')
  for (const name of Object.keys(env)) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail(`"${name}" is not a valid variable name`)
  if (!isText(statusContext)) fail('"statusContext" must be a string')
  return {
    install, services, env, tasks, ci: [...new Set(ci)],
    artifacts: textList(artifacts, 'artifacts'), timeout: minutes(timeout, '"timeout"'), statusContext, repos,
  }
}

const NODE = [
  ['pnpm-lock.yaml', 'pnpm', 'pnpm install --frozen-lockfile'],
  ['yarn.lock', 'yarn', 'yarn install --frozen-lockfile'],
  ['bun.lock', 'bun', 'bun install --frozen-lockfile'],
  ['bun.lockb', 'bun', 'bun install --frozen-lockfile'],
  ['package-lock.json', 'npm', 'npm ci'],
]
const SCRIPTS = [['lint', 'lint'], ['typecheck', 'typecheck'], ['test', 'test'], ['build', 'build'], ['test:e2e', 'e2e']]

// A starting imperius.json for the project in `dir`.
export function proposeConfig(dir) {
  const has = (file) => existsSync(join(dir, file))
  if (has('package.json')) {
    const { scripts = {} } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const [, manager, install] = NODE.find(([lock]) => has(lock)) ?? [null, 'npm', 'npm install']
    const tasks = {}
    for (const [script, name] of SCRIPTS) if (isText(scripts[script])) tasks[name] = script === 'test' && manager !== 'bun' ? `${manager} test` : `${manager} run ${script}`
    const ci = Object.keys(tasks).filter((name) => name !== 'e2e')
    if (ci.length) return { install, tasks, ci }
  }
  if (has('pyproject.toml')) return { install: 'pip install -e . pytest', tasks: { test: 'python3 -m pytest' } }
  if (has('go.mod')) return { tasks: { test: 'go test ./...', build: 'go build ./...' } }
  if (has('Cargo.toml')) return { tasks: { test: 'cargo test', build: 'cargo build' } }
  return { tasks: { test: 'echo "replace me" && exit 1' } }
}
