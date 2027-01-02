import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { MAX_SHARDS } from './config.mjs'
import { run as runProgram, tool, UserError } from './exec.mjs'
import { threadOf } from './codex.mjs'
import { machineName } from './machine.mjs'
import { acquire, home, isFree, readSessions, updateSessions } from './state.mjs'

const RUN = /^[0-9a-z]{8}-[0-9a-z]{1,12}$/
const ID = /^(session|cse)_[A-Za-z0-9]{20,64}$/
const SEND_TIMEOUT = 120000
// How many times longer to wait when a person has to answer the trust question.
const PATIENCE = 4
const CREATE_ARGS = ['--model', 'sonnet', '--effort', 'low', '--cloud']
const RUNNER_ONLY = 'You are only a test runner: do not edit files, do not commit, do not open or comment on pull requests and do not diagnose failures. If a command cannot start, paste the exact error and stop.'

const urlOf = (id) => (machineName(id) || threadOf(id) ? id : `https://claude.ai/code/${id}`)

// Terminal control sequences: OSC (links, titles), CSI (colors, cursor) and two-character escapes.
const ANSI = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-_])/g
const BREAK = '(?:[ \\t]*\\r?\\n[ \\t]*)?'
const PREFIX = new RegExp(['session_', 'cse_'].map((p) => [...p].join(BREAK)).join('|'), 'g')

// Finds a session id in an id, a link or what a terminal shows, where lines may be wrapped.
export function parseSessionId(text) {
  const clean = String(text ?? '').replace(ANSI, '')
  for (const match of clean.matchAll(PREFIX)) {
    let body = ''
    let rest = clean.slice(match.index + match[0].length)
    for (;;) {
      const part = /^[A-Za-z0-9]*/.exec(rest)[0]
      body += part
      rest = rest.slice(part.length)
      // A short id continues on the next line, and so does one whose tail is followed by "?".
      const wrap = /^[ \t]*\r?\n[ \t]*(?=([A-Za-z0-9]+)(\??))/.exec(rest)
      if (!wrap || (body.length >= 24 && !wrap[2])) break
      rest = rest.slice(wrap[0].length)
    }
    const id = match[0].replace(/\s/g, '') + body
    if (ID.test(id)) return id
  }
  return null
}

// One line and no double quotes: Windows PowerShell 5.1 would break them.
export function order(repo, run) {
  if (!RUN.test(run)) throw new UserError(`Invalid run id: ${run}`)
  // The session starts in the repository. Its folder is not always named after it.
  const command = `git fetch -q origin imperius/${run} && git show FETCH_HEAD:.imperius/runner.mjs > /tmp/imperius-${run}.mjs && node /tmp/imperius-${run}.mjs ${run}`
  return `Run this command in the background with a timeout of 7200000 ms, wait for it to finish without polling and reply only with its last line: ${command}`
}

export const codexOrder = (repo, run) => `${RUNNER_ONLY} ${order(repo, run).replace(/^.*?last line: /, 'Run this exact command from the repository. It may take up to two hours: keep waiting until it ends, do not start it twice, and reply only with its last line: ')}`

export const firstPrompt = (repo, run) => `${RUNNER_ONLY} ${order(repo, run)}`

// The conversation that runs imperius, in Claude Code, Codex or OpenCode. Each has its own cloud session.
export const caller = () => process.env.CLAUDE_CODE_SESSION_ID || process.env.CODEX_THREAD_ID || process.env.OPENCODE_SESSION_ID || 'terminal'

const localKey = (repo) => `${caller()}:${repo.slug}`
const linkedKey = (repo) => `connected:${repo.slug}`

const save = (key, repo, id) => updateSessions((all) => {
  all[key] = { id, slug: repo.slug, created: new Date().toISOString() }
})

export function connect(repo, link) {
  const thread = threadOf(link)
  const id = thread ? `codex:${thread}` : machineName(link) ? link : parseSessionId(link)
  if (!id) throw new UserError('That is not a cloud session link. Copy it from claude.ai/code: it contains session_ or cse_. For a Codex Cloud task, use codex:ID, and for a machine reached over SSH, ssh:NAME.')
  save(linkedKey(repo), repo, id)
  return urlOf(id)
}

// What is connected to this repository that is not Claude. It goes before any Claude session.
export const connectedThread = (repo) => threadOf(readSessions()[linkedKey(repo)]?.id)
export const connectedMachine = (repo) => machineName(readSessions()[linkedKey(repo)]?.id)

