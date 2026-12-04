import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { run, main } from '../scripts/site-pipeline.mjs'
import { validateSite } from '../scripts/validate-site.mjs'
import { renderBar } from '../scripts/lib/site/render.mjs'
import { submitIndexNow } from '../scripts/lib/site/indexnow.mjs'
import { SQL } from '../scripts/lib/site/queries.mjs'

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/site/${name}`, import.meta.url), 'utf8'))
const footer = readFileSync(new URL('../assets/footer.fragment.html', import.meta.url), 'utf8')
const env = { CLOUDFLARE_API_TOKEN: 't', CLOUDFLARE_ACCOUNT_ID: 'a', D1_DATABASE_ID: 'd' }
const NOW = '2026-10-28'
const SITE = 'https://kavacrawl.app'
const OLD_SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://kavacrawl.app/</loc>
  </url>
  <url>
    <loc>https://kavacrawl.app/guides/a/</loc>
    <lastmod>2026-10-27</lastmod>
  </url>
</urlset>
`

/** fetchFn answering each of the five SQL queries from a data object, in the D1 REST response shape. */
function fakeD1(data) {
  const calls = []
  const fn = async (url, init) => {
    const { sql } = JSON.parse(init.body)
    calls.push(sql)
    const key = Object.keys(SQL).find((k) => SQL[k] === sql)
    if (!key) throw new Error(`unexpected sql ${sql}`)
    const rows = data[key] ?? []
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, result: [{ success: true, results: rows, meta: { rows_read: rows.length + 1 } }] }),
    }
  }
  fn.calls = calls
  return fn
}

const roots = []
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})

function makeRoot(venues = fixture('venues.json')) {
  const root = mkdtempSync(join(tmpdir(), 'site-pipeline-'))
  roots.push(root)
  mkdirSync(join(root, 'mapdata'))
  mkdirSync(join(root, 'assets'))
  writeFileSync(join(root, 'mapdata/venues.json'), JSON.stringify(venues))
  writeFileSync(join(root, 'assets/footer.fragment.html'), footer)
  writeFileSync(join(root, 'sitemap.xml'), OLD_SITEMAP)
  return root
}

/** { relativePath: content } for every file under root. */
function snapshot(root) {
  const out = {}
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walk(p)
      else out[relative(root, p)] = `${statSync(p).mtimeMs}:${readFileSync(p, 'utf8')}`
    }
  }
  walk(root)
  return out
}

function logger() {
  const lines = []
  const log = (...a) => lines.push(a.join(' '))
  log.text = () => lines.join('\n')
  return log
}

const HOURS_JSON = '[{"open":{"day":1,"time":"1000"},"close":{"day":1,"time":"2200"}}]'

/** n synthetic curated bars in Tampa, all eligible; each has opening hours (so it passes the content gate) unless thinOf(i). */
function synthetic(n, cityOf = () => 'Tampa', thinOf = () => false) {
  const places = []
  const venues = []
  for (let i = 0; i < n; i++) {
    const id = `ChIJSyn${String(i).padStart(4, '0')}`
    places.push({
      place_id: id,
      name: `Bar ${i}`,
      formatted_address: `${100 + i} Main St, ${cityOf(i)}, FL 33602, USA`,
      lat: 27.95 + i / 1000,
      lng: -82.45,
      phone: `(813) 555-${String(1000 + i)}`,
      website: null,
      business_status: 'OPERATIONAL',
      hours_json: thinOf(i) ? null : HOURS_JSON,
      hidden: 0,
    })
    venues.push({ id })
  }
  return { data: { places, scores: [], latestPrices: [], shellHistory: [], events: [] }, venues: { venues } }
}

const opts = (root, fetchFn, extra = {}) => ({
  root,
  env,
  now: NOW,
  dryRun: false,
  rebuildAll: false,
  maxNewPages: 25,
  fetchFn,
  log: logger(),
  ...extra,
})

test('dry run writes nothing and prints a plan', async () => {
  const root = makeRoot()
  const before = snapshot(root)
  const o = opts(root, fakeD1(fixture('d1.json')), { dryRun: true })
  const s = await run(o)
  assert.deepEqual(snapshot(root), before)
  assert.equal(s.eligible, 5)
  assert.match(o.log.text(), /add \/bars\/fl\/tampa\/kava-haven\/index\.html/)
  assert.match(o.log.text(), /dry run/i)
  assert.ok(s.rowsRead > 0)
  assert.match(o.log.text(), new RegExp(`rows read: ${s.rowsRead}`))
})

test('aborts and writes nothing when eligible count is zero', async () => {
  const root = makeRoot({ venues: [{ id: 'ChIJDddddd444' }, { id: 'ChIJGggggg777' }] })
  const before = snapshot(root)
  await assert.rejects(run(opts(root, fakeD1(fixture('d1.json')))), /eligible/)
  assert.deepEqual(snapshot(root), before)
})

test('aborts when eligible falls below 80% of the previous run', async () => {
  const root = makeRoot()
  writeFileSync(join(root, 'lastmod.json'), JSON.stringify({ meta: { eligible: 7 }, files: {} }))
  const before = snapshot(root)
  // 5 of 7 is about 71%: aborts with no writes.
  await assert.rejects(run(opts(root, fakeD1(fixture('d1.json')))), /dropped from 7 to 5/)
  assert.deepEqual(snapshot(root), before)
  // 4 of 5 is exactly 80%: allowed (curated list without the Clearwater bar gives 4 eligible).
  const venues = fixture('venues.json')
  venues.venues = venues.venues.filter((v) => v.id !== 'ChIJEeeeee555')
  const edge = makeRoot(venues)
  writeFileSync(join(edge, 'lastmod.json'), JSON.stringify({ meta: { eligible: 5 }, files: {} }))
  const s = await run(opts(edge, fakeD1(fixture('d1.json'))))
  assert.equal(s.eligible, 4)
})

test('aborts when fewer than half of the curated bars are in D1', async () => {
  const venues = fixture('venues.json')
  venues.venues.push(...Array.from({ length: 10 }, (_, i) => ({ id: `ChIJGone${i}` })))
  const root = makeRoot(venues)
  const before = snapshot(root)
  await assert.rejects(run(opts(root, fakeD1(fixture('d1.json')))), /curated/)
  assert.deepEqual(snapshot(root), before)
})

