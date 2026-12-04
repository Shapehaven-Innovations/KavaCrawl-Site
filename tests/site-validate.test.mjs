import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buildBars, curatedIds } from '../scripts/lib/site/snapshot.mjs'
import { renderBar } from '../scripts/lib/site/render.mjs'
import { buildHubs } from '../scripts/lib/site/hubs.mjs'
import { buildSitemaps } from '../scripts/lib/site/sitemaps.mjs'
import { validateSite } from '../scripts/validate-site.mjs'

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/site/${name}`, import.meta.url), 'utf8'))
const cfg = JSON.parse(readFileSync(new URL('../scripts/site-config.json', import.meta.url), 'utf8'))
const footerFragment = readFileSync(new URL('../assets/footer.fragment.html', import.meta.url), 'utf8')
const { bars } = buildBars(fixture('d1.json'), curatedIds(fixture('venues.json')), {}, cfg, '2026-10-28')
const ctx = { siteUrl: cfg.SITE_URL, appStoreUrl: cfg.appStoreUrl, footerFragment, indexable: true }
const admitted = new Set(bars.map((b) => b.place_id))

const hubs = buildHubs(bars, admitted, ctx)
const hubEntries = hubs.filter((h) => h.indexable).map((h) => ({ loc: cfg.SITE_URL + h.path.replace(/index\.html$/, '') }))
const barEntries = bars.map((b) => ({ loc: cfg.SITE_URL + b.path, state: b.state }))
const pages = [{ loc: cfg.SITE_URL + '/' }]
const thinBar = { ...bars[0], hours: null, events: [], menu: null, shell: null, index: null, compare: null, history: [] }

/** Builds a valid tree in a temp dir and returns { root, write, read }. */
function tree() {
  const root = mkdtempSync(join(tmpdir(), 'validate-site-'))
  const write = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
  const read = (rel) => readFileSync(join(root, rel), 'utf8')
  for (const b of bars) write(b.path.slice(1) + 'index.html', renderBar(b, ctx))
  for (const h of hubs) write(h.path.slice(1), h.html)
  for (const s of buildSitemaps(barEntries, pages, cfg.SITE_URL, hubEntries)) write(s.path, s.xml)
  return { root, write, read }
}
const run = (fn) => {
  const t = tree()
  try {
    fn(t)
    return validateSite(t.root)
  } finally {
    rmSync(t.root, { recursive: true, force: true })
  }
}
const first = bars[0].path.slice(1) + 'index.html'

test('passes a valid tree', () => {
  const r = run(() => {})
  assert.deepEqual(r.errors, [])
  assert.equal(r.ok, true)
})

test('fails on two h1s', () => {
  const r = run((t) => t.write(first, t.read(first).replace('</main>', '<h1>Second</h1></main>')))
  assert.equal(r.ok, false)
  assert.ok(
    r.errors.some((m) => m.includes(first) && /h1/.test(m)),
    r.errors.join('\n'),
  )
})

test('fails on a canonical that is not the path', () => {
  const r = run((t) =>
    t.write(
      first,
      t.read(first).replace(/<link rel="canonical" href="[^"]*">/, '<link rel="canonical" href="https://kavacrawl.app/bars/fl/nope/">'),
    ),
  )
  assert.ok(
    r.errors.some((m) => m.includes(first) && /canonical/.test(m)),
    r.errors.join('\n'),
  )
})

test('fails on a noindex page listed in a sitemap', () => {
  const r = run((t) =>
    t.write(first, t.read(first).replace('<link rel="canonical"', '<meta name="robots" content="noindex">\n<link rel="canonical"')),
  )
  assert.ok(
    r.errors.some((m) => /noindex/.test(m) && /sitemap/.test(m)),
    r.errors.join('\n'),
  )
})

test('fails on a noindex hub listed in sitemap-hubs.xml', () => {
  const hub = 'bars/fl/tampa/index.html'
  const r = run((t) =>
    t.write(hub, t.read(hub).replace('<link rel="canonical"', '<meta name="robots" content="noindex">\n<link rel="canonical"')),
  )
  assert.ok(r.errors.includes('sitemap-hubs.xml: noindex page /bars/fl/tampa/ listed in sitemap'), r.errors.join('\n'))
  assert.equal(r.errors.length, 1, r.errors.join('\n'))
})

// ---------- content gate (hard failures) ----------

const dropUrl = (xml, path) => xml.replace(new RegExp(`<url>\\s*<loc>[^<]*${path.replace(/[/.]/g, '\\$&')}</loc>[\\s\\S]*?</url>\\s*`), '')

test('fails on an indexable page with the thin layout; the same page noindex and out of the sitemap passes', () => {
  const bad = run((t) => t.write(first, renderBar(thinBar, ctx)))
  assert.deepEqual(bad.errors, [`${first}: indexable page is thin: no hours, events or menu (content gate)`])
  const ok = run((t) => {
    t.write(first, renderBar(thinBar, { ...ctx, indexable: false }))
    t.write('sitemap-bars-fl.xml', dropUrl(t.read('sitemap-bars-fl.xml'), bars[0].path))
  })
  assert.deepEqual(ok.errors, [])
  // Left in the sitemap, the noindex page is the existing hard failure.
  const listed = run((t) => t.write(first, renderBar(thinBar, { ...ctx, indexable: false })))
  assert.deepEqual(listed.errors, [`sitemap-bars-fl.xml: noindex page ${bars[0].path} listed in sitemap`])
  // On a retained (stale) page the thin finding is a warning.
  const stale = run((t) => {
    t.write(first, renderBar(thinBar, ctx))
    t.write('.site-retained.txt', `${first}\n`)
  })
  assert.deepEqual(stale.errors, [])
  assert.deepEqual(stale.warnings, [`${first}: indexable page is thin: no hours, events or menu (content gate)`])
})

test('fails on an indexable page (bar or hub) that is in no sitemap', () => {
  const bar = run((t) => t.write('sitemap-bars-fl.xml', dropUrl(t.read('sitemap-bars-fl.xml'), bars[0].path)))
  assert.deepEqual(bar.errors, [`${first}: indexable page is in no sitemap`])
  const hubMissing = run((t) => t.write('sitemap-hubs.xml', dropUrl(t.read('sitemap-hubs.xml'), '/bars/fl/tampa/')))
  assert.deepEqual(hubMissing.errors, ['bars/fl/tampa/index.html: indexable page is in no sitemap'])
  // A retained page in no sitemap is a warning; a noindex page needs no entry.
  const stale = run((t) => {
    t.write('sitemap-bars-fl.xml', dropUrl(t.read('sitemap-bars-fl.xml'), bars[0].path))
    t.write('.site-retained.txt', `${first}\n`)
  })
  assert.deepEqual(stale.errors, [])
  assert.deepEqual(stale.warnings, [`${first}: indexable page is in no sitemap`])
  const noindex = run((t) => {
    t.write(first, t.read(first).replace('<link rel="canonical"', '<meta name="robots" content="noindex">\n<link rel="canonical"'))
    t.write('sitemap-bars-fl.xml', dropUrl(t.read('sitemap-bars-fl.xml'), bars[0].path))
  })
  assert.deepEqual(noindex.errors, [])
})

test('fails on a sitemap url whose page is missing or noindex (the two existing rules, named for the gate)', () => {
  const r = run((t) => {
    t.write(
      'sitemap-bars-fl.xml',
      t.read('sitemap-bars-fl.xml').replace('</urlset>', `<url><loc>${cfg.SITE_URL}/bars/fl/tampa/ghost/</loc></url></urlset>`),
    )
    t.write(second, t.read(second).replace('<link rel="canonical"', '<meta name="robots" content="noindex">\n<link rel="canonical"'))
  })
  assert.deepEqual(r.errors, [
    `sitemap-bars-fl.xml: noindex page ${bars[1].path} listed in sitemap`,
    `sitemap-bars-fl.xml: url ${cfg.SITE_URL}/bars/fl/tampa/ghost/ has no file`,
  ])
})

test('fails on a broken internal link', () => {
  const r = run((t) => t.write(first, t.read(first).replace('</main>', '<a href="/bars/zz/nowhere/">x</a></main>')))
  assert.ok(
    r.errors.some((m) => m.includes(first) && m.includes('/bars/zz/nowhere/')),
    r.errors.join('\n'),
  )
})

test('fails on invalid JSON-LD', () => {
  const r = run((t) => t.write(first, t.read(first).replace(/(<script type="application\/ld\+json">)[\s\S]*?(<\/script>)/, '$1{oops$2')))
  assert.ok(
    r.errors.some((m) => m.includes(first) && /JSON-LD/.test(m)),
    r.errors.join('\n'),
  )
})

test('fails on missing title, missing description and external script', () => {
  const r = run((t) =>
    t.write(
      first,
      t
        .read(first)
        .replace(/<title>[\s\S]*?<\/title>/, '')
        .replace(/<meta name="description"[^>]*>/, '')
        .replace('</main>', '<script src="https://evil.example/x.js"></script></main>'),
    ),
  )
  assert.ok(r.errors.some((m) => /title/.test(m)))
  assert.ok(r.errors.some((m) => /description/.test(m)))
  assert.ok(r.errors.some((m) => /external script/.test(m)))
})

// ---------- head lint (lib/site/lint.mjs rules, hard failures) ----------

const setTitle = (html, title) => html.replace(/<title>[\s\S]*?<\/title>/, `<title>${title}</title>`)
const setDesc = (html, desc) => html.replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${desc}">`)
const second = bars[1].path.slice(1) + 'index.html'
const hub = 'bars/fl/tampa/index.html'

