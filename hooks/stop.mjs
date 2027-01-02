// Only for projects with "gate": true in imperius.json. If anything goes wrong it lets Claude finish.
import { readFileSync } from 'node:fs'

try {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const { findConfig } = await import('../src/config.mjs')
  const found = findConfig(input.cwd)
  if (found?.config.gate) {
    const { pending } = await import('../src/gate.mjs')
    const reason = pending(found.dir, input.session_id, found.config.ci, input.stop_hook_active === true)
    if (reason) console.log(JSON.stringify({ decision: 'block', reason }))
  }
} catch { /* not a project with Imperius, or it cannot be known: say nothing */ }
