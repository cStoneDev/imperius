import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { render } from '../bench/render.mjs'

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

// Links in a document are relative to its folder. A claim must point at a test with that exact name.
for (const file of ['README.md', 'README.es.md', 'docs/reference.md', 'docs/reference.es.md', 'bench/README.md']) {
  test(`${file}: local links and cited tests exist`, () => {
    const links = [...read(file).matchAll(/\[([^\]]+)\]\((?!https?:|#)([^)#]+)[^)]*\)/g)].map(([, label, target]) => [label, posix.join(posix.dirname(file), target)])
    for (const [, target] of read(file).matchAll(/src="(?!https?:)([^"]+)"/g)) links.push(['image', posix.join(posix.dirname(file), target)])
    assert.ok(links.length)
    for (const [label, target] of links) {
      assert.ok(existsSync(path(target)), `${target} does not exist`)
      if (target.startsWith('test/')) assert.ok(read(target).includes(`test('${label.replaceAll('`', '')}'`), `${target} has no test "${label}"`)
    }
  })
}

test('the references cite tests', () => {
  for (const file of ['docs/reference.md', 'docs/reference.es.md']) assert.match(read(file), /\]\(\.\.\/test\//)
})

test('the figures in the READMEs are the measured ones and come before the installation', () => {
  const results = JSON.parse(read('bench/results.json'))
  for (const lang of ['en', 'es']) {
    const { svg, proof, image, readme } = render(results, lang)
    assert.equal(read(image), svg, `${image}: run node bench/render.mjs`)
    const text = read(readme)
    assert.ok(text.includes(proof), `${readme}: run node bench/render.mjs`)
    assert.ok(text.indexOf(proof) < text.indexOf('/plugin marketplace add'))
  }
})
