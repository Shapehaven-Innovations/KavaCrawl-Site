// Guards on the Prettier format gate (.prettierrc.json, .prettierignore, the "Check formatting" step in ci.yml).
// The gate covers the hand-written sources only. scripts/lib/site/render.mjs, hubs.mjs and site-pipeline.mjs read
// bar.css, hubs.css, bar-client.mjs, hubs-client.mjs and footer.fragment.html with readFileSync and inline them into
// every generated page, so reformatting any of them rewrites all ~700 bars/** pages, bumps their lastmod and pings
// IndexNow for every URL with no visible change. These tests keep those files, the generated output and the pinned
// fixtures out of Prettier's reach, and keep the daily pipeline free of a formatter.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = new URL('../', import.meta.url)
const read = (p) => readFileSync(new URL(p, root), 'utf8')
const uncommented = (text) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))

const ignore = uncommented(read('.prettierignore'))
const reincluded = ignore.filter((l) => l.startsWith('!')).map((l) => l.slice(1))

const walk = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.mjs') ? [p] : []
  })

// Every assets/ file a script reads or names: a superset of what gets inlined, which is the safe side.
const assetsNamedByScripts = new Set()
for (const file of walk(fileURLToPath(new URL('scripts/', root)))) {
  const text = readFileSync(file, 'utf8')
  for (const m of text.matchAll(/assets\/([\w.-]+\.(?:css|mjs|js|html))/g)) assetsNamedByScripts.add(m[1])
  for (const m of text.matchAll(/asset\('([\w.-]+)'\)/g)) assetsNamedByScripts.add(m[1])
}

test('.prettierignore keeps Prettier off generated output, data and pinned fixtures', () => {
  const required = ['bars/', 'sitemap*.xml', 'lastmod.json', 'slugs.json', 'mapdata/', 'vendor/', 'tests/fixtures/', '*.html']
  for (const p of required) assert.ok(ignore.includes(p), `.prettierignore must list ${p}`)
  for (const p of reincluded) {
    assert.ok(!/^(bars|mapdata|vendor|tests\/fixtures)\//.test(p) && !/\.(html|xml)$/.test(p), `${p} must not be re-included`)
  }
})

test('every asset the scripts inline into pages stays ignored by Prettier', () => {
  for (const name of ['bar.css', 'hubs.css', 'bar-client.mjs', 'hubs-client.mjs', 'footer.fragment.html']) {
    assert.ok(assetsNamedByScripts.has(name), `expected scripts/ to read assets/${name}; if that changed, update this test`)
  }
  // assets/* rather than assets/: gitignore semantics cannot re-include a file under an excluded directory.
  assert.ok(ignore.includes('assets/*'), '.prettierignore must list assets/*')
  for (const name of assetsNamedByScripts) {
    assert.ok(!reincluded.includes(`assets/${name}`), `assets/${name} is read by scripts/ (inlined into pages) and must stay ignored`)
  }
  // The only served, non-inlined module. Anything else re-included must be argued for here.
  assert.deepEqual(reincluded, ['assets/dash-render.mjs'])
})

test('.prettierrc.json matches the house style', () => {
  const rc = JSON.parse(read('.prettierrc.json'))
  assert.equal(rc.semi, false)
  assert.equal(rc.singleQuote, true)
  assert.ok(Number.isInteger(rc.printWidth) && rc.printWidth >= 100 && rc.printWidth <= 160, 'printWidth within 100..160')
})

test('ci.yml runs the pinned Prettier check; the pipelines never gain one', () => {
  const ci = read('.github/workflows/ci.yml')
  const code = ci
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n')
  const step = code.split(/\n(?= {6}- )/).find((s) => /prettier/.test(s))
  assert.ok(step, 'ci.yml has no Prettier step')
  assert.match(step, /^\s+run: npx --yes prettier@\d+\.\d+\.\d+ --check \.\s*$/m, 'exact pin, --check over the repo root')
  // One version everywhere: the run step, the local how-to in the comments, and the .prettierignore header.
  const pins = new Set([...(ci + read('.prettierignore')).matchAll(/prettier@(\S+)/g)].map((m) => m[1]))
  assert.equal(pins.size, 1, `one Prettier pin, got ${[...pins].join(', ')}`)
  for (const name of ['site-pipeline.yml', 'refresh-stats.yml']) {
    assert.doesNotMatch(read(`.github/workflows/${name}`), /prettier/i, `${name}: generated output stays unformatted`)
  }
})
