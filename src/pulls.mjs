import { UserError, run } from './exec.mjs'
import { oneLine } from './results.mjs'

const STATES = ['success', 'failure']

function api(args, what) {
  try {
    return run('gh', ['api', ...args])
  } catch (error) {
    throw new UserError(`Could not ${what}: ${oneLine(error.stderr || error.message)}`)
  }
}

// `gh api --paginate` may print one JSON array per page, back to back.
function items(text) {
  const all = []
  let depth = 0, start = 0, quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '\\') i++
      else if (c === '"') quoted = false
    } else if (c === '"') quoted = true
    else if (c === '[' || c === '{') {
      if (depth++ === 0) start = i
    } else if ((c === ']' || c === '}') && --depth === 0) all.push(...JSON.parse(text.slice(start, i + 1)))
  }
  return all
}

const list = (endpoint, what) => items(api(['--paginate', endpoint], what))

const sameRepo = (repo, pr) => pr.head.repo?.full_name.toLowerCase() === repo.slug.toLowerCase()

const toPull = (pr) => ({ number: pr.number, sha: pr.head.sha, base: pr.base.ref })

// Whether the newest status of this context already says passed or failed.
function isChecked(repo, sha, context) {
  const [latest] = list(`repos/${repo.slug}/commits/${sha}/statuses?per_page=100`, `read the statuses of ${sha}`)
    .filter((status) => status.context === context)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  return STATES.includes(latest?.state)
}

// Forks are left out: their code would run with access to this repository.
function named(repo, value) {
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1) throw new UserError(`Not a pull request number: ${oneLine(value)}`)
  const pr = JSON.parse(api([`repos/${repo.slug}/pulls/${number}`], `read pull request #${number}`))
  if (!sameRepo(repo, pr)) throw new UserError(`Pull request #${number} comes from a fork. Only branches of ${repo.slug} are checked.`)
  return toPull(pr)
}

// Without numbers, the open pull requests still waiting for a verdict; with numbers, exactly those.
export function selectPulls(repo, { numbers = [], dependabot = false, context }) {
  if (numbers.length) return [...new Set(numbers.map(String))].map((number) => named(repo, number))
  return list(`repos/${repo.slug}/pulls?state=open&per_page=100`, 'list the pull requests')
    .filter((pr) => !pr.draft && sameRepo(repo, pr) && (dependabot || pr.user?.login !== 'dependabot[bot]'))
    .filter((pr) => !isChecked(repo, pr.head.sha, context))
    .map(toPull)
}

function describe(code, result) {
  const names = result.steps.filter((step) => code === 0 || !step.ok).map((step) => step.name)
  return [...oneLine(`${code === 0 ? 'Passed' : 'Failed'}: ${names.join(', ')}`)].slice(0, 140).join('')
}

// Publishes the verdict on the commit that was checked. Code 2 publishes nothing and returns false.
export function publish(repo, pull, context, code, result) {
  if (code !== 0 && code !== 1) return false
  api([`repos/${repo.slug}/statuses/${pull.sha}`, '-f', `state=${STATES[code]}`, '-f', `context=${context}`,
    '-f', `description=${describe(code, result)}`], `publish the status of pull request #${pull.number}`)
  return true
}