test('fails on a title over 60 and a description over 155 UTF-16 units; exactly at the limits passes', () => {
  const over = run((t) => t.write(first, setDesc(setTitle(t.read(first), 'K'.repeat(61)), 'D'.repeat(156))))
  assert.ok(
    over.errors.some((m) => m.includes(first) && /title-too-long: 61 > 60/.test(m)),
    over.errors.join('\n'),
  )
  assert.ok(
    over.errors.some((m) => m.includes(first) && /meta-too-long: 156 > 155/.test(m)),
    over.errors.join('\n'),
  )
  assert.equal(over.errors.length, 2, over.errors.join('\n'))
  const at = run((t) => t.write(first, setDesc(setTitle(t.read(first), 'K'.repeat(60)), 'D'.repeat(155))))
  assert.deepEqual(at.errors, [])
})

test('emoji in a title count two units each (surrogate pairs), as in lint_pages.py', () => {
  const ok = run((t) => t.write(first, setTitle(t.read(first), '🌴'.repeat(30))))
  assert.deepEqual(ok.errors, [])
  const bad = run((t) => t.write(first, setTitle(t.read(first), '🌴'.repeat(30) + 'x')))
  assert.ok(
    bad.errors.some((m) => m.includes(first) && /title-too-long: 61 > 60/.test(m)),
    bad.errors.join('\n'),
  )
  // entities count decoded: 60 ampersands pass
  assert.deepEqual(run((t) => t.write(first, setTitle(t.read(first), '&amp;'.repeat(60)))).errors, [])
})

