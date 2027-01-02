import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { git } from './exec.mjs'
import { listResults } from './history.mjs'
import { originUrl, parseRemote } from './repo.mjs'
import { listRuns } from './runs.mjs'
import { treeOf } from './snapshot.mjs'
import { home } from './state.mjs'

// "gate": Claude does not finish with changes that nobody has checked. It only compares files with
// the local history: it runs nothing, asks GitHub nothing and speaks once for each state of the files.
const IN_A_ROW = 5 // a fix that fails again deserves another check, but not forever
const WEEK = 7 * 24 * 3600000
const folder = () => join(home(), 'gate')
const fileOf = (session) => join(folder(), `${String(session).replace(/[^\w-]/g, '_')}.json`)
const read = (session) => { try { return JSON.parse(readFileSync(fileOf(session), 'utf8')) } catch { return null } }
const save = (session, state) => { mkdirSync(folder(), { recursive: true }); writeFileSync(fileOf(session), JSON.stringify(state)) }
const rootOf = (dir) => git(dir, ['rev-parse', '--show-toplevel'])

// The files as the session found them: what was already there is not its work.
export function remember(dir, session) {
  const root = rootOf(dir)
  if (read(session)?.root === root) return // resumed or compacted
  save(session, { root, start: treeOf({ root }) })
  for (const file of readdirSync(folder())) if (Date.now() - statSync(join(folder(), file)).mtimeMs > WEEK) rmSync(join(folder(), file), { force: true })
}

// Why this session should not finish yet, or null.
export function pending(dir, session, ci, again = false) {
  const root = rootOf(dir)
  const state = read(session)
  if (state?.root !== root) { remember(dir, session); return null }
  const tree = treeOf({ root })
  const times = again ? state.times ?? 0 : 0
  if (tree === state.start || tree === state.told || times >= IN_A_ROW) return null
  const { owner, name } = parseRemote(originUrl(root))
  const slug = `${owner}/${name}`
  if (listRuns(slug).some((run) => run.caller === session)) return null
  // A failure counts as checked: Claude has already been told about it.
  const checked = new Set(listResults(slug).filter((entry) => entry.tree === tree).flatMap((entry) => entry.tasks).filter((task) => task.state !== 'missing').map((task) => task.name))
  const left = ci.filter((task) => !checked.has(task))
  if (!left.length) return null
  save(session, { ...state, told: tree, times: times + 1 })
  return `The files have changed in this session and these checks have not run on them as they are now: ${left.join(', ')}. Run "ci --changed" with the imperius:imperius skill before finishing. If the work is not finished, or you need an answer from the user first, do not run it: tell the user that the changes are not checked.`
}
