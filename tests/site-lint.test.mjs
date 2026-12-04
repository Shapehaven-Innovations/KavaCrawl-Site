// Lint of freshly rendered pages (the CI gate for the renderer): every fixture bar page (indexable and noindex),
// every hub and a synthetic stress set with long, odd and duplicate names must pass the same head rules
// validate-site.mjs applies to the committed site (scripts/lib/site/lint.mjs): title at most 60 UTF-16 units,
// meta description at most 155, canonical present, no two indexable pages with one title.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildBars, curatedIds } from '../scripts/lib/site/snapshot.mjs'
import { renderBar } from '../scripts/lib/site/render.mjs'
import { buildHubs } from '../scripts/lib/site/hubs.mjs'
import { lintPages, headOf, MAX_TITLE, MAX_META } from '../scripts/lib/site/lint.mjs'

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/site/${name}`, import.meta.url), 'utf8'))
const cfg = JSON.parse(readFileSync(new URL('../scripts/site-config.json', import.meta.url), 'utf8'))
const footerFragment = readFileSync(new URL('../assets/footer.fragment.html', import.meta.url), 'utf8')
const ctx = { siteUrl: cfg.SITE_URL, appStoreUrl: cfg.appStoreUrl, footerFragment }
const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/** Renders bars (indexable unless their id is in noindexIds) and their hubs into [{ path, html }]. */
function renderAll(bars, noindexIds = new Set()) {
  const admitted = new Set(bars.filter((b) => !noindexIds.has(b.place_id)).map((b) => b.place_id))
  const pages = bars.map((b) => ({
    path: b.path.slice(1) + 'index.html',
    html: renderBar(b, { ...ctx, indexable: admitted.has(b.place_id) }),
  }))
  for (const h of buildHubs(bars, admitted, ctx)) pages.push({ path: h.path.slice(1), html: h.html })
  return pages
}

test('fixture bar pages and hubs pass the head lint with no duplicate titles', () => {
  const { bars } = buildBars(fixture('d1.json'), curatedIds(fixture('venues.json')), {}, cfg, '2026-10-28')
  assert.ok(bars.length >= 5)
  const pages = renderAll(bars)
  assert.ok(pages.length > bars.length, 'hubs rendered too')
  assert.deepEqual(lintPages(pages), [])
  // the same with every bar noindex (the pipeline's probe render): length rules still hold
  assert.deepEqual(lintPages(renderAll(bars, new Set(bars.map((b) => b.place_id)))), [])
})

/** D1-shaped places for names that stress the title and description rules. */
function stressPlaces() {
  const rows = [
    ['Beach Side Vapors (THC, VAPE, SMOKE, KRATOM, MUSHROOMS, ADULT 21+)', '1518 S Babcock St C, Melbourne, FL 32901, USA'],
    ['The Chill Room Kava Bar of Lake Worth - Original Location', '7392 Lake Worth Rd, Greenacres, FL 33467, USA'],
    ['Kayf Kava Bar and Hookah Lounge LLC', '17010 W Dixie Hwy Ste E (2nd Floor, North Miami Beach, FL 33160, USA'],
    ['Rock and Root tea/kava house and wellness lounge', '2120 S Ridgewood Ave Ste 7B, Edgewater, FL 32141, USA'],
    ['Supercalifragilisticexpialidociouskavabarofthewestcoastandbeyond', '1 Long Word Way, Fort Lauderdale, FL 33301, USA'],
    ['🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴', '2 Palm Ct, Tampa, FL 33602, USA'],
    ['Joe\'s "Kava" & Tea <Lounge> 👨‍👩‍👧‍👦 of the Greater Tampa Bay Area', '3 Quote St, Tampa, FL 33602, USA'],
    ['Kavasutra Kava Bar', '8530 N Wickham Rd Ste 106, Melbourne, FL 32940, USA'],
    ['Kavasutra Kava Bar', '1070 N Wickham Rd, Melbourne, FL 32935, USA'],
    ['Kavasutra Kava Bar', '1105 Palm Bay Rd NE #103C, Melbourne, FL 32905, USA'],
    ['Kava Works', '111 E Pikes Peak Ave, Colorado Springs, CO 80903, USA'],
    ['Kava Works', '6820 N Academy Blvd, Colorado Springs, CO 80918, USA'],
    ['Kratom Kava Bar', '707 18th Ave S Ste 202, Nashville, TN 37203, USA'],
    ['Kratom Kava Bar', '1021 Russell St #102, Nashville, TN 37206, USA'],
    ['Kava Haven Botanical Lounge of the East Side', '1 A St, Rancho Santa Margarita, CA 92688, USA'],
    ['Kava Haven Botanical Lounge of the West Side', '2 B St, Rancho Santa Margarita, CA 92688, USA'],
    ['Kava Haven Botanical Lounge of the North Side', 'Rancho Santa Margarita, CA 92688, USA'],
    ['Zen Clarity Kava lounge.', '2725 N Federal Hwy, Delray Beach, FL 33483, USA'],
    ['Long City Kava', '1 Main St, Village of the Branch Township Heights Estates, FL 33001, USA'],
    ['Kavasutra Kava Bar', '8530 N Wickham Rd Ste 106, Palm Bay, FL 32940, USA'],
    ['Kavasutra Kava Bar', '1070 N Wickham Rd, Palm Bay, FL 32940, USA'],
  ]
  return rows.map(([name, formatted_address], i) => ({
    place_id: `ChIJStress${String(i).padStart(3, '0')}`,
    name,
    formatted_address,
    lat: 27.9 + i / 100,
    lng: -82.4 - i / 100,
    phone: i % 2 ? '(813) 555-0100' : null,
    website: null,
    business_status: 'OPERATIONAL',
    hours_json: i % 3 ? '[{"open":{"day":1,"time":"1700"},"close":{"day":2,"time":"0200"}}]' : null,
    hidden: 0,
  }))
}

test('stress set: long, emoji, quoted and chain names render within the limits with unique indexable titles', () => {
  const places = stressPlaces()
  const input = {
    places,
    scores: places.map((p) => ({
      place_id: p.place_id,
      metro: 'West Palm Beach Metropolitan Area',
      state: 'FL',
      total: 70,
      components_json: '{}',
    })),
    latestPrices: places.map((p) => ({
      place_id: p.place_id,
      category: 'kava_shell',
      item_name: 'Shell',
      price_usd: 5 + (p.lat % 1),
      size_oz: null,
      shell_equiv: null,
    })),
    shellHistory: [],
    events: places.map((p) => ({
      place_id: p.place_id,
      title: 'Trivia',
      day_of_week: 1,
      start_time: '19:00',
      end_time: null,
      is_recurring: 1,
      start_date: null,
      end_date: null,
    })),
  }
  const { bars, skipped } = buildBars(input, new Set(places.map((p) => p.place_id)), {}, cfg, '2026-10-28')
  assert.equal(skipped.length, 0, JSON.stringify(skipped))
  assert.equal(bars.length, places.length)
  const pages = renderAll(bars)
  assert.deepEqual(lintPages(pages), [])
  const titles = new Set()
  for (const p of pages) {
    const { title, description } = headOf(p.html)
    assert.ok(title.length <= MAX_TITLE && description.length <= MAX_META, p.path)
    assert.doesNotMatch(title, lone)
    assert.doesNotMatch(description, lone)
    assert.ok(title.endsWith(' | KavaCrawl'), title)
    assert.ok(!titles.has(title), `duplicate ${title}`)
    titles.add(title)
  }
  // Melbourne: two bars share a street name, so those two get their ZIPs and the third its street; Nashville: streets;
  // Colorado Springs: the street that would leave too little name gives way to the ZIP for that member only;
  // Palm Bay: same street and ZIP, so house number + street.
  const byCity = (n, c) =>
    bars
      .filter((b) => b.name === n && b.city === c)
      .map((b) => b.qualifier)
      .sort()
  assert.deepEqual(byCity('Kavasutra Kava Bar', 'Melbourne'), ['(32935)', '(32940)', '(Palm Bay Rd NE)'])
  assert.deepEqual(byCity('Kratom Kava Bar', 'Nashville'), ['(18th Ave S)', '(Russell St)'])
  assert.deepEqual(byCity('Kava Works', 'Colorado Springs'), ['(80903)', '(N Academy Blvd)'])
  assert.deepEqual(byCity('Kavasutra Kava Bar', 'Palm Bay'), ['(1070 N Wickham Rd)', '(8530 N Wickham Rd)'])
  assert.deepEqual(byCity('Zen Clarity Kava lounge.', 'Delray Beach'), [null])
  assert.doesNotMatch(pages.map((p) => headOf(p.html).title).join('\n'), /#\d/, 'no "#n" counters anywhere')
  // the long city's hub title is cut, within the limit, and its description fits
  const hub = pages.find((p) => p.path === 'bars/fl/village-of-the-branch-township-heights-estates/index.html')
  assert.ok(hub, 'city hub rendered')
  assert.equal(headOf(hub.html).title, 'Kava bars in Village of the Branch Township | KavaCrawl')
  assert.ok(headOf(hub.html).description.length <= MAX_META)
})
