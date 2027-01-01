// The lines of a log that say what failed. Runners print hundreds of lines about what passed, and
// whoever reads the result, often an AI with limited context, needs the others.
const TITLE = [
  /^\s*(?:✘|✖|✗|×|●|❌)\s*\S/, // Playwright, node:test, Vitest, Jest
  /^\s*(?:FAIL(?:ED)?:?|--- FAIL:?|not ok)\s+\S/, // Vitest, Jest, pytest, Go, TAP
]
const REASON = [
  /\berror(?: TS\d+|\[E\d+\])?: /i, // tsc, rustc, gcc and most compilers
  /^\s*\d+:\d+\s+error\s/, // ESLint
  /^\s*(?:\w+\.)*\w*(?:Error|Exception)\b(?: \[\w+\])?:/, // stack traces
  /^E\s{2,}\S/, // pytest
  /^\s*Test timeout of /, // Playwright
  /^\s*(?:Locator|Expected|Received|expected|actual)\b[^:]{0,20}:/,
]
const PASSED = /^\s*(?:✓|✔|√|ok \d+\b|PASS\b|--- PASS\b)/
const COUNT = /^\s*(?:(?:Tests?|Test Files|Test Suites):?\s+\d|ℹ (?:pass|fail) |=+ .*(?:passed|failed)|✖ \d+ problems?|\d+ (?:passed|failed|flaky|did not run)\b)/
const WIDTH = 200
const TITLES = 30
const REASONS = 15

const list = (found, limit, what) => {
  const lines = [...found].map(([text, times]) => (times > 1 ? `${text}  (x${times})` : text))
  return lines.length > limit ? [...lines.slice(0, limit), `... and ${lines.length - limit} more ${what} in the log`] : lines
}

// An empty list means that nothing was recognized, and the end of the log is the best summary.
export function digest(log) {
  const titles = new Map()
  const reasons = new Map()
  const counts = new Map()
  const add = (found, text) => found.set(text, (found.get(text) ?? 0) + 1)
  for (const line of log.split('\n')) {
    if (PASSED.test(line)) continue
    const text = line.trimEnd().slice(0, WIDTH)
    if (COUNT.test(line)) add(counts, text)
    else if (TITLE.some((pattern) => pattern.test(line))) add(titles, text)
    else if (REASON.some((pattern) => pattern.test(line))) add(reasons, text.trimStart())
  }
  if (!titles.size && !reasons.size) return []
  return [...list(titles, TITLES, 'failures'), ...list(reasons, REASONS, 'messages'), ...[...counts.keys()].slice(-6)]
}
