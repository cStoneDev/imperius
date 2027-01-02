import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { home } from './state.mjs'

// What this computer has checked, one file per run: on which exact files, and how each task went.
// It is what lets a pass be reused, a failure be repeated and a log be read again.
const KEEP = 200
const REUSE = 24 * 3600000 // the world around the code changes too: dates, services, downloads
const folder = () => join(home(), 'history')
const NAME = /^[0-9a-z]+-[0-9a-f]{8}\.json$/

// `tasks` is [{ name, state, key, seconds, logs }]. States: pass, flaky, fail, skip, missing.
export function saveResult(entry) {
  mkdirSync(folder(), { recursive: true })
  const at = Date.now()
  const id = createHash('sha256').update(`${at}${process.pid}${JSON.stringify(entry.tasks)}`).digest('hex').slice(0, 8)
  writeFileSync(join(folder(), `${at.toString(36)}-${id}.json`), JSON.stringify({ ...entry, at }))
  for (const old of readdirSync(folder()).filter((file) => NAME.test(file)).sort().slice(0, -KEEP)) rmSync(join(folder(), old), { force: true })
}

// The newest first.
export function listResults(slug) {
  let files = []
  try { files = readdirSync(folder()) } catch { /* nothing has run yet */ }
  return files.filter((file) => NAME.test(file)).sort().reverse().flatMap((file) => {
    try { return [JSON.parse(readFileSync(join(folder(), file), 'utf8'))] } catch { return [] }
  }).filter((entry) => entry.slug === slug && Array.isArray(entry.tasks))
}

// Same files, same task, same filter and same other repositories: the configuration is one of the files.
export const keyOf = (tree, name, filter, others) => createHash('sha256').update(JSON.stringify([tree, name, filter ?? null, others])).digest('hex')

// A flaky pass is not reused: whoever asks again wants to know more about it.
export function findPass(entries, key) {
  return entries.find((entry) => Date.now() - entry.at < REUSE && entry.tasks.some((task) => task.key === key && task.state === 'pass'))
}

// Minutes that these tasks usually take, from the last runs that were complete.
export function usualMinutes(entries, names) {
  const wanted = [...names].sort().join()
  const times = entries.filter((entry) => entry.code !== 2 && !entry.cut && entry.ran?.slice().sort().join() === wanted).slice(0, 5).map((entry) => entry.minutes).sort((a, b) => a - b)
  return times.length ? times[times.length >> 1] : null
}

export function ago(time) {
  const minutes = Math.round((Date.now() - time) / 60000)
  return minutes < 1 ? 'just now' : minutes < 100 ? `${minutes} min ago` : minutes < 2880 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`
}