// Sessions of this local session and the ones connected by hand, or every saved one with `all`.
export function listSessions({ all = false, repo } = {}) {
  const mine = `${caller()}:`
  return Object.entries(readSessions())
    .filter(([key, s]) => (all || key.startsWith(mine) || key.startsWith('connected:')) && (!repo || s.slug === repo.slug))
    .map(([key, s]) => ({ key, ...s, url: urlOf(s.id) }))
}

export function forget(keys) {
  updateSessions((all) => { for (const key of keys) delete all[key] })
}

// `claude -p` prints {ok, session_id, url} or {ok: false, session_id, error}, also when it fails.
function reply(output) {
  const text = String(output ?? '').trim()
  for (const candidate of [text, ...text.split('\n').reverse()]) {
    try {
      const value = JSON.parse(candidate)
      if (typeof value?.ok === 'boolean') return value
    } catch { /* not JSON */ }
  }
}

// True if the session took the message, false if it says it cannot. Anything else is unknown, and
// sending the order somewhere else could run it twice.
function send(id, text) {
  let output
  let failure
  try {
    output = runProgram('claude', ['-p', '--cloud', id, '--output-format', 'json'], { input: text, timeout: SEND_TIMEOUT })
  } catch (error) {
    output = error.stdout
    failure = String(error.stderr || error.message).trim().split('\n').pop()
  }
  const answer = reply(output)
  if (answer && (!answer.ok || !failure)) return answer.ok
  throw new UserError(`Cannot tell whether the order reached ${urlOf(id)}, so it is not sent again. ${failure || String(output).slice(-300)}\nCheck the session and your connection, then retry. To stop using it: imperius close --done`)
}

function creationError(cwd, output) {
  const tail = String(output).replace(ANSI, '').trim().split('\n').slice(-8).join('\n')
  const trust = /trust/i.test(tail)
    ? `\nClaude Code is asking whether to trust this folder. Accept it once: run \`claude\` in\n  ${cwd}\nanswer the question, exit and run imperius again.\n`
    : ''
  return new UserError(`Could not create the cloud session automatically.${tail ? `\n${tail}` : ''}\n${trust}
To create it by hand, run this in ${cwd}
  claude ${CREATE_ARGS.join(' ')} "${RUNNER_ONLY} Wait for the first command."
Then connect it from your repository:
  imperius connect <link>`)
}

// A session connected by hand means that they cannot be created here, so there is only one.
export const canSplit = (repo) => { const all = readSessions(); return !all[linkedKey(repo)] || !!all[localKey(repo)] }

// The first session that nobody is using, or one that is still to be created. If all are busy, the first.
function freeKey(own, linked) {
  const sessions = readSessions()
  const keys = Array.from({ length: MAX_SHARDS }, (_, i) => (i ? `${own}#${i + 1}` : own))
  return keys.find((key) => isFree((sessions[key] ?? (key === own ? sessions[linked] : null))?.id ?? key)) ?? own
}

// Picks a session (own, connected, new), locks it and sends it the order.
// The caller releases the lock when the run is over.
export async function dispatch(repo, run, { createDir, signal, timeout = 120000, launch = launchSystem, parallel = false } = {}) {
  const text = order(repo, run)
  const onWait = () => process.stderr.write('Waiting for another imperius run to finish with this session...\n')
  const lock = (key) => acquire(key, { signal, onWait })
  for (;;) {
    const own = parallel ? freeKey(localKey(repo), linkedKey(repo)) : localKey(repo)
    const keys = own === localKey(repo) ? [own, linkedKey(repo)] : [own]
    const sessions = readSessions()
    const key = keys.find((k) => sessions[k])
    if (key) {
      const { id } = sessions[key]
      if (!ID.test(id)) {
        forget([key])
        continue
      }
      const release = await lock(id)
      let sent = false
      try {
        // It may have been replaced or forgotten while we waited.
        if (readSessions()[key]?.id !== id) continue
        signal?.throwIfAborted()
        sent = send(id, text)
        if (sent) return { id, url: urlOf(id), release }
        updateSessions((all) => { if (all[key]?.id === id) delete all[key] })
      } finally {
        if (!sent) release()
      }
      continue
    }

    const releaseKey = await lock(own)
    try {
      const now = readSessions()
      if (keys.some((k) => now[k])) continue
      const cwd = await createDir()
      const output = await launch({ cwd, prompt: firstPrompt(repo, run), timeout, signal })
      signal?.throwIfAborted()
      const id = parseSessionId(output)
      if (!id) throw creationError(cwd, output)
      // Locked before it is saved, so nobody else can take it first.
      const release = await lock(id)
      save(own, repo, id)
      return { id, url: urlOf(id), release }
    } finally {
      releaseKey()
    }
  }
}

