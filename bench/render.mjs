// Writes the figures of the READMEs from bench/results.json, so that they cannot drift apart.
//   node bench/render.mjs          rewrites docs/assets/numbers*.svg and the proof blocks
import { readFileSync, writeFileSync } from 'node:fs'

const path = (file) => new URL(`../${file}`, import.meta.url)
const read = (file) => readFileSync(path(file), 'utf8')
const MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace'

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const time = (s) => (s < 60 ? `${+s.toFixed(1)} s` : `${Math.floor(Math.round(s) / 60)} min ${Math.round(s) % 60} s`)
const memory = (mb) => (mb < 1000 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`)
// Rounded down: 99.7 % less is shown as 99 %, never as 100 %.
const less = (before, after) => Math.floor((1 - after / before) * 100)

const TEXT = {
  en: {
    number: (text) => text,
    readme: 'README.md', image: 'docs/assets/numbers.svg',
    cpu: 'CPU time', mem: 'peak memory', wall: 'total time', less: 'less', more: 'more', on: 'on your computer', here: 'Here', there: 'Imperius',
    head: ['On your computer', 'Running it here', 'With Imperius', 'Difference'],
    what: (r) => `Installing, type-checking, building and testing [Vue ${r.vue}](bench/workload.sh) on ${r.machine}. Median of ${r.local.length} local and ${r.imperius.length} cloud runs, ${r.date}. [Raw data and how to repeat it](bench/README.md).`,
  },
  es: {
    // 10.4 s and 97% are written 10,4 s and 97 % in Spanish.
    number: (text) => text.replace(/(\d)\.(\d)/g, '$1,$2').replace('%', ' %'),
    readme: 'README.es.md', image: 'docs/assets/numbers.es.svg',
    cpu: 'tiempo de CPU', mem: 'memoria máxima', wall: 'tiempo total', less: 'menos', more: 'más', on: 'en tu equipo', here: 'Aquí', there: 'Imperius',
    head: ['En tu equipo', 'Ejecutándolo aquí', 'Con Imperius', 'Diferencia'],
    what: (r) => `Instalar, comprobar tipos, compilar y probar [Vue ${r.vue}](bench/workload.sh) en ${r.machine}. Mediana de ${r.local.length} ejecuciones locales y ${r.imperius.length} en la nube, ${r.date}. [Datos y cómo repetirlo](bench/README.md).`,
  },
}

export function render(results, lang) {
  const t = TEXT[lang]
  const pick = (key) => [median(results.local.map((r) => r[key])), median(results.imperius.map((r) => r[key]))]
  const rows = [[t.cpu, ...pick('cpuSeconds'), time], [t.mem, ...pick('peakMemoryMB'), memory], [t.wall, ...pick('wallSeconds'), time]]
    .map(([name, before, after, show]) => {
      const saved = less(before, after)
      const big = saved >= 0 ? `${saved}%` : `${Math.ceil((after / before - 1) * 100)}%`
      return { name, before: t.number(show(before)), after: t.number(show(after)), big: t.number(big), word: saved >= 0 ? t.less : t.more, share: Math.min(1, after / before) }
    })
  const tiles = rows.map((r, i) => {
    const x = 48 + i * 404
    return `<text x="${x}" y="104" font-family="${MONO}" font-size="76" font-weight="700" fill="${r.word === t.less ? '#8FE36B' : '#F3F0E6'}">${r.big.replace(' %', '<tspan dx="14">%</tspan>')}</text>
<text x="${x}" y="142" font-family="${MONO}" font-size="21" fill="#F3F0E6">${r.word} ${r.name}</text>
<rect x="${x}" y="172" width="340" height="6" rx="3" fill="#4D5A50"/><rect x="${x}" y="172" width="${Math.max(4, 340 * r.share).toFixed(1)}" height="6" rx="3" fill="#8FE36B"/>
<text x="${x}" y="210" font-family="${MONO}" font-size="17" fill="#9AA79D">${r.before} → ${r.after}</text>`
  })
  const label = rows.map((r) => `${r.big} ${r.word} ${r.name}: ${r.before} → ${r.after}`).join('. ')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 244" role="img" aria-label="${label}">
<rect width="1280" height="244" rx="14" fill="#0E1210"/>
${tiles.join('\n')}
</svg>
`
  const proof = `<!-- proof:start -->
<p align="center"><img src="${t.image}" alt="${label}" width="100%"></p>

<p align="center"><sub>

${t.what(results)}

</sub></p>
<!-- proof:end -->`
  return { svg, proof, image: t.image, readme: t.readme }
}

export const BLOCK = /<!-- proof:start -->[\s\S]*<!-- proof:end -->/

if (process.argv[1]?.endsWith('render.mjs')) {
  const results = JSON.parse(read('bench/results.json'))
  for (const lang of Object.keys(TEXT)) {
    const { svg, proof, image, readme } = render(results, lang)
    writeFileSync(path(image), svg)
    writeFileSync(path(readme), read(readme).replace(BLOCK, () => proof))
  }
}
