import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { UserError, run, tool } from './exec.mjs'
import { acquire } from './state.mjs'

// Another way to run: a Codex Cloud task that the user created on the web. Codex only lets those
// write, so a task created from its command line could not even fetch the code.
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i
const TAKEN = 60000 // without news for this long, the order is assumed to have arrived
const BUSY = 120000

export const threadOf = (text) => (/^codex:/.test(String(text ?? '')) ? UUID.exec(text)?.[0].toLowerCase() ?? null : null)

export function checkCodex() {
  const attempt = (args, problem) => { try { return run('codex', args) } catch { throw new UserError(problem) } }
  const version = attempt(['--version'], 'Codex is not installed. Install its command line: https://learn.chatgpt.com/docs/developer-commands')
  attempt(['login', 'status'], 'You are not signed in to Codex. Run `codex login` with your ChatGPT account.')
  return version
}

function stop(child) {
  if (child.exitCode !== null || !child.pid) return
  // On Windows the program is behind a shell, which would die alone.
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  else child.kill('SIGKILL')
}

// Resolves once the task has the order. The program stays open only because closing it is not
// needed: if it loses the connection the task goes on, and the result arrives through GitHub.
function send(thread, text, signal) {
  const { cmd, prefix, shell } = tool('codex')
  const args = [...prefix, 'exec', 'resume', '--cloud', '--skip-git-repo-check', '--json', thread, '-']
  const options = { shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
  const child = shell ? spawn([cmd, ...args].join(' '), options) : spawn(cmd, args, options)
  return new Promise((resolve, reject) => {
    let output = ''
    let errors = ''
    const settle = (finish) => { clearTimeout(timer); signal?.removeEventListener('abort', abort); finish() }
    const timer = setTimeout(() => settle(() => resolve(child)), TAKEN)
    const abort = () => settle(() => { stop(child); reject(signal.reason) })
    signal?.addEventListener('abort', abort, { once: true })
    child.stdin.on('error', () => { /* it ended before reading: see close */ })
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      output = (output + chunk).slice(-20000)
      if (/"type":\s*"(turn\.started|item\.)/.test(output)) settle(() => resolve(child))
    })
    child.stderr.setEncoding('utf8').on('data', (chunk) => { errors = (errors + chunk).slice(-4000) })
    child.on('error', (error) => settle(() => reject(error)))
    child.on('close', () => settle(() => reject(new Error(errors.trim() || output.trim() || 'it ended without an answer'))))
    child.stdin.end(text)
  })
}

export async function startOnCodex(thread, text, { signal } = {}) {
  const release = await acquire(`codex:${thread}`, { signal, onWait: () => process.stderr.write('Waiting for another imperius run to finish in this task...\n') })
  try {
    for (const end = Date.now() + BUSY; ;) {
      try {
        const child = await send(thread, text, signal)
        return { url: `codex:${thread}`, release: () => { stop(child); release() } }
      } catch (error) {
        signal?.throwIfAborted()
        // The task takes a moment to close its previous turn.
        if (/already has an active turn/.test(error.message) && Date.now() < end) await sleep(5000, null, { signal })
        else if (error.code === 'ENOENT') throw new UserError('Codex is not installed. Install its command line and run `codex login`.')
        else throw new UserError(`Codex did not take the order: ${error.message.split('\n').slice(-4).join('\n')}\nCheck that \`codex login status\` is right and that the task still exists.`)
      }
    }
  } catch (error) {
    release()
    throw error
  }
}
