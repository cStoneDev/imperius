import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkCodex } from './codex.mjs'
import { FILE, parseConfig } from './config.mjs'
import { run } from './exec.mjs'
import { checkMachine } from './machine.mjs'
import { openRepo } from './repo.mjs'
import { connectedMachine, connectedThread } from './session.mjs'

const firstLine = (text) => String(text).trim().split('\n')[0]

// Checks everything a run needs, without creating sessions or sending anything.
export function doctor(cwd, out) {
  let healthy = true
  const check = (name, hint, work) => {
    try {
      const detail = work()
      out(`ok       ${name}${detail ? `: ${detail}` : ''}`)
      return true
    } catch (error) {
      healthy = false
      out(`MISSING  ${name}: ${error.code === 'ENOENT' ? hint : firstLine(error.stderr || error.message) || hint}\n         ${hint}`)
      return false
    }
  }
  check('Node.js', 'Install Node.js 22 or later.', () => {
    if (Number(process.versions.node.split('.')[0]) < 22) throw new Error(`found ${process.version}`)
    return process.version
  })
  check('git', 'Install git.', () => run('git', ['--version']))
  let machine = null
  let thread = null
  try {
    const repo = openRepo(cwd)
    machine = connectedMachine(repo)
    thread = connectedThread(repo)
  } catch { /* said below */ }
  if (machine) {
    check(`ssh:${machine}`, 'Git and Node.js 22 are needed there.', () => checkMachine(machine))
  } else if (thread) {
    check('Codex', 'Install the Codex command line and run `codex login` with your ChatGPT account.', checkCodex)
  } else {
    check('Claude Code', 'Install Claude Code and sign in with your claude.ai account.', () => firstLine(run('claude', ['--version'])))
    check('Claude account', 'Run `claude` and sign in with your claude.ai account: cloud sessions do not work with an API key.', () => {
      const { loggedIn, authMethod } = JSON.parse(run('claude', ['auth', 'status']))
      if (!loggedIn || authMethod !== 'claude.ai') throw new Error(loggedIn ? `signed in with ${authMethod}` : 'not signed in')
    })
  }
  if (!check('GitHub CLI', 'Install gh and run `gh auth login`.', () => { run('gh', ['auth', 'status']) })) return healthy
  let repo
  if (check('repository', 'Run this inside a clone of a GitHub repository you can read.', () => {
    repo = openRepo(cwd)
    return `${repo.slug} (${repo.isPublic ? 'public: runs need --allow-public' : 'private'})`
  })) check(FILE, 'Run `imperius init` and review the file.', () => `tasks ${Object.keys(parseConfig(readFileSync(join(repo.root, FILE), 'utf8')).tasks).join(', ')}`)
  return healthy
}
