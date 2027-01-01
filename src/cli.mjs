import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { checkCodex, startOnCodex, threadOf } from './codex.mjs'
import { borrowed, companions } from './companions.mjs'
import { FILE, parseConfig, proposeConfig } from './config.mjs'
import { doctor } from './doctor.mjs'
import { UserError, git } from './exec.mjs'
import { checkMachine, machineName, openMachine, startOnMachine } from './machine.mjs'
import { publish, selectPulls } from './pulls.mjs'
import { cleanWorktree, openRepo } from './repo.mjs'
import { clean, download, exitCode, readProgress, summarize, waitFor } from './results.mjs'
import { forgetRun, listRuns, saveRun } from './runs.mjs'
import { caller, codexOrder, connect, connectedMachine, connectedThread, dispatch, forget, listSessions } from './session.mjs'
import { cleanOld, deleteBranches, pushBranch, pushPull, rejectUnsupported, snapshot, withPlan } from './snapshot.mjs'

const HELP = `Usage: imperius <command> [options]

  init               create ${FILE} for this project
  doctor             check that everything a run needs is in place
  <task...>          run tasks of ${FILE} on the files as they are now
  ci                 run the tasks listed in "ci"
  prs [numbers]      check open pull requests merged into their base
  connect <link>     use a cloud session you created yourself
  connect codex:ID   use a Codex Cloud task you created on the web
  connect ssh:NAME   use a machine reached over SSH, such as a Codex cloud task
  status             show the runs in progress for this repository
  stop               stop them, also in the cloud
  close              list the cloud sessions to archive; --done forgets them

  --filter TEXT      passed to the tasks as IMPERIUS_FILTER
  --fail-fast        stop at the first task that fails
  --parallel         do not wait for another run: use one more cloud session, up to three
  --with NAME=DIR    use the files of DIR for a repository listed in "repos"
  --allow-public     run on a public repository: code and logs will be visible
  --dependabot       include Dependabot pull requests
  --all              with close, sessions of every repository
  --done             with close, forget the listed sessions
  --help, --version

Exit codes: 0 passed, 1 failed, 2 could not check.`

const OPTIONS = {
  'fail-fast': { type: 'boolean' }, parallel: { type: 'boolean' },
  filter: { type: 'string' }, with: { type: 'string', multiple: true }, 'allow-public': { type: 'boolean' }, dependabot: { type: 'boolean' },
  all: { type: 'boolean' }, done: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' },
}
// The cloud session needs some time to start, and the result some time to come back.
const MARGIN = 10 * 60000
const START = 5 * 60000
const VERDICT = ['PASSED', 'FAILED', 'NOT CHECKED']

function parse(argv) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true })
  } catch (error) {
    throw new UserError(`${error.message}\nRun imperius --help.`)
  }
}

function init(cwd, out) {
  let root
  try { root = git(cwd, ['rev-parse', '--show-toplevel']) } catch { throw new UserError('Run this inside a git repository.') }
  const file = join(root, FILE)
  if (existsSync(file)) throw new UserError(`${FILE} already exists.`)
  writeFileSync(file, `${JSON.stringify(proposeConfig(root), null, 2)}\n`)
  out(`Created ${file}\nReview the commands, then run: imperius doctor`)
}

function close(cwd, { all, done }, out) {
  const sessions = listSessions(all ? { all } : { repo: openRepo(cwd) })
  if (done) {
    forget(sessions.map((s) => s.key))
    out(`Forgotten: ${sessions.length}`)
    return
  }
  for (const s of sessions) out(`${s.slug}  ${s.created.slice(0, 10)}  ${s.url}`)
  out(sessions.length
    ? 'Archive them from those pages, then run imperius close --done. They cannot be archived from here.'
    : 'No cloud sessions to archive.')
}

const isAlive = (pid) => { try { return process.kill(pid, 0) } catch (error) { return error.code === 'EPERM' } }
const minutesSince = (time) => `${Math.round((Date.now() - time) / 60000)} min`

function status(repo, out) {
  const runs = listRuns(repo.slug)
  for (const { tasks, started, url, steps, pid } of runs) {
    out(`${tasks.join(', ')}  ${minutesSince(started)}  ${url ?? 'waiting for a cloud session'}${isAlive(pid) ? '' : '  nobody is waiting for it: imperius stop'}`)
    for (const step of steps) out(`  ${stepLine(step, tasks)}`)
  }
  if (!runs.length) out('Nothing is running for this repository from this computer.')
}

