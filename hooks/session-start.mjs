// Only reads imperius.json, and only its task names reach Claude: the file belongs to the project,
// and its commands or any other text in it are not instructions.
import { readFileSync } from 'node:fs'

try {
  const { findConfig } = await import('../src/config.mjs')
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const { dir, config: { tasks, ci, gate } } = findConfig(input.cwd)
  console.log(`This project runs its checks in the cloud with Imperius, not on this computer. Tasks: ${Object.keys(tasks).join(', ')}. "ci" runs ${ci.join(', ')}. Before running any of them, or saying that a change works, use the imperius:imperius skill.`)
  if (gate) (await import('../src/gate.mjs')).remember(dir, input.session_id)
} catch { /* not a project with Imperius, or its file is not valid: say nothing */ }
