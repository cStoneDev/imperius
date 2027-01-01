import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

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
