// Keeps the version, the changelog and the GitHub release in step.
//   node scripts/release.mjs 0.2.0           turns "Unreleased" into 0.2.0 and updates every version
//   node scripts/release.mjs --notes 0.2.0   prints the notes of a version, for its GitHub release
import { readFileSync, writeFileSync } from 'node:fs'

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const MANIFESTS = ['package.json', '.claude-plugin/plugin.json']
const heading = (name) => `## [${name}]`

// The text under a version's heading, up to the next version or the links at the end.
export function notes(changelog, version) {
  const lines = changelog.split(/\r?\n/)
  const start = lines.findIndex((line) => line === heading(version) || line.startsWith(`${heading(version)} - `))
  if (start < 0) throw new Error(`CHANGELOG.md has no section for ${version}`)
  const length = lines.slice(start + 1).findIndex((line) => line.startsWith('## ') || /^\[[^\]]+\]: /.test(line))
  return lines.slice(start + 1, length < 0 ? undefined : start + 1 + length).join('\n').trim()
}

export function promote(changelog, current, next, date) {
  if (!VERSION.test(next)) throw new Error(`Not a version: ${next}`)
  const [a, b] = [current, next].map((v) => v.split('.').map(Number))
  const at = a.findIndex((n, i) => n !== b[i])
  if (at < 0 || b[at] < a[at]) throw new Error(`${next} must be later than ${current}`)
  if (!notes(changelog, 'Unreleased')) throw new Error('Write what changes under "Unreleased" in CHANGELOG.md first')
  const link = new RegExp(`^\\[Unreleased\\]: (.+)/compare/v${current.replaceAll('.', '\\.')}\\.\\.\\.HEAD$`, 'm')
  if (!link.test(changelog)) throw new Error('CHANGELOG.md has no valid link for Unreleased')
  return changelog
    .replace(heading('Unreleased'), `${heading('Unreleased')}\n\n${heading(next)} - ${date}`)
    .replace(link, (_, repo) => `[Unreleased]: ${repo}/compare/v${next}...HEAD\n[${next}]: ${repo}/compare/v${current}...v${next}`)
}

if (process.argv[1]?.endsWith('release.mjs')) {
  const path = (file) => new URL(`../${file}`, import.meta.url)
  const read = (file) => readFileSync(path(file), 'utf8')
  const versions = MANIFESTS.map((file) => JSON.parse(read(file)).version)
  const [first, second] = process.argv.slice(2)
  try {
    if (!first) throw new Error('Usage: node scripts/release.mjs <version> | --notes <version>')
    if (first === '--notes') {
      if (versions.some((v) => v !== second)) throw new Error(`The version in the code is ${versions.join(' and ')}, not ${second}`)
      console.log(notes(read('CHANGELOG.md'), second))
    } else {
      const changelog = promote(read('CHANGELOG.md'), versions[0], first, new Date().toISOString().slice(0, 10))
      writeFileSync(path('CHANGELOG.md'), changelog)
      for (const file of MANIFESTS) writeFileSync(path(file), read(file).replace(/("version": ")[^"]+/, `$1${first}`))
      console.log(`Ready. Review the changes, commit them to main and, once CI passes:\n  git tag v${first} && git push origin v${first}`)
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
