import { copyFileSync, existsSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { UserError, git } from './exec.mjs'
import { home } from './state.mjs'

// Files that usually hold secrets. `.env.example` is the one exception.
const PRIVATE = /(^|\/)(\.env(?!\.example$)[^/]*|[^/]*\.(pem|key|p12|pfx)|[^/]*\.tfvars(\.json)?|id_(rsa|dsa|ecdsa|ed25519)|credentials|[^/]*(credentials|service-account)[^/]*\.json)$/i

const DAY = 24 * 60 * 60 * 1000
const BRANCH = /^imperius\/[0-9a-z]{8}-([0-9a-z]{8})(-[rs])?$/

const IDENTITY = {
  GIT_AUTHOR_NAME: 'imperius', GIT_AUTHOR_EMAIL: 'imperius@localhost',
  GIT_COMMITTER_NAME: 'imperius', GIT_COMMITTER_EMAIL: 'imperius@localhost',
}

// Runs `work` with a git function bound to a throwaway index, so the user's index is never written.
function withIndex(repo, work, extra = {}) {
  const index = join(home(), `index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  const env = { ...process.env, ...IDENTITY, ...extra, GIT_INDEX_FILE: index }
  const config = ['-c', `core.hooksPath=${join(home(), 'no-hooks')}`, '-c', 'core.safecrlf=false']
  try {
    return work((args, options) => git(repo.root, [...config, ...args], { env, ...options }), index)
  } finally {
    rmSync(index, { force: true })
  }
}

// The newest first-parent ancestor of HEAD that origin already has.
function pushedBase(repo) {
  // Asked to GitHub itself: the local origin/* may keep branches that are gone.
  const heads = git(repo.root, ['ls-remote', '--heads', 'origin']).split('\n').filter((line) => line && !line.includes('\trefs/heads/imperius/')).map((line) => line.split('\t')[0])
  // Brings the commits that are missing here, and only them: the user's origin/* stay as they are.
  const missing = heads.length ? git(repo.root, ['cat-file', '--batch-check'], { input: `${heads.join('\n')}\n` }).split('\n').filter((line) => line.endsWith(' missing')).map((line) => line.split(' ')[0]) : []
  if (missing.length) git(repo.root, ['fetch', '--quiet', '--no-tags', '--no-prune', '--no-recurse-submodules', '--no-write-fetch-head', '--refmap=', '--stdin', 'origin'], { input: `${[...new Set(missing)].join('\n')}\n` })
  let history
  try {
    history = git(repo.root, ['rev-list', '--first-parent', 'HEAD']).split('\n')
  } catch {
    throw new UserError('This repository has no commits yet, so nothing has been pushed.')
  }
  const unpushed = new Set(git(repo.root, ['rev-list', '--ignore-missing', '--stdin'], { input: `HEAD\n${heads.map((sha) => `^${sha}\n`).join('')}` }).split('\n'))
  const base = history.find((commit) => !unpushed.has(commit))
  if (!base) throw new UserError('Nothing from this branch has been pushed to origin yet. Push a first commit and try again.')
  return base
}

export function rejectUnsupported(repo, tree) {
  const entries = git(repo.root, ['ls-tree', '-r', '-z', '--full-tree', tree]).split('\0').filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t')
      const [mode, , sha] = line.slice(0, tab).split(' ')
      return { mode, sha, path: line.slice(tab + 1) }
    })
  const submodules = entries.filter((e) => e.mode === '160000')
  if (submodules.length) {
    throw new UserError(`Submodules and nested repositories are not supported:\n${submodules.map((e) => e.path).join('\n')}`)
  }
  for (const { path, sha } of entries) {
    if (!/(^|\/)\.gitattributes$/.test(path)) continue
    if (/^(?!\s*#).*\sfilter=lfs(\s|$)/m.test(git(repo.root, ['cat-file', 'blob', sha]))) {
      throw new UserError(`Git LFS is not supported (see ${path}).`)
    }
  }
}

// Files the user told git to ignore changes in (assume-unchanged, skip-worktree) and that do differ.
function hiddenEdits(repo, indexed) {
  const flagged = new Map(indexed(['ls-files', '-v', '-s', '-z', '--full-name', ':/']).split('\0').filter((line) => /^(S|[a-z]) /.test(line))
    .map((line) => { const [meta, path] = line.split('\t'); return [path, meta.split(' ')[2]] })
    .filter(([path]) => !path.includes('\n') && existsSync(join(repo.root, path))))
  if (!flagged.size) return []
  const hashes = indexed(['hash-object', '--stdin-paths'], { input: [...flagged.keys()].join('\n') }).split('\n')
  return [...flagged].filter(([, sha], i) => sha !== hashes[i]).map(([path]) => path)
}

function treeIn(repo, indexed, index) {
  const real = git(repo.root, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])
  if (existsSync(real)) {
    // Starting from the user's index keeps sparse checkouts and staged ignored files. Its time
    // is kept too: git compares it with file times to notice edits made in the same instant.
    const { atime, mtime } = statSync(real)
    copyFileSync(real, index)
    utimesSync(index, atime, mtime)
  }
  indexed(['add', '-A', '--', ':/'])
  return indexed(['write-tree'])
}

// Identifies the files as they are on disk now, without asking GitHub anything.
export const treeOf = (repo) => withIndex(repo, (indexed, index) => treeIn(repo, indexed, index))

// Which of these tasks check something that differs from the default branch. Those without "paths" always do.
export function affected(repo, tree, base, tasks, config) {
  let from = base
  try { from = git(repo.root, ['merge-base', 'HEAD', `refs/remotes/origin/${repo.defaultBranch}`]) } catch { /* never fetched: the last pushed commit */ }
  const differ = (paths) => git(repo.root, ['diff-tree', '-r', '--name-only', from, tree, '--', ...paths]) !== ''
  if (differ([':(top)imperius.json'])) return tasks
  return tasks.filter((name) => !config.tasks[name].paths || differ(config.tasks[name].paths.map((path) => `:(top,glob)${path}`)))
}

// A commit holding the files as they are on disk now, on top of the last pushed commit. Local
// commits travel only as content, and HEAD, the index and the files stay as they were.
export function snapshot(repo) {
  const base = pushedBase(repo)
  return withIndex(repo, (indexed, index) => {
    const tree = treeIn(repo, indexed, index)
    const secrets = indexed(['diff-tree', '-r', '--no-renames', '--name-only', '--diff-filter=d', '-z', base, tree])
      .split('\0').filter((file) => PRIVATE.test(file))
    if (secrets.length) {
      throw new UserError(`Nothing was sent: these files look private. Remove them or add them to .gitignore (and drop them from any local commit):\n${secrets.join('\n')}`)
    }
    rejectUnsupported(repo, tree)
    return { commit: indexed(['commit-tree', tree, '-p', base, '-m', 'imperius snapshot [skip ci]']), tree, base, hidden: hiddenEdits(repo, indexed) }
  })
}

// A child of the snapshot that also carries the runner, what it has to run and the companions'
// files. `objects` are the git variables that give access to those files.
export function withPlan(repo, commit, plan, { companions = [], objects = {}, runner = fileURLToPath(new URL('./runner.mjs', import.meta.url)) } = {}) {
  return withIndex(repo, (indexed) => {
    indexed(['read-tree', commit])
    const files = {
      'runner.mjs': indexed(['hash-object', '-w', '--no-filters', runner]),
      'plan.json': indexed(['hash-object', '-w', '--no-filters', '--stdin'], { input: JSON.stringify(plan) }),
    }
    for (const [name, blob] of Object.entries(files)) {
      indexed(['update-index', '--add', '--replace', '--cacheinfo', `100644,${blob},.imperius/${name}`])
    }
    for (const { name, commit: files } of companions) indexed(['read-tree', `--prefix=.imperius/repos/${name}/`, `${files}^{tree}`])
    return indexed(['commit-tree', indexed(['write-tree']), '-p', commit, '-m', 'imperius plan [skip ci]'])
  }, objects)
}

const push = (repo, args, env = {}) => git(repo.root, ['push', '--quiet', '--no-verify', '--no-follow-tags', '--no-recurse-submodules', repo.remote ?? 'origin', ...args], { env: { ...process.env, ...repo.env, ...env } })

export function pushBranch(repo, commit, runId, objects) {
  const branch = `imperius/${runId}`
  push(repo, [`${commit}:refs/heads/${branch}`], objects)
  return branch
}

// A machine reached over SSH has no pull requests of its own.
export const pushPull = (repo, { number, sha }) => push(repo, [`+${sha}:refs/pull/${number}/head`])

const remoteBranches = (repo) => git(repo.root, ['ls-remote', repo.remote ?? 'origin', 'refs/heads/imperius/*'], { env: { ...process.env, ...repo.env } })
  .split('\n').filter(Boolean).map((line) => line.split('\t')[1].replace('refs/heads/', ''))

// Branches that no longer exist are skipped: git would reject the whole push because of them.
export function deleteBranches(repo, names) {
  const foreign = names.find((name) => !name.startsWith('imperius/'))
  if (foreign !== undefined) throw new Error(`Refusing to delete a branch outside imperius/: ${foreign}`)
  const existing = () => {
    const remote = new Set(remoteBranches(repo))
    return names.filter((name) => remote.has(name))
  }
  const targets = existing()
  if (!targets.length) return
  try {
    push(repo, ['--delete', ...targets.map((name) => `refs/heads/${name}`)])
  } catch (error) {
    // Another run may have deleted them in the meantime.
    if (existing().length) throw error
  }
}

// Removes what interrupted runs left behind. The age comes from the run id in the branch name.
export function cleanOld(repo, now = Date.now()) {
  const old = remoteBranches(repo).filter((name) => {
    const match = BRANCH.exec(name)
    return match && now - parseInt(match[1], 36) > DAY
  })
  deleteBranches(repo, old)
  return old
}
