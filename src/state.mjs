import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { UserError } from './exec.mjs'

// Folder for local state: sessions, locks, worktrees and results.
export function home() {
  const { IMPERIUS_HOME, LOCALAPPDATA, XDG_STATE_HOME } = process.env
  const dir = IMPERIUS_HOME
    || (process.platform === 'win32' ? join(LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'imperius')
      : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support', 'imperius')
        : join(XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'imperius'))
  mkdirSync(dir, { recursive: true })
  return dir
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const generations = (dir) => readdirSync(dir).filter((name) => /^\d+$/.test(name)).map(Number)

function held(file) {
  try {
    const text = readFileSync(file, 'utf8')
    if (text === 'free') return false
    // No run lasts this long: its owner died and another program may have its pid now.
    if (Date.now() - statSync(file).mtimeMs > 3 * 3600000) return false
    const pid = Number(text)
    // Empty: its owner has created it and is about to write the pid.
    if (!Number.isInteger(pid) || pid <= 0) return Date.now() - statSync(file).mtimeMs < 10000
    process.kill(pid, 0)
    return true
  } catch (error) {
    // No such process means a dead owner. Anything else: assume it is held and look again.
    return error.code !== 'ESRCH'
  }
}

// A lock is a folder of numbered files and the highest number owns it. Taking over a free or dead
// lock means creating the next number exclusively, so only one process can win. The highest file is
// never deleted: that way no process can remove a lock that another one has just taken.
function tryAcquire(key) {
  const dir = join(home(), 'locks', encodeURIComponent(key))
  mkdirSync(dir, { recursive: true })
  const top = Math.max(0, ...generations(dir))
  if (top && held(join(dir, String(top)))) return null
  const mine = top + 1
  const file = join(dir, String(mine))
  try {
    writeFileSync(file, String(process.pid), { flag: 'wx' })
  } catch (error) {
    if (['EEXIST', 'EPERM'].includes(error.code)) return null
    throw error
  }
  const all = generations(dir)
  // Someone went further while we were looking: our number is stale.
  if (Math.max(...all) > mine) {
    rmSync(file, { force: true })
    return null
  }
  for (const old of all) {
    if (old >= mine) continue
    try { rmSync(join(dir, String(old)), { force: true }) } catch { /* removed by the next owner */ }
  }
  let released = false
  return () => {
    if (released) return
    released = true
    writeFileSync(file, 'free')
  }
}

export function isFree(key) {
  const release = tryAcquire(key)
  release?.()
  return !!release
}

// Waits for the lock. Resolves to the function that releases it.
export async function acquire(key, { signal, poll = 500, onWait } = {}) {
  for (let waited = false; ; waited = true) {
    signal?.throwIfAborted()
    const release = tryAcquire(key)
    if (release) return release
    if (!waited) onWait?.()
    await sleep(poll)
  }
}

const sessionsFile = () => join(home(), 'sessions.json')

export function readSessions() {
  let text
  try {
    text = readFileSync(sessionsFile(), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new UserError(`${sessionsFile()} is not valid JSON. Fix or delete it.`)
  }
}

// Read, change and write back under a lock, replacing the file in one step.
export function updateSessions(change) {
  let release
  for (const end = Date.now() + 30000; !(release = tryAcquire('sessions-file')); pause(10)) {
    if (Date.now() > end) throw new UserError(`Another imperius process is holding ${sessionsFile()}.`)
  }
  try {
    const sessions = readSessions()
    change(sessions)
    const temporary = `${sessionsFile()}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify(sessions, null, 2))
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(temporary, sessionsFile())
        break
      } catch (error) {
        // Windows refuses to replace a file while someone is reading it.
        if (attempt === 100 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
        pause(10)
      }
    }
  } finally {
    release()
  }
}
