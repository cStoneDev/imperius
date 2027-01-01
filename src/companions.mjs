import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { UserError, git, run } from './exec.mjs'
import { openRepo } from './repo.mjs'
import { rejectUnsupported, snapshot } from './snapshot.mjs'
import { home } from './state.mjs'

// Companions are other repositories that some tasks need, such as the API a web application talks
// to. Their files travel inside the run's own branch, so the cloud session needs no access to them.

function parseOverrides(values, config) {
  return new Map(values.map((value) => {
    const [, name, dir] = /^([^=]+)=(.+)$/.exec(value) ?? []
    if (!dir) throw new UserError(`--with needs name=folder, not "${value}".`)
    if (!Object.hasOwn(config.repos, name)) throw new UserError(`--with ${name}: "repos" has no "${name}".`)
    return [name, dir]
  }))
}

// The files on disk, uncommitted changes included.
function fromFolder(name, slug, dir) {
  const repo = openRepo(dir)
  if (repo.slug.toLowerCase() !== slug.toLowerCase()) throw new UserError(`--with ${name}: ${dir} is ${repo.slug}, not ${slug}.`)
  const { commit, hidden } = snapshot(repo)
  return { repo, commit, hidden }
}

// The default branch on GitHub, without history, kept in a cache of Imperius.
function fromGitHub(slug) {
  let info
  try {
    info = JSON.parse(run('gh', ['api', `repos/${slug}`]))
  } catch (error) {
    throw new UserError(`Could not read ${slug} with the GitHub CLI: ${String(error.stderr || error.message).trim()}`)
  }
  const root = join(home(), 'repos', `${slug.replace('/', '-').toLowerCase()}.git`)
  if (!existsSync(join(root, 'HEAD'))) run('git', ['init', '--quiet', '--bare', root])
  const url = `https://github.com/${info.full_name}.git`
  const signedIn = ['-c', 'credential.https://github.com.helper=', '-c', 'credential.https://github.com.helper=!gh auth git-credential']
  const commit = git(root, [...signedIn, 'ls-remote', url, `refs/heads/${info.default_branch}`]).split('\t')[0]
  if (!commit) throw new UserError(`${slug} has no commits.`)
  try {
    git(root, ['cat-file', '-e', `${commit}^{tree}`])
  } catch {
    git(root, [...signedIn, 'fetch', '--quiet', '--depth=1', '--no-tags', '--no-write-fetch-head', url, commit])
  }
  return { repo: { root, slug, isPublic: !info.private }, commit, hidden: [] }
}

// What the requested tasks need: [{ name, install, commit, objects, hidden }].
export function companions(main, config, tasks, overrides = []) {
  const folders = parseOverrides(overrides, config)
  const needed = [...new Set(tasks.flatMap((task) => config.tasks[task].repos))]
  for (const name of folders.keys()) if (!needed.includes(name)) throw new UserError(`--with ${name}: none of these tasks uses it.`)
  return needed.map((name) => {
    const { repo: slug, install } = config.repos[name]
    const { repo, commit, hidden } = folders.has(name) ? fromFolder(name, slug, folders.get(name)) : fromGitHub(slug)
    if (main.isPublic && !repo.isPublic) throw new UserError(`${slug} is private and would travel through ${main.slug}, which is public. Nothing was sent.`)
    rejectUnsupported(repo, commit)
    return { name, install, commit, hidden, objects: git(repo.root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']) }
  })
}

// Lets git read the companions' files without copying them into the user's repository.
export const borrowed = (list) => (list.length ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: list.map((c) => c.objects).join(delimiter) } : {})