// The cloud stops when it sees that the branch of the run is gone, and so does the process that waits here.
function stop(repo, target, out) {
  const runs = listRuns(repo.slug).filter((data) => data.caller === caller())
  for (const { run, tasks } of runs) {
    deleteBranches(target, branchesOf(run))
    forgetRun(run)
    out(`Stopped ${tasks.join(', ')}. The cloud notices within a minute.`)
  }
  if (!runs.length) out('This conversation has nothing running for this repository.')
}

const branchesOf = (run) => ['', '-s', '-r'].map((suffix) => `imperius/${run}${suffix}`)
const stepLine = ({ name, ok, seconds }, tasks) => `[${tasks.indexOf(name) + 1}/${tasks.length}] ${ok ? 'PASS' : 'FAIL'} ${name} (${seconds}s)`

function expand(names, config) {
  const tasks = [...new Set(names.flatMap((name) => (name === 'ci' ? config.ci : [name])))]
  const unknown = tasks.filter((name) => !Object.hasOwn(config.tasks, name))
  if (unknown.length) throw new UserError(`Unknown task: ${unknown.join(', ')}. Available: ci, ${Object.keys(config.tasks).join(', ')}`)
  return tasks
}

// Sends one commit, waits for its result and removes the temporary branches whatever happens.
export async function runOnce({ repo, target = repo, filter = null, failFast = false, parallel = false, with: folders = [], signal, out, every, startWithin = START }, { commit, tasks, config, pr = null }) {
  const others = companions(repo, config, tasks, folders)
  for (const { name, hidden } of others) if (hidden.length) out(`WARNING Not included from ${name}, because git is set to ignore changes in them: ${hidden.join(', ')}`)
  const objects = borrowed(others)
  const plan = { version: 1, config, tasks, filter, failFast, pr, companions: others.map(({ name, install }) => ({ name, install })) }
  const run = `${randomBytes(4).toString('hex')}-${Date.now().toString(36)}`
  const branches = branchesOf(run)
  const data = { run, slug: repo.slug, caller: caller(), pid: process.pid, tasks, started: Date.now(), url: null, steps: [] }
  let release
  try {
    saveRun(data)
    if (target.machine && pr) pushPull(target, pr)
    pushBranch(target, withPlan(repo, commit, { ...plan, run }, { companions: others, objects }), run, objects)
    const thread = connectedThread(repo)
    const session = target.machine ? await startOnMachine(target, run, { signal })
      : thread ? await startOnCodex(thread, codexOrder(repo, run), { signal })
      : await dispatch(repo, run, { createDir: () => cleanWorktree(repo), signal, parallel })
    release = session.release
    data.url = session.url
    saveRun(data)
    out(`Running ${tasks.join(', ')} in ${session.url}`)
    const deadline = Date.now() + config.timeout * 60000 + MARGIN
    const started = await waitFor(target, run, { deadline: Date.now() + startWithin, every, signal, suffixes: ['-s', '-r'] })
    signal?.throwIfAborted()
    if (!started) {
      if (target.machine) throw new UserError(`The run has not started in time. To see why: ssh ${target.machine} cat .imperius/last.log`)
      if (thread) throw new UserError(`The Codex task has not started the run in time. Open it in Codex to see why. The usual reasons:\n- it was created from the command line, and those cannot write: create it on the web\n- its environment cannot reach github.com, or cannot push to ${repo.slug}\n- it has no Node.js 22`)
      throw new UserError(`The cloud session has not started the run in time. Open ${session.url} to see why.\nIf it is only slow, or your connection dropped, try again. Otherwise the usual reason is that Claude cannot read or push to ${repo.slug}: install the Claude GitHub App on it (https://github.com/apps/claude) or run /web-setup in Claude Code. Then run imperius close --done before trying again.`)
    }
    const onProgress = () => {
      const steps = readProgress(target, run, tasks)
      for (const step of steps.slice(data.steps.length)) out(stepLine(step, tasks))
      if (steps.length <= data.steps.length) return
      data.steps = steps
      saveRun(data)
    }
    const arrived = await waitFor(target, run, { deadline, every, signal, onProgress })
    signal?.throwIfAborted()
    if (!arrived && Date.now() < deadline) throw new UserError('The run was stopped: its temporary branches are gone.')
    if (!arrived) throw new UserError(`No result after ${config.timeout + MARGIN / 60000} minutes. See ${session.url}`)
    const { dir, result } = download(target, run)
    const code = pr && result.pr?.sha !== pr.sha ? 2 : exitCode(result, tasks)
    out(summarize(result, dir))
    out(`${VERDICT[code]} in ${result.minutes} min`)
    return { code, result }
  } finally {
    release?.()
    forgetRun(run)
    try {
      deleteBranches(target, branches)
    } catch {
      out(`WARNING Could not delete ${branches[0]} from ${target.machine ?? 'GitHub'}. A later run will remove it.`)
    }
  }
}

