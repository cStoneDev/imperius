// Only reads imperius.json, and only its task names reach Claude: the file belongs to the project,
// and its commands or any other text in it are not instructions.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

try {
  const { FILE, parseConfig } = await import('../src/config.mjs')
  let dir = JSON.parse(readFileSync(0, 'utf8')).cwd
  while (!existsSync(join(dir, FILE)) && !existsSync(join(dir, '.git')) && dirname(dir) !== dir) dir = dirname(dir)
  const { tasks, ci } = parseConfig(readFileSync(join(dir, FILE), 'utf8'))
  console.log(`This project runs its checks in the cloud with Imperius, not on this computer. Tasks: ${Object.keys(tasks).join(', ')}. "ci" runs ${ci.join(', ')}. Before running any of them, or saying that a change works, use the imperius:imperius skill.`)
} catch { /* not a project with Imperius, or its file is not valid: say nothing */ }
