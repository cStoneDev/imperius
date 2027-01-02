import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

// Inside a git hook these point git at the user's own worktree and index, whatever folder we ask for.
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE', 'GIT_IMPLICIT_WORK_TREE', 'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE', 'GIT_REPLACE_REF_BASE', 'GIT_NO_REPLACE_OBJECTS']) delete process.env[name]
// Windows would otherwise prefer a git.exe or claude.cmd lying in the repository over the real one.
process.env.NoDefaultCurrentDirectoryInExePath = '1'
// Only github.com is supported, even if gh is set up for another server.
process.env.GH_HOST = 'github.com'

// A problem the user can act on: printed without a stack trace, exit code 2.
export class UserError extends Error {}

const NETWORK = /unable to access|Recv failure|Could not resolve|timed out|connection (was )?reset|early EOF|hung up|TLS|HTTP 50\d|error connecting/i
const RETRIES = 3
export const isNetwork = (error) => NETWORK.test(String(error.stderr))

// The ssh of Git for Windows does not see the keys kept by the Windows agent, and this one does.
const WINDOWS_SSH = `${process.env.SystemRoot?.replaceAll('\\', '/')}/System32/OpenSSH/ssh.exe`

// Test seam: IMPERIUS_CLAUDE_CMD, IMPERIUS_GH_CMD, IMPERIUS_SSH_CMD and IMPERIUS_CODEX_CMD hold a JSON array that replaces the program.
// On Windows `claude` and `codex` may be .cmd files, which only a shell can start. Arguments that go through
// that shell must be constants or validated identifiers; free text travels on stdin.
export function tool(name) {
  const custom = process.env[`IMPERIUS_${name.toUpperCase()}_CMD`]
  if (custom) {
    const [cmd, ...prefix] = JSON.parse(custom)
    return { cmd, prefix, shell: false }
  }
  if (name === 'ssh' && process.platform === 'win32' && existsSync(WINDOWS_SSH)) return { cmd: WINDOWS_SSH, prefix: [], shell: false }
  return { cmd: name, prefix: [], shell: ['claude', 'codex'].includes(name) && process.platform === 'win32' }
}

// Runs a program and returns its trimmed stdout. Only git and gh are retried, and only when the
// network drops: repeating the same push or status is harmless.
export function run(name, args, options = {}) {
  const { cmd, prefix, shell } = tool(name)
  for (let attempt = 0; ; attempt++) {
    try {
      // With a shell, Node wants the whole command as one string.
      const command = shell ? [[cmd, ...args].join(' '), []] : [cmd, [...prefix, ...args]]
      return execFileSync(...command, {
        encoding: 'utf8', maxBuffer: 256 << 20, windowsHide: true, shell,
        stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], ...options,
      }).trimEnd()
    } catch (error) {
      if (attempt === RETRIES || !['git', 'gh'].includes(name) || !isNetwork(error)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, (attempt + 1) * 2000)
    }
  }
}

export const git = (dir, args, options) => run('git', ['-C', dir, ...args], options)
