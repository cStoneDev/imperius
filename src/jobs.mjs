// Splits the work between cloud machines. The first one takes every task, and the others only the
// remaining shards: a task that needs what an earlier one built still finds it.
export function split(tasks, config) {
  const count = Math.max(1, ...tasks.map((name) => config.tasks[name].shards))
  return Array.from({ length: count }, (_, i) => {
    const own = tasks.filter((name) => i === 0 || config.tasks[name].shards > i)
    return { tasks: own, shards: Object.fromEntries(own.filter((name) => config.tasks[name].shards > 1).map((name) => [name, [i + 1, config.tasks[name].shards]])) }
  })
}

// How a task went, looking at every machine that ran a part of it. `done` is [{ job, result, dir }].
export function stateOf(name, jobs, done) {
  const parts = jobs.filter((job) => job.tasks.includes(name)).map((job) => {
    const one = done.find((d) => d.job === job)
    return { dir: one?.dir, step: one?.result.steps.find((step) => step.name === name), complete: one && one.result.error === null }
  })
  const steps = parts.map((part) => part.step)
  const state = steps.some((step) => step && !step.ok) ? 'fail'
    : parts.some((part) => !part.step || !part.complete) ? 'missing'
      : steps.some((step) => step.attempts > 1) ? 'flaky' : 'pass'
  return { name, state, seconds: Math.max(0, ...steps.map((step) => step?.seconds ?? 0)), logs: parts.filter((part) => part.step).map((part) => part.dir) }
}