test('fails when two indexable pages share a title, for both pages; a noindex duplicate is exempt', () => {
  const dup = run((t) => t.write(second, setTitle(t.read(second), /<title>([\s\S]*?)<\/title>/.exec(t.read(first))[1])))
  const hits = dup.errors.filter((m) => /duplicate-title/.test(m))
  assert.equal(hits.length, 2, dup.errors.join('\n'))
  assert.ok(hits.some((m) => m.startsWith(first)) && hits.some((m) => m.startsWith(second)))
  assert.ok(hits.every((m) => m.includes(first) && m.includes(second)))
  const hubDup = run((t) => t.write(hub, setTitle(t.read(hub), /<title>([\s\S]*?)<\/title>/.exec(t.read(first))[1])))
  assert.equal(hubDup.errors.filter((m) => /duplicate-title/.test(m)).length, 2, 'hubs take part too')
  const exempt = run((t) => {
    // the duplicate page is noindex and left out of the sitemap, so only its title clashes
    t.write(
      second,
      setTitle(t.read(second), /<title>([\s\S]*?)<\/title>/.exec(t.read(first))[1]).replace(
        '<link rel="canonical"',
        '<meta name="robots" content="noindex">\n<link rel="canonical"',
      ),
    )
    t.write(
      'sitemap-bars-fl.xml',
      t.read('sitemap-bars-fl.xml').replace(new RegExp(`<url>\\s*<loc>[^<]*${bars[1].slug}/</loc>[\\s\\S]*?</url>`), ''),
    )
  })
  assert.deepEqual(exempt.errors, [])
  // a noindex page is still held to the length limit
  const longNoindex = run((t) => {
    t.write(
      second,
      setTitle(t.read(second), 'K'.repeat(61)).replace(
        '<link rel="canonical"',
        '<meta name="robots" content="noindex">\n<link rel="canonical"',
      ),
    )
    t.write(
      'sitemap-bars-fl.xml',
      t.read('sitemap-bars-fl.xml').replace(new RegExp(`<url>\\s*<loc>[^<]*${bars[1].slug}/</loc>[\\s\\S]*?</url>`), ''),
    )
  })
  assert.deepEqual(
    longNoindex.errors.map((m) => m.split(': ')[1]),
    ['title-too-long'],
  )
})