const readText = (file) => {
  try { return readFileSync(file, 'utf8') } catch { return '' }
}

// Windows: launch.ps1 runs claude in its own minimized window and copies what the window shows to a
// file. Creating the stop file makes it close that window, and only that one.
function openWindow({ cwd, prompt, timeout }) {
  const dir = join(home(), `window-${process.pid}-${Date.now()}`)
  mkdirSync(dir)
  const job = join(dir, 'job.json')
  const out = join(dir, 'screen.txt')
  const stop = join(dir, 'stop')
  const { cmd, prefix } = tool('claude')
  writeFileSync(job, JSON.stringify({ command: [cmd, ...prefix], args: [...CREATE_ARGS, prompt], cwd, out, stop, timeout: timeout * (1 + PATIENCE) + 10000 }))
  const read = () => {
    const [head, ...lines] = readText(out).replace(/^\uFEFF/, '').split(/\r?\n/)
    return { text: lines.join('\n'), done: head === 'done' }
  }
  const remove = () => rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'launch.ps1'), '-Job', job], { stdio: 'ignore', windowsHide: true })
  } catch (error) {
    remove()
    return { read: () => ({ text: error.message, done: true }), close() {} }
  }
  return {
    read,
    async close() {
      writeFileSync(stop, '')
      for (let i = 0; i < 100 && !read().done; i++) await sleep(100)
      remove()
    },
  }
}

const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`

// Linux and macOS: `script` gives claude a pseudoterminal and copies it to our pipe.
function openPty({ cwd, prompt }) {
  const { cmd, prefix } = tool('claude')
  const command = [cmd, ...prefix, ...CREATE_ARGS]
  const mac = process.platform === 'darwin'
  const args = mac
    ? ['-q', '/dev/null', ...command, prompt]
    : ['-qec', `stty cols 200 rows 50 2>/dev/null; ${command.map(quote).join(' ')} "$IMPERIUS_PROMPT"`, '/dev/null']
  // A closed stdin would reach claude as end of input on Linux; macOS refuses a pipe there.
  const child = spawn('script', args, { cwd, detached: true, env: { ...process.env, IMPERIUS_PROMPT: prompt }, stdio: [mac ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
  let text = ''
  let done = false
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (chunk) => { text += chunk })
  child.on('error', (error) => { text += error.message; done = true })
  child.on('close', () => { done = true })
  const kill = (signal) => {
    try { process.kill(-child.pid, signal) } catch { /* already gone */ }
  }
  return {
    read: () => ({ text, done }),
    async close() {
      if (done || !child.pid) return
      kill('SIGTERM')
      for (let i = 0; i < 20 && !done; i++) await sleep(100)
      if (!done) kill('SIGKILL')
    },
  }
}

// Runs `claude --cloud <prompt>` in a real terminal, which creating a session requires, and returns
// what it printed. It gives up after `timeout` and closes only what it opened.
export async function launchSystem({ cwd, prompt, timeout, signal }) {
  signal?.throwIfAborted()
  const terminal = (process.platform === 'win32' ? openWindow : openPty)({ cwd, prompt, timeout })
  let end = Date.now() + timeout
  let found = false
  let warned = false
  try {
    for (;;) {
      signal?.throwIfAborted()
      const { text, done } = terminal.read()
      if (done) return text
      // The link is there; leave claude a moment to finish on its own.
      if (!found && parseSessionId(text)) {
        found = true
        end = Math.min(end, Date.now() + 5000)
      }
      if (!found && !warned && /trust/i.test(text)) {
        warned = true
        // Only Windows shows the question in a window that can be answered.
        const answerable = process.platform === 'win32'
        if (answerable) end += timeout * PATIENCE
        const where = answerable ? ` Answer in the minimized window within ${Math.round(timeout * (1 + PATIENCE) / 60000)} minutes.` : ''
        process.stderr.write(`Claude Code is asking whether to trust ${cwd}.${where}\n`)
      }
      if (Date.now() >= end) return text
      await sleep(200)
    }
  } finally {
    await terminal.close()
  }
}
