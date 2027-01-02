import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify, stripVTControlCharacters } from 'node:util'
import { digest } from './digest.mjs'
import { UserError, git, isNetwork, tool } from './exec.mjs'
import { home } from './state.mjs'

const RUN = /^[0-9a-z]{8}-[0-9a-z]+$/
const QUERY_TIMEOUT = 60000

// Asynchronous and without retries: the loop is the retry, and `signal` must work at any moment.
// `suffixes` are the branches that end the wait: -s when the run starts, -r with its result.
// With `onProgress`, -s is also watched: it moves after every task, and it is gone if the run was stopped.
export async function waitFor(repo, run, { deadline, every = 15000, signal, suffixes = ['-r'], onProgress }) {
  const { cmd, prefix } = tool('git')
  const args = [...prefix, '-C', repo.root, 'ls-remote', '--exit-code', repo.remote ?? 'origin', ...[...suffixes, ...(onProgress ? ['-s'] : [])].map((suffix) => `refs/heads/imperius/${run}${suffix}`)]
  let last
  let missing = 0
  while (!signal?.aborted) {
    try {
      const { stdout } = await promisify(execFile)(cmd, args, {
        signal, windowsHide: true, env: { ...process.env, ...repo.env, GIT_TERMINAL_PROMPT: '0' },
        timeout: Math.min(QUERY_TIMEOUT, Math.max(5000, deadline - Date.now())),
      })
      if (suffixes.some((suffix) => stdout.includes(`imperius/${run}${suffix}\n`))) return true
      missing = 0
      const now = stdout.split('\t')[0]
      if (now !== last) await onProgress()
      last = now
    } catch (error) {
      // Not there yet, or the network is down. Git exits with 2 when it did connect and found nothing.
      if (onProgress && error.code === 2 && ++missing === 2) return false
    }
    const left = deadline - Date.now()
    if (left <= 0) break
    // Rejects only when `signal` aborts, which ends the loop.
    await sleep(Math.min(every, left), null, { signal }).catch(() => {})
  }
  return false
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function isResult(r) {
  return isObject(r) && typeof r.ok === 'boolean' && (r.error === null || typeof r.error === 'string')
    && typeof r.minutes === 'number' && (r.pr === null || isObject(r.pr))
    && Array.isArray(r.steps) && r.steps.every((s) => isObject(s) && typeof s.name === 'string' && typeof s.ok === 'boolean'
      && typeof s.seconds === 'number' && typeof s.timedOut === 'boolean' && typeof s.tail === 'string'
      && (s.attempts === undefined || Number.isInteger(s.attempts)))
    && Array.isArray(r.warnings) && r.warnings.every((w) => typeof w === 'string')
}

// The branch comes from the cloud and is not trusted: a throwaway index rejects paths such as
// `..` or `.git`, links are written as plain files and its .gitattributes are ignored.
function extract(root, commit, dir) {
  const temp = mkdtempSync(join(tmpdir(), 'imperius-index-'))
  try {
    const env = {
      ...process.env,
      GIT_INDEX_FILE: join(temp, 'index'),
      GIT_ATTR_SOURCE: git(root, ['hash-object', '-t', 'tree', '--stdin'], { input: '' }),
    }
    const safe = ['core.symlinks=false', 'core.autocrlf=false', 'core.protectNTFS=true', 'core.protectHFS=true', 'core.longpaths=true']
      .flatMap((setting) => ['-c', setting])
    git(root, [...safe, 'read-tree', commit], { env })
    git(root, [...safe, `--work-tree=${dir}`, 'checkout-index', '-a', '-f'], { env })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

// What the cloud says about a run that goes on. It is not trusted: only the tasks that were asked for count.
export function readProgress(repo, run, tasks) {
  const ref = `refs/imperius/${run}-s`
  try {
    git(repo.root, ['fetch', '-q', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--refmap=',
      repo.remote ?? 'origin', `+refs/heads/imperius/${run}-s:${ref}`], { env: { ...process.env, ...repo.env }, timeout: QUERY_TIMEOUT })
    const { steps } = JSON.parse(git(repo.root, ['log', '-1', '--format=%b', ref]))
    return steps.filter((step) => tasks.includes(step?.name) && typeof step.ok === 'boolean').map(({ name, ok, seconds }) => ({ name, ok, seconds: Number(seconds) }))
  } catch {
    return [] // only informative
  } finally {
    try { git(repo.root, ['update-ref', '-d', ref]) } catch { /* the fetch never created it */ }
  }
}

export function download(repo, run) {
  if (!RUN.test(run)) throw new UserError(`Invalid run id: ${clean(run)}`)
  const dir = join(home(), 'results', run)
  const ref = `refs/imperius/${run}`
  try {
    // An empty --refmap keeps the fetch from creating a remote-tracking branch as well.
    git(repo.root, ['fetch', '-q', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--refmap=',
      repo.remote ?? 'origin', `+refs/heads/imperius/${run}-r:${ref}`], { env: { ...process.env, ...repo.env } })
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    extract(repo.root, ref, dir)
  } catch (error) {
    throw Object.assign(new UserError(`Could not download the result of ${run}: ${clean(error.stderr || error.message).trim()}`), { network: isNetwork(error) })
  } finally {
    try { git(repo.root, ['update-ref', '-d', ref]) } catch { /* the fetch never created it */ }
  }
  let result
  try {
    result = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'))
  } catch {
    throw new UserError(`The result of ${run} has no readable result.json (${dir})`)
  }
  if (result?.version !== 1) throw new UserError(`The result of ${run} has an unsupported version (${dir})`)
  if (result.run !== run) throw new UserError(`The result downloaded for ${run} belongs to another run (${dir})`)
  if (!isResult(result)) throw new UserError(`The result of ${run} is malformed (${dir})`)
  return { dir, result }
}

// A finished run is not thrown away because the connection drops when its result is downloaded.
export async function collect(repo, run, { patience = 10 * 60000, every = 15000, signal, get = download } = {}) {
  for (const end = Date.now() + patience; ;) {
    try { return get(repo, run) } catch (error) {
      if (!error.network || signal?.aborted || Date.now() > end) throw error
    }
    await sleep(every, null, { signal }).catch(() => {})
  }
}

// Text from the cloud must not drive the terminal: no escape sequences, control characters
// or bidirectional overrides. Only newlines and tabs survive.
export function clean(text) {
  return stripVTControlCharacters(String(text).replace(/\x1b\][\s\S]*?(\x07|\x1b\\)/g, ''))
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
}

export const oneLine = (text) => clean(text).replace(/\s+/g, ' ').trim()

// The log comes from the cloud: its name is only used if it is a plain one.
export function readLog(dir, name, attempt) {
  const file = name.replace(':', '_')
  if (!/^[a-z][a-z0-9-]*(?:_[a-z][a-z0-9-]*)?$/.test(file)) return null
  try { return clean(readFileSync(join(dir, 'logs', `${file}${attempt ? `.attempt-${attempt}` : ''}.log`), 'utf8')) } catch { return null }
}

// What failed in a task, or in the first attempt of one that passed later.
function failure({ name, ok, tail }, dir) {
  const log = readLog(dir, name, ok ? 1 : 0) ?? (ok ? '' : tail)
  return (digest(clean(log)).join('\n') || (ok ? '' : clean(tail))).trimEnd()
}

const LINES = 40
const MATCHES = 20
const AROUND = 2

// What matters of a saved log: what failed, or how it ended.
export function showLog(dir, name, state) {
  const log = readLog(dir, name, state === 'flaky' ? 1 : 0)
  if (log === null) return 'There is no log.'
  return (state !== 'pass' && digest(log).join('\n')) || log.trimEnd().split('\n').slice(-LINES).join('\n')
}

// The lines with `text`, in any case, each with the ones around it.
export function grepLog(dir, name, text) {
  const log = readLog(dir, name)
  if (log === null) return 'There is no log.'
  const lines = log.trimEnd().split('\n')
  const found = lines.flatMap((line, i) => (line.toLowerCase().includes(text.toLowerCase()) ? [i] : []))
  if (!found.length) return `No line has "${clean(text)}".`
  const shown = new Set(found.slice(0, MATCHES).flatMap((i) => Array.from({ length: 2 * AROUND + 1 }, (_, k) => i - AROUND + k)))
  const output = []
  let last = -1
  for (const i of [...shown].filter((n) => n >= 0 && n < lines.length).sort((a, b) => a - b)) {
    if (output.length && i > last + 1) output.push('...')
    output.push(`${i + 1}${found.includes(i) ? ':' : '-'} ${lines[i].slice(0, 400)}`)
    last = i
  }
  if (found.length > MATCHES) output.push(`... and ${found.length - MATCHES} more lines with that text`)
  return output.join('\n')
}

export function summarize(result, dir) {
  const lines = []
  for (const step of result.steps) {
    lines.push(`${step.ok ? 'PASS' : 'FAIL'} ${oneLine(step.name)} (${Number(step.seconds)}s${step.timedOut ? ', timed out' : ''})${step.attempts > 1 ? (step.ok ? ` FLAKY: failed and then passed on attempt ${step.attempts}` : ` after ${step.attempts} attempts`) : ''}`)
    const tail = step.ok && !(step.attempts > 1) ? '' : failure(step, dir)
    if (tail) lines.push(tail.replace(/^/gm, '    '))
  }
  if (result.error !== null) lines.push(`ERROR ${oneLine(result.error)}`)
  for (const warning of result.warnings) lines.push(`WARNING ${oneLine(warning)}`)
  lines.push(`Details: ${dir}`)
  return lines.join('\n')
}

// 0 passed, 1 failed, 2 could not check. Anything inconsistent counts as not checked, and so does
// a pass that lacks one of the requested tasks.
export function exitCode(result, tasks = []) {
  const { ok, error, steps } = result
  if (error != null || !Array.isArray(steps) || steps.length === 0) return 2
  if (!steps.every((step) => typeof step?.ok === 'boolean')) return 2
  const passed = steps.every((step) => step.ok)
  if (ok !== passed) return 2
  if (passed && !tasks.every((name) => steps.some((step) => step.name === name))) return 2
  return passed ? 0 : 1
}
