import { createHash } from 'node:crypto'
import { existsSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { UserError, git, run } from './exec.mjs'
import { home } from './state.mjs'

const GITHUB_HOSTS = ['github.com', 'ssh.github.com']
const NOT_GITHUB = 'The origin remote is not a GitHub repository URL.'

// The host an ssh alias points to, as ssh itself would resolve it.
export function sshHost(alias) {
  try {
    return /^hostname (\S+)/m.exec(run('ssh', ['-G', alias]))?.[1] ?? alias
  } catch {
    return alias
  }
}

// Error messages never include the URL: it may carry a token.
export function parseRemote(url, resolve = sshHost) {
  const full = /^(https?|ssh):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(url)
  // scp-like syntax: [user@]host:path. A one-letter host is a Windows drive.
  const scp = !full && /^(?:[^@/\\]*@)?([^/\\:@]{2,}):(?!\/\/)(.+)$/.exec(url)
  if (!full && !scp) throw new UserError(NOT_GITHUB)
  const [host, path] = full ? [full[2], full[3]] : [scp[1], scp[2]]
  const isSsh = !full || full[1].toLowerCase() === 'ssh'
  const real = isSsh && !host.startsWith('-') ? resolve(host) : host
  const match = /^\/?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(path)
  if (host.startsWith('-') || !GITHUB_HOSTS.includes(real.toLowerCase()) || !match
    || match.slice(1).some((part) => part === '.' || part === '..')) throw new UserError(NOT_GITHUB)
  return { owner: match[1], name: match[2] }
}

// `git config` gives the URL as written; `remote get-url` would apply insteadOf rewrites.
export const originUrl = (dir) => git(dir, ['config', '--get', 'remote.origin.url'])

// A push goes to every push URL, after git's own rewrites. All of them must be the repository whose
// visibility is checked. Paths on this computer are fine: nothing leaves it.
function checkDestinations(root, slug) {
  const urls = [['--push', '--all'], ['--all']].flatMap((which) => git(root, ['remote', 'get-url', ...which, 'origin']).split('\n'))
  for (const url of urls) {
    if (/^file:\/\/(localhost)?\/(?!\/)/i.test(url)) continue
    let target
    try { target = parseRemote(url) } catch { /* not GitHub */ }
    if (!target || `${target.owner}/${target.name}`.toLowerCase() !== slug.toLowerCase()) {
      throw new UserError(`The origin remote also sends to a place other than ${slug}, where your code could be visible. Check \`git remote -v\`.`)
    }
  }
}

export function openRepo(cwd) {
  let root
  try {
    root = realpathSync.native(git(cwd, ['rev-parse', '--show-toplevel']))
  } catch {
    throw new UserError(`${cwd} is not inside a git repository with a working tree.`)
  }
  let url
  try {
    url = originUrl(root)
  } catch {
    throw new UserError('This repository has no "origin" remote. Imperius needs one on GitHub.')
  }
  const { owner, name } = parseRemote(url)
  const slug = `${owner}/${name}`
  checkDestinations(root, slug)
  let info
  try {
    info = JSON.parse(run('gh', ['api', `repos/${slug}`]))
  } catch (error) {
    throw new UserError(`Could not read ${slug} with the GitHub CLI (check \`gh auth status\`): ${String(error.stderr || error.message).trim()}`)
  }
  if (info.full_name.toLowerCase() !== slug.toLowerCase()) {
    throw new UserError(`${slug} is now ${info.full_name}. Update the remote: git remote set-url origin https://github.com/${info.full_name}.git`)
  }
  return { root, owner, name, slug, defaultBranch: info.default_branch, isPublic: !info.private }
}

const commonDir = (dir) => realpathSync.native(git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']))

// An existing folder is reused only if it is still a working worktree of this same clone.
function isWorktreeOf(dir, repo) {
  // Without its own .git, git would look for a repository in the parent folders.
  if (!existsSync(join(dir, '.git'))) return false
  try {
    return commonDir(dir) === commonDir(repo.root)
  } catch {
    return false
  }
}

// A permanent checkout of the default branch that belongs to Imperius, one per clone, so that its
// path stays the same between runs and Claude Code only asks once whether to trust it. The user's own working tree is never used.
export function cleanWorktree(repo) {
  const id = createHash('sha256').update(commonDir(repo.root)).digest('hex').slice(0, 8)
  const dir = join(home(), 'worktrees', `${repo.owner}-${repo.name}-${id}`)
  const remoteRef = `refs/remotes/origin/${repo.defaultBranch}`
  // Keeps the user's hooks out of a folder they do not work in.
  const quiet = ['-c', `core.hooksPath=${join(home(), 'no-hooks')}`]
  git(repo.root, ['fetch', '--quiet', '--no-recurse-submodules', 'origin', `+refs/heads/${repo.defaultBranch}:${remoteRef}`])
  if (isWorktreeOf(dir, repo)) {
    git(dir, [...quiet, 'checkout', '--quiet', '--force', '--detach', remoteRef])
  } else {
    rmSync(dir, { recursive: true, force: true })
    git(repo.root, [...quiet, 'worktree', 'add', '--quiet', '--force', '--detach', dir, remoteRef])
  }
  return dir
}
