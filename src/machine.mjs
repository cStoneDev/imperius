import { UserError, run, tool } from './exec.mjs'
import { acquire } from './state.mjs'

// Another way to run: a machine reached over SSH, such as the one of a Codex cloud task. The code
// goes straight to it, through a bare repository that stands in for GitHub. The runner is the same.
const NAME = /^ssh:([A-Za-z0-9][A-Za-z0-9._@-]+)$/
const TIMEOUT = 120000
const OPTIONS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=30', '-o', 'ServerAliveInterval=30']

export const machineName = (text) => NAME.exec(String(text ?? ''))?.[1] ?? null

const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`
const folder = (repo) => repo.slug.replace('/', '-')

const CHECK = `set -e
command -v git >/dev/null || { echo 'git is not installed there' >&2; exit 1; }
node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 22 ? 1 : 0)' 2>/dev/null || { echo 'Node.js 22 or later is not installed there' >&2; exit 1; }
`

// A login shell, so it finds the programs the user would find. The script travels on stdin.
function remote(name, script) {
  try {
    return run('ssh', [...OPTIONS, name, 'bash -ls'], { input: script, timeout: TIMEOUT })
  } catch (error) {
    const reason = String(error.stderr || error.message).trim().split('\n').slice(-3).join('\n')
    throw new UserError(`Could not use ${name} over SSH: ${reason}\nCheck that \`ssh ${name}\` opens a terminal without asking anything.`)
  }
}

export const checkMachine = (name) => { remote(name, CHECK) }

// Returns the same repository with that machine in the place of GitHub.
export function openMachine(repo, name) {
  const dir = folder(repo)
  remote(name, `${CHECK}cd
mkdir -p .imperius/remotes .imperius/repos
[ -d .imperius/remotes/${dir}.git ] || git init -q --bare .imperius/remotes/${dir}.git
git -C .imperius/remotes/${dir}.git config receive.shallowUpdate true
[ -d .imperius/repos/${dir} ] || git init -q .imperius/repos/${dir}
git -C .imperius/repos/${dir} config remote.origin.url "$HOME/.imperius/remotes/${dir}.git"
git -C .imperius/repos/${dir} config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*'
`)
  const { cmd, prefix } = tool('ssh')
  return { ...repo, machine: name, remote: `${name}:.imperius/remotes/${dir}.git`, env: { GIT_SSH_COMMAND: [cmd, ...prefix, ...OPTIONS].map(quote).join(' '), GIT_SSH_VARIANT: 'ssh' } }
}

// Starts the runner and leaves it there on its own: a dropped connection does not stop it.
export async function startOnMachine(repo, run, { signal } = {}) {
  const release = await acquire(`ssh:${repo.machine}`, { signal, onWait: () => process.stderr.write('Waiting for another imperius run to finish on this machine...\n') })
  try {
    remote(repo.machine, `set -e
cd ~/.imperius/repos/${folder(repo)}
git fetch -q origin imperius/${run}
rm -f ../../runner-*.mjs
git show FETCH_HEAD:.imperius/runner.mjs > ../../runner-${run}.mjs
nohup setsid node "$HOME/.imperius/runner-${run}.mjs" ${run} > ../../last.log 2>&1 < /dev/null &
`)
    return { url: `ssh:${repo.machine}`, release }
  } catch (error) {
    release()
    throw error
  }
}