test('skips a curated id absent from D1 and lists it', async () => {
  const root = makeRoot()
  const o = opts(root, fakeD1(fixture('d1.json')))
  const s = await run(o)
  assert.equal(s.skipped['not-in-d1'], 1)
  assert.ok(s.skippedIds.includes('ChIJMissing999'))
  assert.match(o.log.text(), /ChIJMissing999 \(not-in-d1\)/)
  assert.equal(s.eligible, 5)
})

test('a failing render skips that bar and the run continues', async () => {
  const { data, venues } = synthetic(25)
  const root = makeRoot(venues)
  const renderBarFn = (bar, ctx) => {
    if (bar.place_id === 'ChIJSyn0003') throw new Error('boom')
    return `<p>${bar.name} ${ctx.indexable}</p>`
  }
  const o = opts(root, fakeD1(data), { renderBarFn })
  const s = await run(o)
  assert.equal(s.skipped['render-error'], 1)
  assert.ok(s.skippedIds.includes('ChIJSyn0003'))
  assert.ok(!existsSync(join(root, 'bars/fl/tampa/bar-3/index.html')))
  assert.ok(existsSync(join(root, 'bars/fl/tampa/bar-4/index.html')))
  assert.match(o.log.text(), /ChIJSyn0003 \(render-error: boom\)/)
})

test('more than 5% render failures aborts', async () => {
  const { data, venues } = synthetic(25)
  const root = makeRoot(venues)
  const before = snapshot(root)
  const renderBarFn = (bar) => {
    if (bar.place_id === 'ChIJSyn0003' || bar.place_id === 'ChIJSyn0004') throw new Error('boom')
    return '<p></p>'
  }
  await assert.rejects(run(opts(root, fakeD1(data), { renderBarFn })), /render/)
  assert.deepEqual(snapshot(root), before)
})

test('second run with unchanged inputs writes nothing', async () => {
  const root = makeRoot()
  const first = await run(opts(root, fakeD1(fixture('d1.json'))))
  assert.ok(first.written > 0)
  const before = snapshot(root)
  delete before['.site-changed-urls.txt']
  const second = await run(opts(root, fakeD1(fixture('d1.json'))))
  assert.equal(second.written, 0)
  assert.equal(second.unchanged, first.written)
  const after = snapshot(root)
  assert.equal(after['.site-changed-urls.txt'].replace(/^[^:]*:/, ''), '')
  delete after['.site-changed-urls.txt']
  assert.deepEqual(after, before)
})

test('rebuildAll rewrites every page', async () => {
  const root = makeRoot()
  const first = await run(opts(root, fakeD1(fixture('d1.json'))))
  const second = await run(opts(root, fakeD1(fixture('d1.json')), { rebuildAll: true }))
  assert.equal(second.written, first.written)
  assert.equal(second.unchanged, 0)
})

test('changed-urls file lists only indexable changed urls', async () => {
  const root = makeRoot()
  await run(opts(root, fakeD1(fixture('d1.json')), { maxNewPages: 2 }))
  const urls = readFileSync(join(root, '.site-changed-urls.txt'), 'utf8').split('\n').filter(Boolean)
  // Admission order: Index total desc: kava-haven (80.5), kava-haven-bbbbbb (70); orlando (65) and root-down (null) wait.
  assert.ok(urls.includes(`${SITE}/bars/fl/tampa/kava-haven/`))
  assert.ok(urls.includes(`${SITE}/bars/fl/tampa/kava-haven-bbbbbb/`))
  assert.ok(urls.includes(`${SITE}/bars/`))
  assert.ok(!urls.some((u) => u.includes('orlando-kava') || u.includes('root-down-kava')))
  const noindex = readFileSync(join(root, 'bars/fl/orlando/orlando-kava/index.html'), 'utf8')
  assert.match(noindex, /<meta name="robots" content="noindex">/)
  // Nothing changed on the next run: the file is emptied.
  await run(opts(root, fakeD1(fixture('d1.json')), { maxNewPages: 0 }))
  assert.equal(readFileSync(join(root, '.site-changed-urls.txt'), 'utf8'), '')
})

