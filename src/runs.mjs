import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { home } from './state.mjs'

// The runs that this computer is waiting for, one file each: `status` shows them and `stop` ends them.
const LONGEST = 3 * 3600000 // no run lasts this long: its file was left by a process that was killed
const folder = () => join(home(), 'running')
const fileOf = (run) => join(folder(), `${run}.json`)

export function saveRun(data) {
  mkdirSync(folder(), { recursive: true })
  writeFileSync(fileOf(data.run), JSON.stringify(data))
}

export const forgetRun = (run) => rmSync(fileOf(run), { force: true })

export function listRuns(slug) {
  let files = []
  try { files = readdirSync(folder()) } catch { /* nothing has run yet */ }
  return files.filter((file) => /^[0-9a-z]{8}-[0-9a-z]+\.json$/.test(file)).flatMap((file) => {
    try { return [JSON.parse(readFileSync(join(folder(), file), 'utf8'))] } catch { return [] }
  }).filter((data) => data.slug === slug && Date.now() - data.started < LONGEST).sort((a, b) => a.started - b.started)
}