test('lint findings on a retained page (.site-retained.txt) are warnings, including duplicates with a fresh page', () => {
  const long = run((t) => {
    t.write(first, setTitle(t.read(first), 'K'.repeat(61)))
    t.write('.site-retained.txt', `/${first}\n`)
  })
  assert.deepEqual(long.errors, [])
  assert.equal(long.ok, true)
  assert.deepEqual(long.warnings, [`${first}: title-too-long: 61 > 60: ${'K'.repeat(61)}`])
  const dup = run((t) => {
    t.write(second, setTitle(t.read(second), /<title>([\s\S]*?)<\/title>/.exec(t.read(first))[1]))
    t.write('.site-retained.txt', `${second}\n`)
  })
  assert.deepEqual(dup.errors, [], 'the fresh page is not blamed for a stale duplicate')
  assert.equal(dup.warnings.filter((m) => /duplicate-title/.test(m)).length, 2)
  // two fresh pages and a retained one on the same title: the fresh duplicate is still an error, the retained one a warning
  const third = bars[2].path.slice(1) + 'index.html'
  const three = run((t) => {
    const title = /<title>([\s\S]*?)<\/title>/.exec(t.read(first))[1]
    t.write(second, setTitle(t.read(second), title))
    t.write(third, setTitle(t.read(third), title))
    t.write('.site-retained.txt', `${third}\n`)
  })
  assert.equal(three.ok, false)
  assert.deepEqual(
    three.errors.map((m) => m.split(': ')[0]),
    [first, second],
  )
  assert.ok(
    three.errors.every((m) => /^[^ ]+: duplicate-title: /.test(m) && !m.includes(third)),
    three.errors.join('\n'),
  )
  assert.deepEqual(
    three.warnings.map((m) => m.split(': ')[0]),
    [third],
  )
  assert.match(three.warnings[0], /duplicate-title/)
  // a fresh page's own violation stays an error even when another page is retained
  const other = run((t) => {
    t.write(first, setTitle(t.read(first), 'K'.repeat(61)))
    t.write('.site-retained.txt', `${second}\n`)
  })
  assert.equal(other.ok, false)
  assert.deepEqual(other.warnings, [])
  assert.deepEqual(run((t) => t.write('.site-retained.txt', '')).errors, [], 'an empty list changes nothing')
})

test('fails on a missing canonical link', () => {
  const r = run((t) => t.write(first, t.read(first).replace(/<link rel="canonical" href="[^"]*">\n?/, '')))
  assert.deepEqual(r.errors, [`${first}: canonical-missing: no canonical link`])
})

test('fails on a sitemap url with no file and a missing child sitemap', () => {
  const r = run((t) => {
    t.write(
      'sitemap-bars-fl.xml',
      t.read('sitemap-bars-fl.xml').replace('</urlset>', `<url><loc>${cfg.SITE_URL}/bars/fl/tampa/ghost/</loc></url></urlset>`),
    )
    t.write(
      'sitemap.xml',
      t.read('sitemap.xml').replace('</sitemapindex>', `<sitemap><loc>${cfg.SITE_URL}/sitemap-missing.xml</loc></sitemap></sitemapindex>`),
    )
  })
  assert.ok(r.errors.some((m) => m.includes('ghost')))
  assert.ok(r.errors.some((m) => m.includes('sitemap-missing.xml')))
})

test('errors are sorted and deterministic', () => {
  const r = run((t) => t.write(first, t.read(first).replace('</main>', '<h1>B</h1><a href="/bars/zz/">x</a></main>')))
  assert.deepEqual(r.errors, [...r.errors].sort())
})
