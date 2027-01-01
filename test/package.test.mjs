import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const path = (file) => fileURLToPath(new URL(`../${file}`, import.meta.url))
const read = (file) => readFileSync(path(file), 'utf8')
const pkg = JSON.parse(read('package.json'))
const plugin = JSON.parse(read('.claude-plugin/plugin.json'))
const marketplace = JSON.parse(read('.claude-plugin/marketplace.json'))

test('package and plugin share name, version and license', () => {
  for (const key of ['name', 'version', 'license']) assert.equal(plugin[key], pkg[key], key)
})

test('there are no dependencies', () => {
  for (const key of Object.keys(pkg)) assert.doesNotMatch(key, /dependencies$/i)
})

test('the marketplace offers this plugin from its own root', () => {
  assert.deepEqual(marketplace.plugins.map(({ name, source }) => ({ name, source })), [{ name: plugin.name, source: './' }])
})

test('the skill runs the bundled command', () => {
  assert.match(read('skills/imperius/SKILL.md'), /node "\$\{CLAUDE_PLUGIN_ROOT\}\/bin\/imperius\.mjs"/)
  assert.ok(existsSync(path('bin/imperius.mjs')))
})

for (const file of ['README.md', 'README.es.md']) {
  // A claim in the README must point at a test that exists under that exact name.
  test(`${file}: local links and cited tests exist`, () => {
    const links = [...read(file).matchAll(/\[([^\]]+)\]\((?!https?:|#)([^)#]+)[^)]*\)/g)]
    assert.ok(links.some(([, , target]) => target.startsWith('test/')))
    for (const [, label, target] of links) {
      assert.ok(existsSync(path(target)), `${target} does not exist`)
      if (target.startsWith('test/')) assert.ok(read(target).includes(`test('${label.replaceAll('`', '')}'`), `${target} has no test "${label}"`)
    }
  })

  test(`${file}: proof comes before the installation`, () => {
    const at = ['<!-- proof:start -->', '<!-- proof:end -->', '/plugin marketplace add'].map((text) => read(file).indexOf(text))
    assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2], String(at))
  })
}