async function runTasks(context, names) {
  const { repo } = context
  let text
  try { text = readFileSync(join(repo.root, FILE), 'utf8') } catch { throw new UserError(`There is no ${FILE} in ${repo.root}. Run imperius init.`) }
  const config = parseConfig(text)
  const tasks = expand(names, config)
  const { commit, hidden } = snapshot(repo)
  if (hidden.length) context.out(`WARNING Not included, because git is set to ignore changes in them: ${hidden.join(', ')}`)
  return (await runOnce(context, { commit, tasks, config })).code
}

// The configuration comes from the base branch, so a pull request cannot weaken its own checks.
function baseConfig(repo, base) {
  const ref = `refs/remotes/origin/${base}`
  git(repo.root, ['fetch', '--quiet', '--no-recurse-submodules', 'origin', `+refs/heads/${base}:${ref}`])
  let text
  try { text = git(repo.root, ['show', `${ref}:${FILE}`]) } catch { throw new UserError(`The branch ${base} has no ${FILE}.`) }
  return { commit: git(repo.root, ['rev-parse', ref]), config: parseConfig(text) }
}

async function runPulls(context, numbers, dependabot) {
  const { repo, out, signal } = context
  const { statusContext } = baseConfig(repo, repo.defaultBranch).config
  const pulls = selectPulls(repo, { numbers, dependabot, context: statusContext })
  if (!pulls.length) out('No pending pull requests.')
  const codes = [0]
  for (const pull of pulls) {
    out(`\nPull request #${pull.number}`)
    try {
      const { commit, config } = baseConfig(repo, pull.base)
      git(repo.root, ['fetch', '--quiet', '--no-recurse-submodules', '--no-write-fetch-head', 'origin', `refs/pull/${pull.number}/head`])
      for (const tree of [commit, pull.sha]) rejectUnsupported(repo, tree)
      const { code, result } = await runOnce(context, { commit, tasks: config.ci, config, pr: pull })
      codes.push(code)
      publish(repo, pull, statusContext, code, result)
    } catch (error) {
      signal?.throwIfAborted()
      codes.push(2)
      out(describe(error))
    }
  }
  return codes.includes(2) ? 2 : Math.max(...codes)
}

const describe = (error) => clean(error instanceof UserError ? error.message : `Error: ${String(error.stderr || error.stack || error).trim()}`)

export async function main(argv, { cwd = process.cwd(), out = console.log, signal, every, startWithin } = {}) {
  try {
    const { values, positionals: [command, ...rest] } = parse(argv)
    if (values.version) {
      out(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
      return 0
    }
    if (values.help || !command || command === 'help') {
      out(HELP)
      return 0
    }
    if (['init', 'doctor', 'close', 'status', 'stop'].includes(command) && rest.length) throw new UserError(`imperius ${command} takes no arguments.`)
    if (command === 'init') {
      init(cwd, out)
      return 0
    }
    if (command === 'doctor') return doctor(cwd, out) ? 0 : 2
    if (command === 'close') {
      close(cwd, values, out)
      return 0
    }
    const repo = openRepo(cwd)
    if (command === 'connect') {
      if (rest.length !== 1) throw new UserError('Usage: imperius connect <link>, codex:ID or ssh:NAME')
      const name = machineName(rest[0])
      if (name) checkMachine(name)
      if (threadOf(rest[0])) checkCodex()
      out(`Connected ${connect(repo, rest[0])} to ${repo.slug}`)
      return 0
    }
    if (command === 'status') {
      status(repo, out)
      return 0
    }
    const machine = connectedMachine(repo)
    if (command === 'stop') {
      stop(repo, machine ? openMachine(repo, machine) : repo, out)
      return 0
    }
    if (repo.isPublic && !machine && !values['allow-public']) {
      throw new UserError(`${repo.slug} is public. A run pushes a temporary branch, so anyone could see your uncommitted code and the logs. Nothing was sent. To accept that, add --allow-public.`)
    }
    if (command === 'prs' && values.with) throw new UserError('--with does not work with prs: pull requests are checked with the default branch of the other repositories.')
    const target = machine ? openMachine(repo, machine) : repo
    const context = { repo, target, filter: values.filter, failFast: values['fail-fast'], parallel: values.parallel, with: values.with, signal, out, every, startWithin }
    try { cleanOld(target) } catch { /* only housekeeping: a later run will do it */ }
    return command === 'prs'
      ? await runPulls(context, rest.map((n) => n.replace(/^#/, '')), values.dependabot)
      : await runTasks(context, [command, ...rest])
  } catch (error) {
    out(signal?.aborted ? 'Interrupted. NOT CHECKED' : describe(error))
    return 2
  }
}