test('with fewer admissions than eligible bars the output tree still validates (hubs exist for every breadcrumb)', async () => {
  const root = makeRoot()
  const s = await run(opts(root, fakeD1(fixture('d1.json')), { maxNewPages: 1 }))
  assert.ok(s.eligible > 1)
  assert.deepEqual(validateSite(root), { ok: true, errors: [], warnings: [] })
  const orlando = readFileSync(join(root, 'bars/fl/orlando/index.html'), 'utf8')
  assert.match(orlando, /name="robots" content="noindex"/)
  const urls = readFileSync(join(root, '.site-changed-urls.txt'), 'utf8')
  assert.doesNotMatch(urls, /orlando\/\n/)
  assert.doesNotMatch(readFileSync(join(root, 'sitemap-bars-fl.xml'), 'utf8'), /\/bars\/fl\/orlando\//)
})

test('admitted bars stay admitted across runs and only they reach the sitemaps', async () => {
  const root = makeRoot()
  const a = await run(opts(root, fakeD1(fixture('d1.json')), { maxNewPages: 2 }))
  assert.deepEqual(a.newlyAdmitted, ['ChIJAaaaaa111', 'ChIJBbbbbb222'])
  const b = await run(opts(root, fakeD1(fixture('d1.json')), { maxNewPages: 1 }))
  assert.deepEqual(b.newlyAdmitted, ['ChIJHhhhhh888'])
  const lastmod = JSON.parse(readFileSync(join(root, 'lastmod.json'), 'utf8'))
  assert.equal(lastmod.meta.eligible, 5)
  assert.equal(lastmod.files['/bars/fl/clearwater/no-phone-kava/index.html'].admitted, undefined)
  assert.equal(lastmod.files['/bars/fl/tampa/kava-haven/index.html'].admitted, true)
  assert.equal(lastmod.files['/bars/fl/st-petersburg/root-down-kava/index.html'].admitted, undefined)
  const fl = readFileSync(join(root, 'sitemap-bars-fl.xml'), 'utf8')
  assert.match(fl, /<loc>https:\/\/kavacrawl\.app\/bars\/fl\/orlando\/orlando-kava\/<\/loc>\n    <lastmod>2026-10-28<\/lastmod>/)
  assert.doesNotMatch(fl, /root-down-kava/)
  assert.doesNotMatch(fl, /<loc>https:\/\/kavacrawl\.app\/bars\/fl\/<\/loc>/, 'hubs stay out of the sitemaps')
  const slugs = readFileSync(join(root, 'slugs.json'), 'utf8')
  assert.equal(slugs, JSON.stringify(JSON.parse(slugs), Object.keys(JSON.parse(slugs)).sort(), 2) + '\n')
  assert.equal(JSON.parse(slugs).ChIJAaaaaa111, '/bars/fl/tampa/kava-haven/')
})

test('sitemap-pages.xml keeps every url from the old sitemap and sitemap.xml becomes the index', async () => {
  const root = makeRoot()
  await run(opts(root, fakeD1(fixture('d1.json'))))
  const pages = readFileSync(join(root, 'sitemap-pages.xml'), 'utf8')
  assert.match(pages, /<loc>https:\/\/kavacrawl\.app\/<\/loc>/)
  assert.match(pages, /<loc>https:\/\/kavacrawl\.app\/guides\/a\/<\/loc>\n    <lastmod>2026-10-27<\/lastmod>/)
  const index = readFileSync(join(root, 'sitemap.xml'), 'utf8')
  assert.match(index, /<sitemapindex/)
  assert.ok(index.indexOf('sitemap-pages.xml') < index.indexOf('sitemap-bars-fl.xml'))
  // A hand edit to sitemap-pages.xml survives the next run.
  writeFileSync(
    join(root, 'sitemap-pages.xml'),
    pages.replace('</urlset>', '  <url>\n    <loc>https://kavacrawl.app/guides/b/</loc>\n  </url>\n</urlset>'),
  )
  await run(opts(root, fakeD1(fixture('d1.json'))))
  assert.match(readFileSync(join(root, 'sitemap-pages.xml'), 'utf8'), /guides\/b\//)
  assert.match(readFileSync(join(root, 'sitemap-pages.xml'), 'utf8'), /guides\/a\//)
})

test('a removed bar gets a noindex stub that links to its state hub', async () => {
  const { data, venues } = synthetic(10)
  const root = makeRoot(venues)
  await run(opts(root, fakeD1(data)))
  writeFileSync(join(root, 'mapdata/venues.json'), JSON.stringify({ venues: venues.venues.filter((v) => v.id !== 'ChIJSyn0002') }))
  const s = await run(opts(root, fakeD1(data)))
  assert.equal(s.removed, 1)
  const stub = readFileSync(join(root, 'bars/fl/tampa/bar-2/index.html'), 'utf8')
  assert.match(stub, /<meta name="robots" content="noindex">/)
  assert.match(stub, /<link rel="canonical" href="https:\/\/kavacrawl\.app\/bars\/fl\/tampa\/bar-2\/">/)
  assert.match(stub, /This bar is no longer listed/)
  assert.match(stub, /href="\/bars\/fl\/"/)
  assert.doesNotMatch(readFileSync(join(root, 'sitemap-bars-fl.xml'), 'utf8'), /bar-2\//)
  assert.match(readFileSync(join(root, 'sitemap-bars-fl.xml'), 'utf8'), /bar-3\//)
  // A rerun leaves the stub alone; after 90 days it is deleted.
  assert.equal((await run(opts(root, fakeD1(data), { now: '2026-11-01' }))).written, 0)
  await run(opts(root, fakeD1(data), { now: '2027-02-01' }))
  assert.ok(!existsSync(join(root, 'bars/fl/tampa/bar-2/index.html')))
  const lastmod = JSON.parse(readFileSync(join(root, 'lastmod.json'), 'utf8'))
  assert.equal(lastmod.files['/bars/fl/tampa/bar-2/index.html'], undefined)
})

test('two removed bars get distinct stub titles within the limits, and the site still validates', async () => {
  const { data, venues } = synthetic(10)
  const root = makeRoot(venues)
  await run(opts(root, fakeD1(data)))
  writeFileSync(
    join(root, 'mapdata/venues.json'),
    JSON.stringify({ venues: venues.venues.filter((v) => v.id !== 'ChIJSyn0002' && v.id !== 'ChIJSyn0003') }),
  )
  const s = await run(opts(root, fakeD1(data)))
  assert.equal(s.removed, 2)
  const titles = ['bar-2', 'bar-3'].map((slug) => {
    const html = readFileSync(join(root, `bars/fl/tampa/${slug}/index.html`), 'utf8')
    assert.match(html, /<meta name="robots" content="noindex">/)
    assert.match(html, /<h1>This bar is no longer listed<\/h1>/)
    const title = /<title>([^<]*)<\/title>/.exec(html)[1]
    const desc = /<meta name="description" content="([^"]*)">/.exec(html)[1]
    assert.ok(title.length <= 60 && desc.length <= 155, title)
    assert.equal(title, `No longer listed: ${slug} in Tampa, FL | KavaCrawl`)
    assert.match(desc, /^This bar is no longer listed on KavaCrawl\. See kava bars in Florida\.$/)
    assert.ok(html.includes(`<meta property="og:title" content="${title}">`))
    return title
  })
  assert.notEqual(titles[0], titles[1])
  assert.deepEqual(validateSite(root).errors, [])
})

test('a page retained after a render failure is listed in .site-retained.txt and its lint findings are warnings, not errors', async () => {
  const { data, venues } = synthetic(25) // one failure of 25 is within the 5% the pipeline tolerates
  const root = makeRoot(venues)
  // Run 1: bar 2's page is written with an over-long title (as an old renderer might have).
  const badTitle = 'K'.repeat(70)
  const renderBad = (b, c) => {
    const html = renderBar(b, c)
    return b.place_id === 'ChIJSyn0002'
      ? html
          .replace(/<title>[^<]*<\/title>/, `<title>${badTitle}</title>`)
          .replace(/content="[^"]*"(?=>\n<meta property="og:description")/, `content="${badTitle}"`)
      : html
  }
  await run(opts(root, fakeD1(data), { renderBarFn: renderBad }))
  assert.equal(readFileSync(join(root, '.site-retained.txt'), 'utf8'), '', 'nothing retained on a clean run')
  const before = validateSite(root)
  assert.equal(before.ok, false, 'the bad page is a hard error while it is a fresh render')
  // Run 2: bar 2 fails to render, so its stale page is kept; the gate must not block on it.
  const renderFail = (b, c) => {
    if (b.place_id === 'ChIJSyn0002') throw new Error('boom')
    return renderBar(b, c)
  }
  const s = await run(opts(root, fakeD1(data), { renderBarFn: renderFail }))
  assert.deepEqual(s.skippedIds, ['ChIJSyn0002'])
  assert.equal(readFileSync(join(root, '.site-retained.txt'), 'utf8'), '/bars/fl/tampa/bar-2/index.html\n')
  assert.match(
    readFileSync(join(root, 'bars/fl/tampa/bar-2/index.html'), 'utf8'),
    new RegExp(`<title>${badTitle}</title>`),
    'old page kept',
  )
  const r = validateSite(root)
  assert.deepEqual(r.errors, [])
  assert.equal(r.ok, true)
  assert.equal(r.warnings.length, 1, r.warnings.join('\n'))
  assert.match(r.warnings[0], /^bars\/fl\/tampa\/bar-2\/index\.html: title-too-long: 70 > 60/)
  // Run 3: it renders again, the list empties and the page is fresh and clean.
  await run(opts(root, fakeD1(data)))
  assert.equal(readFileSync(join(root, '.site-retained.txt'), 'utf8'), '')
  assert.deepEqual(validateSite(root), { ok: true, errors: [], warnings: [] })
})

test('sitemap.xml is written last, so a crash before it keeps the old urlset and the seeded pages sitemap', async () => {
  const root = makeRoot()
  const order = []
  const writeFileFn = (p, text) => {
    const rel = relative(root, p)
    if (rel === 'sitemap.xml') throw new Error('disk full')
    order.push(rel)
    writeFileSync(p, text)
  }
  await assert.rejects(run(opts(root, fakeD1(fixture('d1.json')), { writeFileFn })), /disk full/)
  assert.equal(readFileSync(join(root, 'sitemap.xml'), 'utf8'), OLD_SITEMAP)
  assert.match(readFileSync(join(root, 'sitemap-pages.xml'), 'utf8'), /guides\/a\//)
  assert.ok(existsSync(join(root, 'sitemap-bars-fl.xml')))
  assert.ok(order.indexOf('sitemap-pages.xml') >= 0 && order.indexOf('sitemap-bars-fl.xml') >= 0)
  assert.ok(!order.includes('.site-changed-urls.txt'), 'nothing after the index')
  // The next run recovers from sitemap-pages.xml and writes the index.
  await run(opts(root, fakeD1(fixture('d1.json'))))
  assert.match(readFileSync(join(root, 'sitemap.xml'), 'utf8'), /<sitemapindex/)
  assert.match(readFileSync(join(root, 'sitemap-pages.xml'), 'utf8'), /guides\/a\//)
})

test('a lastmod.json key that escapes the site root aborts with no writes', async () => {
  for (const entry of [
    { hash: 'x', lastmod: '2026-10-01' },
    { hash: 'x', lastmod: '2026-01-01', removedOn: '2026-01-02' },
  ]) {
    const root = makeRoot()
    writeFileSync(join(root, 'lastmod.json'), JSON.stringify({ meta: {}, files: { '/bars/../../evil/index.html': entry } }))
    const before = snapshot(root)
    await assert.rejects(run(opts(root, fakeD1(fixture('d1.json')))), /escapes the site root/)
    assert.deepEqual(snapshot(root), before)
    assert.ok(!existsSync(join(root, '..', 'evil')))
  }
})

test('a throw in the indexable render skips that bar like any render failure', async () => {
  const { data, venues } = synthetic(25)
  const root = makeRoot(venues)
  const renderBarFn = (bar, ctx) => {
    if (bar.place_id === 'ChIJSyn0005' && ctx.indexable) throw new Error('late boom')
    return `<p>${bar.name} ${ctx.indexable}</p>`
  }
  const o = opts(root, fakeD1(data), { renderBarFn })
  const s = await run(o)
  assert.equal(s.skipped['render-error'], 1)
  assert.ok(s.skippedIds.includes('ChIJSyn0005'))
  assert.ok(!s.newlyAdmitted.includes('ChIJSyn0005'))
  assert.ok(!existsSync(join(root, 'bars/fl/tampa/bar-5/index.html')))
  assert.doesNotMatch(readFileSync(join(root, 'sitemap-bars-fl.xml'), 'utf8'), /bar-5\//)
  assert.doesNotMatch(readFileSync(join(root, 'bars/fl/tampa/index.html'), 'utf8'), /bar-5\//)
  assert.match(o.log.text(), /ChIJSyn0005 \(render-error: late boom\)/)
  // Two late failures out of 25 is more than 5%: abort.
  const root2 = makeRoot(venues)
  const two = (bar, ctx) => {
    if (ctx.indexable && (bar.place_id === 'ChIJSyn0005' || bar.place_id === 'ChIJSyn0006')) throw new Error('x')
    return '<p></p>'
  }
  const before = snapshot(root2)
  await assert.rejects(run(opts(root2, fakeD1(data), { renderBarFn: two })), /render/)
  assert.deepEqual(snapshot(root2), before)
})

const locsOf = (xml) => [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])

test('indexable hubs are listed in sitemap-hubs.xml, second in the index', async () => {
  const root = makeRoot()
  await run(opts(root, fakeD1(fixture('d1.json')), { maxNewPages: 2 }))
  const hubs = readFileSync(join(root, 'sitemap-hubs.xml'), 'utf8')
  // Only Tampa bars are admitted: Clearwater, Orlando and St. Petersburg hubs are noindex and stay out.
  assert.deepEqual(locsOf(hubs), [`${SITE}/bars/`, `${SITE}/bars/fl/`, `${SITE}/bars/fl/tampa/`])
  assert.equal([...hubs.matchAll(/<lastmod>2026-10-28<\/lastmod>/g)].length, 3)
  assert.match(readFileSync(join(root, 'bars/fl/orlando/index.html'), 'utf8'), /<meta name="robots" content="noindex">/)
  assert.deepEqual(locsOf(readFileSync(join(root, 'sitemap.xml'), 'utf8')), [
    `${SITE}/sitemap-pages.xml`,
    `${SITE}/sitemap-hubs.xml`,
    `${SITE}/sitemap-bars-fl.xml`,
  ])
  assert.deepEqual(validateSite(root).errors, [])
  // Unchanged inputs: nothing rewritten, sitemap-hubs.xml included.
  const before = snapshot(root)
  delete before['.site-changed-urls.txt']
  const again = await run(opts(root, fakeD1(fixture('d1.json')), { maxNewPages: 0 }))
  assert.equal(again.written, 0)
  const after = snapshot(root)
  delete after['.site-changed-urls.txt']
  assert.deepEqual(after, before)
})

test('a hub that loses its admitted bars goes noindex and leaves sitemap-hubs.xml', async () => {
  // Bars 0 and 9 are in Ocala, the rest in Tampa. Only bar 0 is admitted (no Index data: place_id order).
  const { data, venues } = synthetic(10, (i) => (i === 0 || i === 9 ? 'Ocala' : 'Tampa'))
  const root = makeRoot(venues)
  await run(opts(root, fakeD1(data), { maxNewPages: 1 }))
  assert.deepEqual(locsOf(readFileSync(join(root, 'sitemap-hubs.xml'), 'utf8')), [
    `${SITE}/bars/`,
    `${SITE}/bars/fl/`,
    `${SITE}/bars/fl/ocala/`,
  ])
  // Bar 0 leaves the curated list: Ocala still has bar 9 (not admitted), so its hub stays but goes noindex.
  writeFileSync(join(root, 'mapdata/venues.json'), JSON.stringify({ venues: venues.venues.filter((v) => v.id !== 'ChIJSyn0000') }))
  await run(opts(root, fakeD1(data), { maxNewPages: 0 }))
  assert.match(readFileSync(join(root, 'bars/fl/ocala/index.html'), 'utf8'), /<meta name="robots" content="noindex">/)
  assert.ok(!existsSync(join(root, 'sitemap-hubs.xml')), 'leftover sitemap-hubs.xml deleted when no hub is indexable')
  assert.doesNotMatch(readFileSync(join(root, 'sitemap.xml'), 'utf8'), /sitemap-hubs/)
  assert.deepEqual(validateSite(root).errors, [])
  // A later admission brings it back.
  await run(opts(root, fakeD1(data), { maxNewPages: 1 }))
  assert.ok(locsOf(readFileSync(join(root, 'sitemap-hubs.xml'), 'utf8')).includes(`${SITE}/bars/`))
})

// ---------- content gate ----------

const GATE = { d1: fixture('gate-d1.json'), venues: fixture('gate-venues.json') }
const RICH = '/bars/fl/tampa/rich-kava/index.html'
const BARE = '/bars/fl/ocala/bare-kava/index.html'
const PAST = '/bars/fl/tampa/past-event-kava/index.html'
const noindexRe = /<meta name="robots" content="noindex">/
const lastmodOf = (root) => JSON.parse(readFileSync(join(root, 'lastmod.json'), 'utf8'))

test('thin bars render noindex and stay out of the sitemaps, hub counts and the IndexNow list; rich ones are admitted', async () => {
  const root = makeRoot(GATE.venues)
  const o = opts(root, fakeD1(GATE.d1))
  const s = await run(o)
  assert.equal(s.eligible, 6)
  assert.equal(s.indexable, 4)
  assert.equal(s.thin, 2)
  assert.equal(s.heldBackNew, 2)
  assert.deepEqual(s.flippedToNoindex, [])
  assert.deepEqual(s.flippedBack, [])
  assert.deepEqual(s.newlyAdmitted, ['ChIJGateEvnt004', 'ChIJGateHour002', 'ChIJGateMenu003', 'ChIJGateRich001'])
  assert.deepEqual(s.thinLeads, { website: 2, phone: 1, index: 1, pastEventsOnly: 1 })
  assert.match(readFileSync(join(root, BARE.slice(1)), 'utf8'), noindexRe)
  assert.match(readFileSync(join(root, PAST.slice(1)), 'utf8'), noindexRe)
  assert.doesNotMatch(readFileSync(join(root, RICH.slice(1)), 'utf8'), /name="robots"/)
  const fl = readFileSync(join(root, 'sitemap-bars-fl.xml'), 'utf8')
  assert.match(fl, /rich-kava\//)
  assert.doesNotMatch(fl, /bare-kava|past-event-kava/)
  assert.deepEqual(locsOf(readFileSync(join(root, 'sitemap-hubs.xml'), 'utf8')), [
    `${SITE}/bars/`,
    `${SITE}/bars/fl/`,
    `${SITE}/bars/fl/tampa/`,
  ])
  const ocala = readFileSync(join(root, 'bars/fl/ocala/index.html'), 'utf8')
  assert.match(ocala, noindexRe)
  assert.match(ocala, /No bars listed here yet\./)
  const tampa = readFileSync(join(root, 'bars/fl/tampa/index.html'), 'utf8')
  assert.match(tampa, /<div class="stat"><b>4<\/b><span>bars listed<\/span><\/div>/)
  assert.doesNotMatch(tampa, /past-event-kava/)
  const landing = readFileSync(join(root, 'bars/index.html'), 'utf8')
  assert.match(landing, /<div class="stat"><b>4<\/b><span>bars listed<\/span><\/div>/)
  const urls = readFileSync(join(root, '.site-changed-urls.txt'), 'utf8')
  assert.match(urls, /rich-kava\//)
  assert.doesNotMatch(urls, /bare-kava|past-event-kava|\/ocala\//)
  const lm = lastmodOf(root)
  assert.equal(lm.meta.thin, 2)
  assert.deepEqual([lm.files[BARE].admitted, lm.files[BARE].thin], [undefined, true])
  assert.deepEqual([lm.files[PAST].admitted, lm.files[PAST].thin], [undefined, true])
  assert.deepEqual([lm.files[RICH].admitted, lm.files[RICH].thin], [true, undefined])
  assert.deepEqual(validateSite(root), { ok: true, errors: [], warnings: [] })
  assert.match(o.log.text(), /content gate: 4 indexable, 2 held back as thin .* 33\.3% of 6 rendered \(valve 40%\)/)
  assert.match(o.log.text(), /flipped to noindex: 0 \(valve 25 per run; first gated run: baseline is each page on disk\)/)
  assert.match(o.log.text(), /held back, never admitted \(take no slot of the daily cap of 25\): 2/)
  assert.match(o.log.text(), /leads among the held back: website 2, phone 1, Index score 1, past events only 1/)
})

test('the daily cap counts only indexable admissions: a thin bar takes no slot', async () => {
  const five = synthetic(30, undefined, (i) => i < 5)
  const root = makeRoot(five.venues)
  const s = await run(opts(root, fakeD1(five.data), { maxNewPages: 25 }))
  assert.equal(s.newlyAdmitted.length, 25)
  assert.ok(
    s.newlyAdmitted.every((id) => Number(id.slice(-4)) >= 5),
    'the 25 slots go to rich bars',
  )
  assert.equal(s.indexable, 25)
  assert.equal(s.heldBackNew, 5)
  // Fewer rich bars than the cap: every rich one is admitted and the thin ones still wait.
  const ten = synthetic(30, undefined, (i) => i < 10)
  const root2 = makeRoot(ten.venues)
  const s2 = await run(opts(root2, fakeD1(ten.data), { maxNewPages: 25 }))
  assert.equal(s2.newlyAdmitted.length, 20)
  assert.equal(s2.thin, 10)
  assert.equal(s2.heldBackNew, 10)
  assert.equal(lastmodOf(root2).files['/bars/fl/tampa/bar-0/index.html'].admitted, undefined)
  // Once a held-back bar has data it competes for a slot like any new bar.
  const s3 = await run(opts(root2, fakeD1(synthetic(30).data), { maxNewPages: 3, now: '2026-10-29' }))
  assert.deepEqual(s3.newlyAdmitted, ['ChIJSyn0000', 'ChIJSyn0001', 'ChIJSyn0002'])
  assert.equal(s3.thin, 0)
})

test('an admitted page that goes thin flips to noindex and leaves the sitemaps; with data back it flips back without a cap slot; other lastmods do not churn', async () => {
  const rich = synthetic(10)
  const root = makeRoot(rich.venues)
  const s1 = await run(opts(root, fakeD1(rich.data)))
  assert.equal(s1.indexable, 10)
  const bar3 = '/bars/fl/tampa/bar-3/index.html'
  const bar4 = '/bars/fl/tampa/bar-4/index.html'
  const before = lastmodOf(root)
  // Bar 3 loses its hours.
  const lost = synthetic(10, undefined, (i) => i === 3)
  const o2 = opts(root, fakeD1(lost.data), { maxNewPages: 0 })
  const s2 = await run(o2)
  assert.deepEqual(s2.flippedToNoindex, [bar3])
  assert.deepEqual(s2.flippedBack, [])
  assert.equal(s2.thin, 1)
  assert.equal(s2.indexable, 9)
  assert.equal(s2.heldBackNew, 0, 'it keeps its admission')
  assert.match(readFileSync(join(root, bar3.slice(1)), 'utf8'), noindexRe)
  assert.doesNotMatch(readFileSync(join(root, 'sitemap-bars-fl.xml'), 'utf8'), /bar-3\//)
  assert.match(readFileSync(join(root, 'sitemap-bars-fl.xml'), 'utf8'), /bar-4\//)
  assert.match(readFileSync(join(root, 'bars/fl/tampa/index.html'), 'utf8'), /<div class="stat"><b>9<\/b><span>bars listed<\/span><\/div>/)
  const urls2 = readFileSync(join(root, '.site-changed-urls.txt'), 'utf8').split('\n').filter(Boolean)
  assert.deepEqual(
    urls2,
    [`${SITE}/bars/`, `${SITE}/bars/fl/`, `${SITE}/bars/fl/tampa/`],
    'the hubs changed; the noindex page is not pinged',
  )
  const mid = lastmodOf(root)
  assert.deepEqual([mid.files[bar3].admitted, mid.files[bar3].thin], [true, true])
  assert.equal(mid.meta.thin, 1)
  assert.deepEqual(mid.files[bar4], before.files[bar4], 'an untouched page keeps hash and lastmod')
  assert.deepEqual(validateSite(root), { ok: true, errors: [], warnings: [] })
  assert.match(o2.log.text(), /flipped to noindex: 1 \(valve 25 per run\)\n {4}\/bars\/fl\/tampa\/bar-3\/index\.html/)
  // Data returns on a later day: indexable again although the cap is 0 (no new admission needed).
  const o3 = opts(root, fakeD1(rich.data), { maxNewPages: 0, now: '2026-10-29' })
  const s3 = await run(o3)
  assert.deepEqual(s3.flippedBack, [bar3])
  assert.deepEqual(s3.flippedToNoindex, [])
  assert.deepEqual(s3.newlyAdmitted, [])
  assert.equal(s3.indexable, 10)
  assert.doesNotMatch(readFileSync(join(root, bar3.slice(1)), 'utf8'), /name="robots"/)
  assert.match(readFileSync(join(root, 'sitemap-bars-fl.xml'), 'utf8'), /bar-3\//)
  const after = lastmodOf(root)
  assert.deepEqual([after.files[bar3].admitted, after.files[bar3].thin, after.files[bar3].lastmod], [true, undefined, '2026-10-29'])
  assert.deepEqual(after.files[bar4], before.files[bar4])
  assert.equal(after.meta.thin, 0)
  assert.match(o3.log.text(), /flipped back to indexable: 1\n {4}\/bars\/fl\/tampa\/bar-3\/index\.html/)
  assert.deepEqual(validateSite(root), { ok: true, errors: [], warnings: [] })
})

test('safety valve: a thin share above the limit aborts with nothing written; exactly at the limit runs', async () => {
  const half = synthetic(10, undefined, (i) => i < 5)
  const root = makeRoot(half.venues)
  const before = snapshot(root)
  await assert.rejects(run(opts(root, fakeD1(half.data))), /content gate would hold back 5 of 10 bars \(50%\), above the 40% valve/)
  assert.deepEqual(snapshot(root), before)
  const four = synthetic(10, undefined, (i) => i < 4)
  const s = await run(opts(root, fakeD1(four.data)))
  assert.equal(s.thin, 4)
  assert.equal(s.indexable, 6)
  // The share is a config value: a tighter one refuses the same data.
  const root2 = makeRoot(four.venues)
  await assert.rejects(run(opts(root2, fakeD1(four.data), { contentGate: { maxThinShare: 0.3 } })), /above the 30% valve/)
  await assert.rejects(run(opts(root2, fakeD1(four.data), { contentGate: { maxThinShare: 'lots' } })), /contentGate\.maxThinShare/)
})

test('safety valve: more flips to noindex than the limit abort with nothing written; the message says how to unblock', async () => {
  const all = synthetic(100)
  const root = makeRoot(all.venues)
  await run(opts(root, fakeD1(all.data), { maxNewPages: 100 }))
  assert.equal(lastmodOf(root).meta.thin, 0, 'a gated run records its thin count')
  const before = snapshot(root)
  delete before['.site-changed-urls.txt']
  // 30 of 100 go thin: the share (30%) is fine, the flip count is not.
  const thirty = synthetic(100, undefined, (i) => i < 30)
  await assert.rejects(
    run(opts(root, fakeD1(thirty.data), { maxNewPages: 0 })),
    /would flip 30 indexable pages to noindex, above the 25 valve \(contentGate\.maxNoindexFlips\).*raise this value in scripts\/site-config\.json \(contentGate\) for one run via a commit, then restore it/,
  )
  const unchanged = snapshot(root)
  delete unchanged['.site-changed-urls.txt']
  assert.deepEqual(unchanged, before)
  // Exactly the limit passes; a tighter config value refuses it.
  const tf = synthetic(100, undefined, (i) => i < 25)
  await assert.rejects(run(opts(root, fakeD1(tf.data), { maxNewPages: 0, contentGate: { maxNoindexFlips: 5 } })), /above the 5 valve/)
  const s = await run(opts(root, fakeD1(tf.data), { maxNewPages: 0 }))
  assert.equal(s.flippedToNoindex.length, 25)
  assert.equal(s.indexable, 75)
  // The share valve's message says the same.
  const half = synthetic(10, undefined, (i) => i < 5)
  await assert.rejects(
    run(opts(makeRoot(half.venues), fakeD1(half.data))),
    /contentGate\.maxThinShare.*raise this value in scripts\/site-config\.json/,
  )
})

/** lastmod.json as the pipeline wrote it before the gate: no meta.thin, no thin flags, every bar entry admitted. */
function legacyLastmod(root) {
  const lm = lastmodOf(root)
  delete lm.meta.thin
  for (const [k, v] of Object.entries(lm.files)) {
    delete v.thin
    if (k.split('/').length === 6 && !v.removedOn) v.admitted = true
  }
  writeFileSync(join(root, 'lastmod.json'), JSON.stringify(lm, null, 2) + '\n')
}

test('first gated run (legacy lastmod.json): pages already thin on disk are not flips; a data outage against rich pages trips the flip valve before any write', async () => {
  // 100 bars, 30 of them thin all along, built as the pre-gate pipeline left them: admitted, with the thin layout and no noindex.
  const thirty = synthetic(100, undefined, (i) => i < 30)
  const root = makeRoot(thirty.venues)
  await run(opts(root, fakeD1(thirty.data), { maxNewPages: 100 }))
  legacyLastmod(root)
  for (let i = 0; i < 30; i++) {
    const f = join(root, `bars/fl/tampa/bar-${i}/index.html`)
    const html = readFileSync(f, 'utf8').replace('<meta name="robots" content="noindex">\n', '')
    assert.match(html, /<main class="bar thin/)
    assert.doesNotMatch(html, /name="robots"/)
    writeFileSync(f, html)
  }
  // A page file that is missing (lastmod still says admitted) is not a flip and does not crash the run.
  rmSync(join(root, 'bars/fl/tampa/bar-5/index.html'))
  const o = opts(root, fakeD1(thirty.data), { maxNewPages: 0 })
  const s = await run(o)
  assert.deepEqual(s.flippedToNoindex, [], 'the 30 thin-on-disk pages are not unexpected flips')
  assert.equal(s.thin, 30)
  assert.equal(s.indexable, 70)
  assert.match(o.log.text(), /flipped to noindex: 0 \(valve 25 per run; first gated run: baseline is each page on disk\)/)
  assert.match(o.log.text(), /held back, admitted earlier \(keep their admission\): 30/)
  const lm = lastmodOf(root)
  assert.equal(lm.meta.thin, 30)
  assert.deepEqual([lm.files['/bars/fl/tampa/bar-0/index.html'].admitted, lm.files['/bars/fl/tampa/bar-0/index.html'].thin], [true, true])
  assert.match(readFileSync(join(root, 'bars/fl/tampa/bar-0/index.html'), 'utf8'), /<meta name="robots" content="noindex">/)
  assert.doesNotMatch(readFileSync(join(root, 'sitemap-bars-fl.xml'), 'utf8'), /bar-0\//)
  assert.deepEqual(validateSite(root), { ok: true, errors: [], warnings: [] })
  // The next run is gated by lastmod.json alone.
  const forty = synthetic(100, undefined, (i) => i >= 30 && i < 70)
  await assert.rejects(run(opts(root, fakeD1(forty.data), { maxNewPages: 0 })), /would flip 40 indexable pages/)

  // Outage: rich pages on disk (legacy lastmod), then the data behind 30 of them comes back empty: 30 flips > 25, nothing written.
  const all = synthetic(100)
  const root2 = makeRoot(all.venues)
  await run(opts(root2, fakeD1(all.data), { maxNewPages: 100 }))
  legacyLastmod(root2)
  const before = snapshot(root2)
  delete before['.site-changed-urls.txt']
  await assert.rejects(
    run(opts(root2, fakeD1(thirty.data), { maxNewPages: 0 })),
    /would flip 30 indexable pages to noindex, above the 25 valve/,
  )
  const unchanged = snapshot(root2)
  delete unchanged['.site-changed-urls.txt']
  assert.deepEqual(unchanged, before)
  // 25 flips on a first gated run pass, as on any run.
  const s2 = await run(opts(root2, fakeD1(synthetic(100, undefined, (i) => i < 25).data), { maxNewPages: 0 }))
  assert.equal(s2.flippedToNoindex.length, 25)
})

test('first gated run with the events table empty: the events-only bar is a flip and a zero valve aborts before any write', async () => {
  const root = makeRoot(GATE.venues)
  await run(opts(root, fakeD1(GATE.d1)))
  legacyLastmod(root)
  const before = snapshot(root)
  delete before['.site-changed-urls.txt']
  // 3 of the 6 fixture bars are thin without events (50%): the share valve is loosened here so the flip valve is the one under test.
  const noEvents = { ...GATE.d1, events: [] }
  await assert.rejects(
    run(opts(root, fakeD1(noEvents), { maxNewPages: 0, contentGate: { maxThinShare: 1, maxNoindexFlips: 0 } })),
    /would flip 1 indexable pages to noindex, above the 0 valve .*events-only-kava.*Is a D1 table \(hours, prices, events\) empty\?/,
  )
  await assert.rejects(
    run(opts(root, fakeD1(noEvents), { maxNewPages: 0 })),
    /would hold back 3 of 6 bars \(50%\)/,
    'with the defaults the share valve trips first',
  )
  const unchanged = snapshot(root)
  delete unchanged['.site-changed-urls.txt']
  assert.deepEqual(unchanged, before)
  // With the default flip valve the single flip is allowed and reported; the two pages thin on disk are not flips.
  const o = opts(root, fakeD1(noEvents), { maxNewPages: 0, contentGate: { maxThinShare: 1 } })
  const s = await run(o)
  assert.deepEqual(s.flippedToNoindex, ['/bars/fl/tampa/events-only-kava/index.html'])
  assert.equal(s.thin, 3)
})

test('dry run prints the gate summary and writes nothing', async () => {
  const root = makeRoot(GATE.venues)
  const before = snapshot(root)
  const o = opts(root, fakeD1(GATE.d1), { dryRun: true })
  const s = await run(o)
  assert.deepEqual(snapshot(root), before)
  assert.equal(s.thin, 2)
  assert.match(o.log.text(), /dry run/)
  assert.match(o.log.text(), /content gate: 4 indexable, 2 held back/)
  assert.match(o.log.text(), /add \/bars\/fl\/ocala\/bare-kava\/index\.html/)
})

test('idempotent: a second run over thin and rich bars writes nothing and keeps lastmod.json byte for byte', async () => {
  const root = makeRoot(GATE.venues)
  const first = await run(opts(root, fakeD1(GATE.d1)))
  assert.ok(first.written > 0)
  const before = snapshot(root)
  delete before['.site-changed-urls.txt']
  const second = await run(opts(root, fakeD1(GATE.d1), { now: '2026-10-29' }))
  assert.equal(second.written, 0)
  assert.equal(second.thin, 2)
  assert.deepEqual(second.flippedToNoindex, [])
  assert.deepEqual(second.flippedBack, [])
  const after = snapshot(root)
  assert.equal(after['.site-changed-urls.txt'].replace(/^[^:]*:/, ''), '')
  delete after['.site-changed-urls.txt']
  assert.deepEqual(after, before)
})

test('the gate summary is appended to GITHUB_STEP_SUMMARY when that is set, and nowhere otherwise', async () => {
  const root = makeRoot(GATE.venues)
  const file = join(root, 'step-summary.md')
  await run(opts(root, fakeD1(GATE.d1), { env: { ...env, GITHUB_STEP_SUMMARY: file } }))
  const text = readFileSync(file, 'utf8')
  assert.match(text, /^## Site build 2026-10-28\n/)
  assert.match(text, /content gate: 4 indexable, 2 held back/)
  assert.match(text, /eligible: 6, admitted: 4 \(4 new\)/)
  assert.doesNotMatch(text, /CLOUDFLARE|token/i)
  // A second run appends; a dry run says so.
  await run(opts(root, fakeD1(GATE.d1), { env: { ...env, GITHUB_STEP_SUMMARY: file }, dryRun: true }))
  assert.equal((readFileSync(file, 'utf8').match(/^## Site build/gm) ?? []).length, 2)
  assert.match(readFileSync(file, 'utf8'), /## Site build 2026-10-28 \(dry run\)/)
  const root2 = makeRoot(GATE.venues)
  await run(opts(root2, fakeD1(GATE.d1)))
  assert.ok(!existsSync(join(root2, 'step-summary.md')))
})

test('submitIndexNow posts in batches and reports ok on 202', async () => {
  const calls = []
  const fetchFn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) })
    return { ok: true, status: 202 }
  }
  const urls = Array.from({ length: 25001 }, (_, i) => `https://kavacrawl.app/bars/${i}/`)
  const r = await submitIndexNow('kavacrawl.app', 'k123', urls, fetchFn)
  assert.deepEqual(r, { ok: true, status: 202, submitted: 25001 })
  assert.equal(calls.length, 3)
  assert.deepEqual(
    calls.map((c) => c.body.urlList.length),
    [10000, 10000, 5001],
  )
  assert.equal(calls[0].url, 'https://api.indexnow.org/indexnow')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].body.host, 'kavacrawl.app')
  assert.equal(calls[0].body.key, 'k123')
  assert.equal(calls[0].body.keyLocation, 'https://kavacrawl.app/k123.txt')
  const bad = await submitIndexNow('kavacrawl.app', 'k123', ['https://kavacrawl.app/'], async () => ({ ok: false, status: 403 }))
  assert.deepEqual(bad, { ok: false, status: 403, submitted: 0 })
  assert.deepEqual(
    await submitIndexNow('kavacrawl.app', 'k', [], async () => {
      throw new Error('no call')
    }),
    { ok: true, status: 0, submitted: 0 },
  )
})

test('notify submits the urls in the file with the key file at the site root', async () => {
  const root = makeRoot()
  writeFileSync(join(root, '0123456789abcdef0123456789abcdef.txt'), '0123456789abcdef0123456789abcdef\n')
  writeFileSync(join(root, 'changed.txt'), 'https://kavacrawl.app/bars/\n\nhttps://kavacrawl.app/bars/fl/\n')
  const bodies = []
  const fetchFn = async (url, init) => {
    bodies.push(JSON.parse(init.body))
    return { ok: true, status: 200 }
  }
  const log = logger()
  const code = await main(['notify', join(root, 'changed.txt')], { root, env: {}, fetchFn, log })
  assert.equal(code, 0)
  assert.deepEqual(bodies[0].urlList, ['https://kavacrawl.app/bars/', 'https://kavacrawl.app/bars/fl/'])
  assert.equal(bodies[0].key, '0123456789abcdef0123456789abcdef')
  // An empty file sends nothing.
  writeFileSync(join(root, 'changed.txt'), '')
  assert.equal(await main(['notify', join(root, 'changed.txt')], { root, env: {}, fetchFn, log }), 0)
  assert.equal(bodies.length, 1)
})
