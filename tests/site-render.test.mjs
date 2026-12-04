import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildBars, curatedIds } from '../scripts/lib/site/snapshot.mjs'
import { renderBar, escapeHtml } from '../scripts/lib/site/render.mjs'
import { barJsonLd } from '../scripts/lib/site/jsonld.mjs'
import * as C from '../assets/bar-client.mjs'

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/site/${name}`, import.meta.url), 'utf8'))
const cfg = JSON.parse(readFileSync(new URL('../scripts/site-config.json', import.meta.url), 'utf8'))
const footerFragment = readFileSync(new URL('../assets/footer.fragment.html', import.meta.url), 'utf8')
const { bars } = buildBars(fixture('d1.json'), curatedIds(fixture('venues.json')), {}, cfg, '2026-10-28')
const full = bars.find((b) => b.place_id === 'ChIJAaaaaa111')
const ctx = { siteUrl: cfg.SITE_URL, appStoreUrl: cfg.appStoreUrl, footerFragment, indexable: true }
const render = (bar = full, extra = {}) => renderBar(bar, { ...ctx, ...extra })
const thin = { ...full, hours: null, events: [], menu: null, shell: null, index: null, compare: null, history: [] }
const stripScripts = (html) => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
const withoutFooter = (html) => html.replace(footerFragment, '')
const ldOf = (html) => JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)[1])

test('fixture bar is the full-data bar the render tests expect', () => {
  assert.ok(full.hours && full.events.length && full.menu && full.compare && full.neighbors.length)
  assert.equal(full.tz, 'America/New_York')
})

test('escapeHtml escapes markup, ampersands and quotes, and blanks null', () => {
  assert.equal(escapeHtml(`A&B <b>"x"</b> 'y'`), 'A&amp;B &lt;b&gt;&quot;x&quot;&lt;/b&gt; &#39;y&#39;')
  assert.equal(escapeHtml(null), '')
  assert.equal(escapeHtml(undefined), '')
  assert.equal(escapeHtml(5), '5')
})

test('renderBar output has exactly one h1, a canonical equal to siteUrl+path, and the footer fragment', () => {
  const html = render()
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1)
  const canon = [...html.matchAll(/<link rel="canonical" href="([^"]+)">/g)]
  assert.equal(canon.length, 1)
  assert.equal(canon[0][1], cfg.SITE_URL + full.path)
  assert.ok(html.includes(footerFragment), 'footer fragment included verbatim')
  assert.match(html, /^<!DOCTYPE html>\n<html lang="en">/)
})

test('renderBar is byte-identical across two calls', () => {
  assert.equal(render(), render())
  assert.equal(render(thin), render(thin))
})

test('renderBar prints no date-like strings (YYYY-MM-DD, "verified", "prices seen")', () => {
  for (const html of [render(), render(thin)]) {
    const visible = stripScripts(html)
    assert.doesNotMatch(visible, /\d{4}-\d{2}-\d{2}/)
    assert.doesNotMatch(visible, /verified/i)
    assert.doesNotMatch(visible, /prices seen/i)
    assert.doesNotMatch(visible, /last updated/i)
  }
})

test('section order is hours, events, menu, compare, nearby', () => {
  const html = render()
  const at = ['id="hours"', 'id="events"', 'id="menu"', 'id="compare"', 'id="nearby"', 'class="cta-card"'].map((s) => html.indexOf(s))
  for (const i of at) assert.ok(i > 0)
  assert.deepEqual(
    [...at].sort((a, b) => a - b),
    at,
  )
  assert.ok(html.indexOf('class="bar-head"') < at[0])
  assert.ok(!html.includes('id="known"'), 'no What we know panel on a full bar')
})

test('a bar with no hours/events/menu/compare renders the What we know panel and still renders Call, Directions and nearby', () => {
  const html = render(thin)
  assert.ok(html.includes('id="known"'))
  assert.match(html, /What we know/)
  for (const id of ['hours', 'events', 'menu', 'compare']) assert.ok(!html.includes(`id="${id}"`), id)
  assert.match(html, /href="tel:\+18135550100"[^>]*>[\s\S]*?Call<\/a>/)
  assert.match(html, />Directions<\/a>/)
  assert.ok(html.includes('id="nearby"'))
  assert.match(html, /Hours not listed yet/)
  assert.ok(!html.includes('id="open-now"'))
})

test('Call button is tel:+18135550100 and Directions is a plain https maps url', () => {
  const html = render()
  const call = /<a class="btn" href="([^"]+)"[^>]*>[\s\S]*?Call<\/a>/.exec(html)
  assert.equal(call[1], 'tel:+18135550100')
  const dir = /<a class="btn ghost" href="([^"]+)"[^>]*>[\s\S]*?Directions<\/a>/.exec(html)
  const url = new URL(dir[1].replaceAll('&amp;', '&'))
  assert.equal(url.protocol, 'https:')
  assert.equal(url.host, 'www.google.com')
  assert.equal(url.searchParams.get('query_place_id'), 'ChIJAaaaaa111')
  assert.match(html, /href="https:\/\/kavahaven\.example"[^>]*>[\s\S]*?Website<\/a>/)
})

test('name "A&B <b>{{x}}</b>" is escaped in html and json-ld', () => {
  const name = 'A&B <b>{{x}}</b>'
  const bar = { ...full, name, street: '1 "Q" <St>' }
  const html = render(bar)
  assert.ok(!html.includes('<b>{{x}}'), 'raw markup never appears')
  assert.ok(html.includes('A&amp;B &lt;b&gt;{{x}}&lt;/b&gt;'))
  assert.ok(html.includes('1 &quot;Q&quot; &lt;St&gt;'))
  const ldText = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)[1]
  assert.ok(!ldText.includes('<'), 'json-ld has no raw <')
  assert.ok(ldText.includes('\\u003cb>'))
  const ld = JSON.parse(ldText)
  assert.equal(ld['@graph'][0].name, name)
  // the data blob never carries free text
  const blob = /<script type="application\/json" id="bar-data">([\s\S]*?)<\/script>/.exec(html)[1]
  assert.ok(!blob.includes('<'))
})

test('indexable false adds noindex; true has no robots meta', () => {
  assert.ok(!/name="robots"/.test(render()))
  const off = render(full, { indexable: false })
  assert.equal((off.match(/<meta name="robots" content="noindex">/g) ?? []).length, 1)
})

test('the page has no "Correct this page" text and no mailto: link', () => {
  for (const html of [render(), render(thin)]) {
    assert.doesNotMatch(html, /correct this page/i)
    assert.doesNotMatch(html, /something wrong/i)
    // The shared footer fragment (included verbatim, owned by the SEO repo) carries the site-wide
    // "Email us" link; nothing the bar page itself adds may contain mailto:.
    assert.doesNotMatch(withoutFooter(html), /mailto:/i)
  }
})

test('barJsonLd parses as JSON, has telephone and BreadcrumbList, and no Event for a one-off without start_date', () => {
  const ld = JSON.parse(barJsonLd(full, cfg.SITE_URL))
  assert.equal(ld['@context'], 'https://schema.org')
  const graph = ld['@graph']
  const bar = graph.find((n) => n['@type'] === 'BarOrPub')
  assert.equal(bar.telephone, '+18135550100')
  assert.equal(bar.url, cfg.SITE_URL + full.path)
  assert.equal(bar.address['@type'], 'PostalAddress')
  assert.equal(bar.address.addressRegion, 'FL')
  assert.deepEqual(bar.geo, { '@type': 'GeoCoordinates', latitude: full.lat, longitude: full.lng })
  assert.ok(Array.isArray(bar.openingHoursSpecification) && bar.openingHoursSpecification.length)
  assert.deepEqual(bar.openingHoursSpecification[0], {
    '@type': 'OpeningHoursSpecification',
    dayOfWeek: ['Monday'],
    opens: '17:00',
    closes: '02:00',
  })
  assert.equal(bar.hasMenu['@type'], 'Menu')
  const item = bar.hasMenu.hasMenuItem[0]
  assert.equal(item['@type'], 'MenuItem')
  assert.equal(item.offers['@type'], 'Offer')
  assert.equal(item.offers.priceCurrency, 'USD')

  const crumbs = graph.find((n) => n['@type'] === 'BreadcrumbList')
  assert.deepEqual(
    crumbs.itemListElement.map((i) => [i.position, i.name, i.item]),
    [
      [1, 'Florida', `${cfg.SITE_URL}/bars/fl/`],
      [2, 'Tampa', `${cfg.SITE_URL}/bars/fl/tampa/`],
      [3, 'Kava Haven', cfg.SITE_URL + full.path],
    ],
  )

  const events = graph
    .filter((n) => n['@type'] === 'Event')
    .map((e) => e.name)
    .sort()
  assert.deepEqual(events, ['Edge One-off', 'Recent One-off'])
  const recent = graph.find((n) => n.name === 'Recent One-off')
  assert.equal(recent.startDate, '2026-10-24T20:00')
  assert.equal(recent.endDate, '2026-10-24T23:00')

  // only fields present
  const bare = JSON.parse(barJsonLd(thin, cfg.SITE_URL))['@graph'][0]
  assert.ok(!('openingHoursSpecification' in bare) && !('hasMenu' in bare))
  assert.equal(JSON.parse(barJsonLd(thin, cfg.SITE_URL))['@graph'].filter((n) => n['@type'] === 'Event').length, 0)
})

test('open-now pill is omitted when tz is null', () => {
  assert.ok(render().includes('id="open-now"'))
  const html = render({ ...full, tz: null })
  assert.ok(!html.includes('id="open-now"'))
  assert.equal(C.openState(full.hours, null, new Date('2026-10-27T02:00:00Z')), null)
})

test('the page has no external script src and no tracking markers', () => {
  for (const html of [render(), render(thin, { indexable: false })]) {
    assert.doesNotMatch(html, /<script[^>]*\ssrc=/i)
    for (const bad of [
      /cloudflareinsights/i,
      /gtag|googletagmanager|google-analytics/i,
      /document\.cookie/,
      /localStorage|sessionStorage|indexedDB/,
      /\bfetch\(/,
      /XMLHttpRequest/,
      /sendBeacon/,
      /WebSocket/,
    ])
      assert.doesNotMatch(html, bad)
    const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1].trim())
    assert.deepEqual(scripts, ['type="application/ld+json"', 'type="application/json" id="bar-data"', 'type="module"'])
  }
})

test('the inline client module is the shipped bar-client.mjs with exports stripped', () => {
  const html = render()
  const mod = /<script type="module">([\s\S]*?)<\/script>/.exec(html)[1]
  assert.doesNotMatch(mod, /^export /m)
  assert.match(mod, /function openState\(/)
  const css = readFileSync(new URL('../assets/bar.css', import.meta.url), 'utf8')
  assert.ok(html.includes(css.trim()), 'bar.css inlined')
  assert.match(css, /prefers-reduced-motion/)
  assert.match(css, /color-scheme:dark/)
})

// ---------- client logic (pure, `now` passed in) ----------

const NY = 'America/New_York'
// 2026-10-26 is a Monday; New York is UTC-4 (EDT) until 2026-11-01.
const ny = (local) => new Date(`${local}-04:00`)

test('fmtTime formats HH:MM as 12-hour, long and short', () => {
  assert.equal(C.fmtTime('17:00'), '5:00 PM')
  assert.equal(C.fmtTime('00:00'), '12:00 AM')
  assert.equal(C.fmtTime('24:00'), '12:00 AM')
  assert.equal(C.fmtTime('12:30'), '12:30 PM')
  assert.equal(C.fmtTime('23:00', true), '11 PM')
  assert.equal(C.fmtTime('19:30', true), '7:30 PM')
  assert.equal(C.fmtTime('bad'), '')
})

test('localParts reads weekday, minutes and date in the bar time zone', () => {
  assert.deepEqual(C.localParts(new Date('2026-10-27T02:00:00Z'), NY), { day: 1, minutes: 22 * 60, date: '2026-10-26' })
})

test('openState handles overnight, week wrap, closed-today and 24 hours', () => {
  const mon = [{ day: 1, open: '17:00', close: '02:00' }]
  assert.deepEqual(C.openState(mon, NY, ny('2026-10-26T22:00')), { open: true, closes: '02:00' })
  assert.deepEqual(C.openState(mon, NY, ny('2026-10-27T01:30')), { open: true, closes: '02:00' })
  assert.deepEqual(C.openState(mon, NY, ny('2026-10-27T03:00')), { open: false, opens: '17:00', opensDay: 1, today: 2 })
  assert.deepEqual(C.openState(mon, NY, ny('2026-10-26T16:00')), { open: false, opens: '17:00', opensDay: 1, today: 1 })
  const sat = [{ day: 6, open: '20:00', close: '02:00' }]
  assert.deepEqual(C.openState(sat, NY, ny('2026-11-01T01:00')), { open: true, closes: '02:00' })
  const always = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '00:00', close: '24:00' }))
  assert.deepEqual(C.openState(always, NY, ny('2026-10-28T03:00')), { open: true, allDay: true })
  // back-to-back periods chain: Mon 16-24 then Tue 00-02 closes at 2
  const chained = [
    { day: 1, open: '16:00', close: '24:00' },
    { day: 2, open: '00:00', close: '02:00' },
  ]
  assert.deepEqual(C.openState(chained, NY, ny('2026-10-26T23:00')), { open: true, closes: '02:00' })
  assert.equal(C.openState(null, NY, ny('2026-10-26T22:00')), null)
  assert.equal(C.openState([], NY, ny('2026-10-26T22:00')), null)
})

test('pillText words the open and closed states', () => {
  assert.deepEqual(C.pillText({ open: true, closes: '23:00' }), { open: true, text: 'Open now', sep: 'closes 11 PM' })
  assert.deepEqual(C.pillText({ open: true, allDay: true }), { open: true, text: 'Open now', sep: 'open 24 hours' })
  assert.deepEqual(C.pillText({ open: false, opens: '17:00', opensDay: 1, today: 1 }), { open: false, text: 'Closed', sep: 'opens 5 PM' })
  assert.deepEqual(C.pillText({ open: false, opens: '17:00', opensDay: 1, today: 2 }), {
    open: false,
    text: 'Closed',
    sep: 'opens Mon 5 PM',
  })
})

test('isPastOneOff hides one-offs after their end date only', () => {
  const recent = { is_recurring: false, start_date: '2026-10-24', end_date: '2026-10-24' }
  assert.equal(C.isPastOneOff(recent, NY, ny('2026-10-28T12:00')), true)
  assert.equal(C.isPastOneOff(recent, NY, ny('2026-10-24T22:00')), false)
  assert.equal(C.isPastOneOff({ is_recurring: false, start_date: '2026-10-24', end_date: null }, NY, ny('2026-10-25T12:00')), true)
  assert.equal(C.isPastOneOff({ is_recurring: false, start_date: null, end_date: null }, NY, ny('2026-10-28T12:00')), false)
  assert.equal(C.isPastOneOff({ is_recurring: true, start_date: '2025-01-01', end_date: '2025-02-01' }, NY, ny('2026-10-28T12:00')), false)
})

test("tonightEvents picks today's recurring events and dated one-offs for today", () => {
  const events = [
    { day: 1, start: '19:00', end: '21:00', is_recurring: true, start_date: null, end_date: null },
    { day: 1, start: '20:00', end: null, is_recurring: false, start_date: null, end_date: null },
    { day: 1, start: '20:00', end: null, is_recurring: false, start_date: '2026-10-26', end_date: '2026-10-26' },
    { day: 1, start: '20:00', end: null, is_recurring: false, start_date: '2026-10-19', end_date: '2026-10-19' },
    { day: 2, start: '19:00', end: null, is_recurring: true, start_date: null, end_date: null },
  ]
  assert.deepEqual(C.tonightEvents(events, NY, ny('2026-10-26T12:00')), [0, 2])
  assert.deepEqual(C.tonightEvents(events, null, ny('2026-10-26T12:00')), [])
})

// Minimal DOM double: enough of the API init() uses.
function fakeDom(html) {
  const make = (tag, attrs = {}) => {
    const el = {
      tagName: tag,
      attrs: { ...attrs },
      children: [],
      textContent: '',
      hidden: 'hidden' in attrs,
      classList: {
        set: new Set((attrs.class ?? '').split(' ').filter(Boolean)),
        add(c) {
          this.set.add(c)
        },
        contains(c) {
          return this.set.has(c)
        },
      },
      get className() {
        return [...this.classList.set].join(' ')
      },
      set className(v) {
        this.classList.set = new Set(v.split(' ').filter(Boolean))
      },
      getAttribute(k) {
        return this.attrs[k] ?? null
      },
      append(...kids) {
        for (const k of kids) this.children.push(typeof k === 'string' ? { text: k } : k)
      },
      replaceChildren(...kids) {
        this.children = []
        this.append(...kids)
      },
      querySelector(sel) {
        return this._q(sel)[0] ?? null
      },
      querySelectorAll(sel) {
        return this._q(sel)
      },
      _q(sel) {
        return all.filter((e) => e !== this && e._match(sel) && e._in(this))
      },
      _match(sel) {
        const m = /^(\w+)?(?:\.([\w-]+))?(?:\[([\w-]+)\])?$/.exec(sel)
        return (!m[1] || m[1] === this.tagName) && (!m[2] || this.classList.contains(m[2])) && (!m[3] || m[3] in this.attrs)
      },
      _in(root) {
        for (let p = this.parent; p; p = p.parent) if (p === root) return true
        return root === doc
      },
    }
    return el
  }
  const all = []
  const doc = make('#doc')
  const stack = [doc]
  for (const m of html.matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
    if (m[4] != null) {
      stack.at(-1).textContent += m[4]
      continue
    }
    if (m[1]) {
      stack.pop()
      continue
    }
    const attrs = Object.fromEntries([...m[3].matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map((a) => [a[1], a[2] ?? '']))
    const el = make(m[2], attrs)
    el.parent = stack.at(-1)
    stack.at(-1).children.push(el)
    all.push(el)
    if (!/^(br|img|meta|link)$/.test(m[2]) && !m[3].endsWith('/')) stack.push(el)
  }
  doc.getElementById = (id) => all.find((e) => e.attrs.id === id) ?? null
  doc.createElement = (tag) => {
    const e = make(tag)
    return e
  }
  return doc
}

test('init sets the pill, marks today and the tonight chips, and hides past one-offs', () => {
  const html = render()
  const body = /<header class="bar-head">[\s\S]*?<section class="panel" id="menu"/.exec(html)[0]
  const blob = /<script type="application\/json" id="bar-data">[\s\S]*?<\/script>/.exec(html)[0]
  const doc = fakeDom(body + blob)
  C.init(doc, ny('2026-10-26T22:00')) // Monday 10 PM in Tampa
  const pill = doc.getElementById('open-now')
  assert.equal(pill.hidden, false)
  assert.ok(pill.classList.contains('pill'))
  const texts = pill.children.map((c) => c.text ?? c.textContent)
  assert.ok(texts.includes('Open now') && texts.includes('closes 2 AM'), texts.join('|'))
  const rows = doc.getElementById('hours').querySelectorAll('li')
  assert.deepEqual(
    rows.filter((r) => r.classList.contains('today')).map((r) => r.attrs['data-day']),
    ['1'],
  )
  const tonight = doc.getElementById('tonight')
  assert.equal(tonight.hidden, false)
  assert.equal(tonight.children.length, 1) // Trivia Night (recurring Monday)
  const evRows = doc
    .getElementById('events')
    .querySelectorAll('li')
    .filter((li) => 'data-i' in li.attrs)
  const hidden = evRows.filter((li) => li.hidden).map((li) => li.querySelector('span.nm').textContent)
  assert.deepEqual(hidden.sort(), ['Edge One-off', 'Recent One-off'])
})

test('init leaves the closed pill in the dashed box style', () => {
  const html = render()
  const body = /<header class="bar-head">[\s\S]*?<\/header>/.exec(html)[0]
  const blob = /<script type="application\/json" id="bar-data">[\s\S]*?<\/script>/.exec(html)[0]
  const doc = fakeDom(body + blob)
  C.init(doc, ny('2026-10-28T12:00')) // Wednesday noon
  const pill = doc.getElementById('open-now')
  assert.equal(pill.hidden, false)
  assert.equal(pill.className, 'rbox na')
  assert.ok(pill.children.some((c) => (c.text ?? c.textContent) === 'opens Mon 5 PM'))
})

// ---------- phone optional (owner decision 2026-10-29) ----------

const clearwater = bars.find((b) => b.place_id === 'ChIJEeeeee555')
const phoneless = { ...full, phone: null }
const thinPhoneless = { ...thin, phone: null }
const descOf = (html) => /<meta name="description" content="([^"]*)">/.exec(html)[1]

test('the phoneless fixture bar (Clearwater) is eligible with phone null', () => {
  assert.ok(clearwater, 'Clearwater bar built')
  assert.equal(clearwater.phone, null)
  assert.ok(render(clearwater).includes('No Phone Kava'))
})

test('phoneless bar renders no tel: link, no Call button and no phone text', () => {
  for (const bar of [phoneless, thinPhoneless, clearwater]) {
    const html = withoutFooter(render(bar))
    assert.doesNotMatch(html, /tel:/)
    assert.doesNotMatch(html, />Call<\/a>/)
    assert.doesNotMatch(html, /\(813\) 555-0100/)
  }
})

test('phoneless bar still renders Directions, hours/events/menu sections that have data, and the nearby bars', () => {
  const html = render(phoneless)
  assert.match(html, /<a class="btn" href="https:\/\/www\.google\.com\/maps\/search\/[^"]*"[^>]*>[\s\S]*?Directions<\/a>/)
  assert.match(html, /href="https:\/\/kavahaven\.example"[^>]*>[\s\S]*?Website<\/a>/)
  for (const id of ['hours', 'events', 'menu', 'compare', 'nearby']) assert.ok(html.includes(`id="${id}"`), id)
  assert.ok(!html.includes('id="known"'))
})

test('thin phoneless bar renders the What we know panel without "Call ahead"', () => {
  const html = render(thinPhoneless)
  assert.ok(html.includes('id="known"'))
  assert.doesNotMatch(html, /call ahead/i)
  assert.match(render(thin), /Call ahead/, 'wording kept when a phone exists')
})

test('phoneless fallback description does not say Call', () => {
  assert.doesNotMatch(descOf(render(thinPhoneless)), /call/i)
  assert.match(descOf(render(thin)), /^.*Call, get directions/)
})

test('barJsonLd omits telephone when phone is null', () => {
  const node = JSON.parse(barJsonLd(phoneless, cfg.SITE_URL))['@graph'][0]
  assert.ok(!('telephone' in node))
  assert.equal(node.name, 'Kava Haven')
})

// ---------- title and meta description rules (title.mjs; limits in lint.mjs) ----------

const titleOf = (html) => /<title>([^<]*)<\/title>/.exec(html)[1]
const unesc = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
const h1Of = (html) => unesc(/<h1>([^<]*)<\/h1>/.exec(html)[1])
const kavaHavens = bars.filter((b) => b.name === 'Kava Haven')
const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

test('every fixture bar renders a title of at most 60 and a description of at most 155 UTF-16 units', () => {
  for (const b of bars) {
    const html = render(b)
    assert.ok(unesc(titleOf(html)).length <= 60, titleOf(html))
    assert.ok(unesc(descOf(html)).length <= 155, descOf(html))
  }
})

test('og:title and twitter:title follow the title; the JSON-LD name, breadcrumb and h1 keep the plain bar name', () => {
  for (const b of bars) {
    const html = render(b)
    const t = titleOf(html)
    assert.ok(html.includes(`<meta property="og:title" content="${t}">`))
    assert.ok(html.includes(`<meta name="twitter:title" content="${t}">`))
    assert.equal(ldOf(html)['@graph'][0].name, b.name)
    assert.equal(ldOf(html)['@graph'][1].itemListElement[2].name, b.name)
    assert.equal(h1Of(html), b.name)
  }
})

test('the two Kava Havens in Tampa get distinct titles qualified by street; JSON-LD and h1 are unqualified', () => {
  assert.equal(kavaHavens.length, 2)
  const titles = kavaHavens.map((b) => titleOf(render(b))).sort()
  assert.deepEqual(titles, ['Kava Haven (E 7th Ave) in Tampa, FL | KavaCrawl', 'Kava Haven (Franklin St) in Tampa, FL | KavaCrawl'])
  assert.deepEqual(kavaHavens.map((b) => b.qualifier).sort(), ['(E 7th Ave)', '(Franklin St)'])
  for (const b of kavaHavens) assert.equal(h1Of(render(b)), 'Kava Haven')
  assert.equal(clearwater.qualifier, null)
  assert.equal(titleOf(render(clearwater)), 'No Phone Kava in Clearwater, FL | KavaCrawl')
})

test('a long name is shortened in the title but not in the h1 or JSON-LD, and the description stays within 155', () => {
  const name = 'Beach Side Vapors (THC, VAPE, SMOKE, KRATOM, MUSHROOMS, ADULT 21+)'
  const html = render({ ...full, name, qualifier: null })
  assert.equal(titleOf(html), 'Beach Side Vapors in Tampa, FL | KavaCrawl')
  assert.equal(h1Of(html), name)
  assert.equal(ldOf(html)['@graph'][0].name, name)
  assert.ok(unesc(descOf(html)).length <= 155)
  // too long with the street and the compare clause: both go, the list of what the page has stays whole
  assert.equal(unesc(descOf(html)), `${name} is a kava bar in Tampa, FL. See hours, events and menu prices, plus nearby kava bars.`)
})

test('a title of exactly 60 units is kept whole and 61 is shortened, measured on the rendered page', () => {
  const fixed = ' in Tampa, FL | KavaCrawl'.length
  const at60 = `Kava ${'K'.repeat(60 - fixed - 5)}`
  assert.equal(unesc(titleOf(render({ ...full, name: at60, qualifier: null }))), `${at60} in Tampa, FL | KavaCrawl`)
  const at61 = `Kava Haven Botanical Lounge ${'K'.repeat(61 - fixed - 28)}`
  assert.equal(`${at61} in Tampa, FL | KavaCrawl`.length, 61)
  assert.equal(unesc(titleOf(render({ ...full, name: at61, qualifier: null }))), 'Kava Haven Botanical Lounge in Tampa, FL | KavaCrawl')
})

test('a description of exactly 155 is kept and 156 loses the compare clause first, on the rendered page', () => {
  const tail =
    ' is a kava bar at 100 Franklin St, Tampa, FL. See hours, events, menu prices and how its shell price compares in Tampa, plus nearby kava bars.'
  const n155 = 'K'.repeat(155 - tail.length)
  assert.equal(unesc(descOf(render({ ...full, name: n155, qualifier: null }))), n155 + tail)
  const n156 = 'K'.repeat(156 - tail.length)
  assert.equal(
    unesc(descOf(render({ ...full, name: n156, qualifier: null }))),
    `${n156} is a kava bar at 100 Franklin St, Tampa, FL. See hours, events and menu prices, plus nearby kava bars.`,
  )
})

test('names with emoji, ampersands and quotes are entity-safe in the title and never cut inside a surrogate pair', () => {
  const name = 'Joe\'s "Kava" & Tea <Lounge> 🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴 of the Greater Tampa Bay Area'
  const html = render({ ...full, name, qualifier: null })
  const raw = titleOf(html)
  assert.ok(!raw.includes('<') && !raw.includes('"') && raw.includes('&#39;') && raw.includes('&quot;'), raw)
  assert.ok(descOf(html).includes('&amp; Tea &lt;Lounge&gt;'), 'the description keeps the full name, escaped')
  const t = unesc(raw)
  assert.ok(t.length <= 60, t)
  assert.doesNotMatch(t, loneSurrogate)
  // the 26-unit run of palms cannot fit, so the name is cut at its first " & " that leaves enough, state kept
  assert.equal(t, 'Joe\'s "Kava" in Tampa, FL | KavaCrawl')
  assert.ok(html.includes(`<meta property="og:title" content="${raw}">`))
  const palms = render({ ...full, name: '🌴'.repeat(40), qualifier: null })
  assert.doesNotMatch(unesc(titleOf(palms)), loneSurrogate)
  assert.doesNotMatch(unesc(descOf(palms)), loneSurrogate)
  assert.ok(unesc(titleOf(palms)).length <= 60 && unesc(descOf(palms)).length <= 155)
})

test('a counter qualifier renders as "location n" after the name in the title only; titleName replaces the title name only', () => {
  const html = render({ ...full, qualifier: 'location 2' })
  assert.equal(titleOf(html), 'Kava Haven location 2 in Tampa, FL | KavaCrawl')
  assert.equal(h1Of(html), 'Kava Haven')
  assert.ok(!descOf(html).includes('location 2'))
  const shared = render({ ...full, name: 'Kava Haven Botanical Lounge', titleName: 'Kava Haven', qualifier: '(Franklin St)' })
  assert.equal(titleOf(shared), 'Kava Haven (Franklin St) in Tampa, FL | KavaCrawl')
  assert.equal(h1Of(shared), 'Kava Haven Botanical Lounge')
  assert.equal(ldOf(shared)['@graph'][0].name, 'Kava Haven Botanical Lounge')
  assert.match(unesc(descOf(shared)), /^Kava Haven Botanical Lounge is a kava bar/)
})

const primaries = (html) =>
  [...withoutFooter(html).matchAll(/<a class="btn" href="([^"]+)"[^>]*>[\s\S]*?(\w+)<\/a>/g)].map((m) => [m[2], m[1]])

test('phoneless bar renders Directions as the primary button', () => {
  for (const bar of [phoneless, thinPhoneless, clearwater]) {
    const p = primaries(render(bar))
    assert.equal(p.length, 1)
    assert.equal(p[0][0], 'Directions')
    assert.match(p[0][1], /^https:\/\/www\.google\.com\/maps\/search\//)
    assert.doesNotMatch(render(bar), /class="btn ghost"[^>]*>[\s\S]{0,400}?Directions<\/a>/)
  }
})

test('bar with phone still renders Call as the only primary button', () => {
  for (const bar of [full, thin]) {
    assert.deepEqual(primaries(render(bar)), [['Call', 'tel:+18135550100']])
    assert.match(render(bar), /<a class="btn ghost" href="https:\/\/www\.google\.com\/maps\/search\/[^"]*"[^>]*>[\s\S]*?Directions<\/a>/)
  }
})

test('main column and side column wrappers keep the single-column DOM order', () => {
  for (const html of [render(), render(thin)]) {
    const at = ['class="bar-head"', 'class="bar-main"', 'class="stack"', 'class="bar-side"', 'id="nearby"', 'class="cta-card'].map((s) =>
      html.indexOf(s),
    )
    for (const i of at) assert.ok(i > 0)
    assert.deepEqual(
      [...at].sort((a, b) => a - b),
      at,
    )
    assert.equal(html.split('<aside class="bar-side"').length, 2)
    assert.equal((html.match(/<aside\b/g) ?? []).length, (html.match(/<\/aside>/g) ?? []).length)
  }
  const full = render()
  for (const id of ['hours', 'events', 'menu']) assert.ok(full.indexOf(`id="${id}"`) < full.indexOf('class="bar-side"'), id)
  assert.ok(full.indexOf('id="compare"') > full.indexOf('class="bar-side"'))
})

test('bar-main is still emitted when only compare data exists (no hours, events or menu)', () => {
  const html = render({ ...full, hours: null, events: [], menu: null })
  assert.ok(!html.includes('id="known"'))
  assert.ok(html.includes('class="bar-main"'))
  assert.ok(html.indexOf('class="bar-main"') < html.indexOf('class="bar-side"'))
})

// ---------- event nights (weekly events here and at nearby bars) ----------

import { MIN_EVENT_NIGHTS, GUIDES } from '../scripts/lib/site/render.mjs'

const nightsOf = (html) => /<section class="panel" id="event-days"[\s\S]*?<\/section>/.exec(html)?.[0] ?? ''
// Each day column reads "Thu 2 events" as text (a literal space after the day).
const dayCounts = (html) =>
  [...nightsOf(html).matchAll(/<li( class="(top|none)")?><b>(\w+)<\/b> <span class="n">(\d+)<small> (events?)<\/small><\/span>/g)].map(
    (m) => [m[3], Number(m[4]), m[2] ?? '', m[5]],
  )
const weekly = (title, day, start = '19:00') => ({
  title,
  day_of_week: day,
  start_time: start,
  end_time: null,
  is_recurring: true,
  start_date: null,
  end_date: null,
})

test('event nights panel tallies weekly events per weekday across this bar and its nearby bars', () => {
  const html = render()
  const panel = nightsOf(html)
  assert.ok(panel, 'panel rendered on the full fixture')
  assert.equal(MIN_EVENT_NIGHTS, 3)
  // Mon first. Own recurring: Trivia (Mon); "Old Recurring" ended and is not in the snapshot. Nearby: Open Mic (Thu),
  // Karaoke (Fri), Trivia (Thu), Live Music (Sat); No Phone Kava's "Ended Series" (Tue) ended and is not there either.
  assert.deepEqual(dayCounts(html), [
    ['Mon', 1, '', 'event'],
    ['Tue', 0, 'none', 'events'],
    ['Wed', 0, 'none', 'events'],
    ['Thu', 2, 'top', 'events'],
    ['Fri', 1, '', 'event'],
    ['Sat', 1, '', 'event'],
    ['Sun', 0, 'none', 'events'],
  ])
  assert.match(panel, /5 weekly events at this bar and 2 nearby bars/)
  assert.match(panel, /Thursday is the busiest night, with 2 weekly events\./)
  assert.match(
    panel,
    /Counting 1 weekly event here and the ones at <a href="\/bars\/fl\/st-petersburg\/root-down-kava\/">Root Down Kava<\/a> and <a href="\/bars\/fl\/clearwater\/no-phone-kava\/">No Phone Kava<\/a>\./,
  )
  // Bars are scaled to the busiest night and hidden from assistive tech; the count text carries the data.
  assert.match(panel, /class="top"><b>Thu<\/b> [\s\S]*?<span class="track" aria-hidden="true"><span class="fill" style="height:100%">/)
  assert.match(panel, /<b>Mon<\/b> [\s\S]*?style="height:50%"/)
  assert.match(panel, /<ol class="days" aria-label="[^"]+">/)
  assert.doesNotMatch(panel, /One-off|Undated|Expired/, 'one-offs never count')
  assert.ok(!html.includes('Old Recurring') && !html.includes('Ended Series'), 'ended series are neither counted nor listed anywhere')
  assert.ok(!render(clearwater).includes('Ended Series'), "nor on the bar's own page")
  // The panel sits in the main column after the menu on a full page.
  assert.ok(
    html.indexOf('id="menu"') < html.indexOf('id="event-days"') && html.indexOf('id="event-days"') < html.indexOf('class="bar-side"'),
  )
})

test('nearby bars list their weekly events (weekday, title, start) with at most two per bar', () => {
  const html = render()
  const near = /<section class="panel near-panel" id="nearby"[\s\S]*?<\/section>/.exec(html)[0]
  // The list follows the link inside the same li, so the link's accessible name is just the bar name.
  assert.match(
    near,
    /Root Down Kava<\/span>[\s\S]*?<\/a><ul class="near-ev" aria-label="Weekly events at Root Down Kava"><li><b>Thu<\/b> Open Mic<small> 8 PM<\/small><\/li><li><b>Fri<\/b> Karaoke Night<small> 9 PM<\/small><\/li><\/ul><\/li>/,
  )
  assert.doesNotMatch(near, /<a [^>]*>[^<]*(<(?!\/a>)[^>]*>[^<]*)*<ul/, 'no list inside a link')
  assert.doesNotMatch(near, /Expired Pop-up|Ended Series/)
  assert.equal((near.match(/class="near-ev"/g) ?? []).length, 2, 'the Kava Haven neighbour has no events, so no list')
  const busy = {
    ...full,
    neighbors: [
      {
        ...full.neighbors[1],
        events: [1, 2, 3, 4].map((i) => ({
          title: `Night ${i}`,
          day_of_week: i,
          start_time: '19:00',
          end_time: null,
          is_recurring: true,
          start_date: null,
          end_date: null,
        })),
      },
    ],
  }
  const more = /<ul class="near-ev"[\s\S]*?<\/ul>/.exec(render(busy))[0]
  assert.equal((more.match(/<li><b>/g) ?? []).length, 2)
  assert.match(more, /<li class="more-ev">and 2 more weekly events<\/li>/)
})

test('event nights panel is omitted with too little data (no neighbours, fewer than 3 weekly events, or none nearby)', () => {
  const noNeighbors = render({ ...full, neighbors: [] })
  assert.ok(!noNeighbors.includes('id="event-days"'))
  assert.ok(!noNeighbors.replace(/<style>[\s\S]*?<\/style>/, '').includes('Event nights'))
  const quietNeighbors = render({ ...full, neighbors: full.neighbors.map((n) => ({ ...n, events: [] })) })
  assert.ok(!quietNeighbors.includes('id="event-days"'), 'own events only never make a panel')
  const twoTotal = render({ ...full, events: [], neighbors: [{ ...full.neighbors[1] }, { ...full.neighbors[2], events: [] }] })
  assert.ok(!twoTotal.includes('id="event-days"'), '2 weekly events in total is below the minimum')
  const threeTotal = render({
    ...full,
    events: [full.events.find((ev) => ev.title === 'Trivia Night')],
    neighbors: [{ ...full.neighbors[1] }, { ...full.neighbors[2], events: [] }],
  })
  assert.ok(threeTotal.includes('id="event-days"'), '3 weekly events with at least one nearby renders')
  const oneOffsOnly = render({
    ...full,
    events: [],
    neighbors: full.neighbors.map((n) => ({ ...n, events: n.events.map((ev) => ({ ...ev, is_recurring: false })) })),
  })
  assert.ok(!oneOffsOnly.includes('id="event-days"'), 'one-offs do not count')
  // Thin page without nearby event data: no panel, the Read more panel takes its place in the main column.
  const thinQuiet = render({ ...thin, neighbors: thin.neighbors.map((n) => ({ ...n, events: [] })) })
  assert.ok(!thinQuiet.includes('id="event-days"'))
  assert.ok(thinQuiet.indexOf('id="read-more"') < thinQuiet.indexOf('class="bar-side"'))
})

test('event nights ties and a thin page with nearby events only are worded correctly', () => {
  const tied = render({ ...full, events: [] })
  assert.match(nightsOf(tied), /4 weekly events at 2 nearby bars/)
  assert.match(nightsOf(tied), /Counting the weekly events at <a/)
  const t = render({
    ...full,
    events: [],
    neighbors: [{ ...full.neighbors[1], events: full.neighbors[1].events.filter((ev) => ev.title === 'Open Mic') }, full.neighbors[2]],
  })
  assert.match(nightsOf(t), /Thursday is the busiest night, with 2 weekly events\./)
  // One event on each of three nights is not a "busiest night": a plain line, those three still highlighted.
  const t2 = render({
    ...full,
    events: [],
    neighbors: [full.neighbors[1], { ...full.neighbors[2], events: full.neighbors[2].events.filter((ev) => ev.title === 'Live Music') }],
  })
  assert.match(nightsOf(t2), /<p class="lead">Weekly events fall on Thursday, Friday and Saturday\.<\/p>/)
  assert.doesNotMatch(nightsOf(t2), /busiest|tie/)
  assert.deepEqual(
    dayCounts(t2)
      .filter((d) => d[2] === 'top')
      .map((d) => d[0]),
    ['Thu', 'Fri', 'Sat'],
  )
  // A real tie between two nights with two events each keeps the tie wording.
  const t3 = render({
    ...full,
    events: [weekly('Trivia Night', 1), weekly('Open Mic', 1, '21:00')],
    neighbors: [{ ...full.neighbors[1], events: [weekly('Karaoke', 5), weekly('Bingo', 5, '21:00')] }],
  })
  assert.match(nightsOf(t3), /Monday and Friday tie for the busiest night, with 2 weekly events each\./)
})

test('event nights with four or more top nights, or events every night, use a plain line and no highlight', () => {
  // Max 1, five nights: no "busiest", no top class.
  const five = render({
    ...full,
    events: [weekly('Trivia Night', 1)],
    neighbors: [{ ...full.neighbors[1], events: [2, 3, 4, 5].map((d) => weekly(`Night ${d}`, d)) }],
  })
  assert.match(nightsOf(five), /<p class="lead">Weekly events fall on Monday, Tuesday, Wednesday, Thursday and Friday\.<\/p>/)
  assert.ok(!nightsOf(five).includes('class="top"'))
  // Every night of the week, one each.
  const seven = render({
    ...full,
    events: [weekly('Trivia Night', 1)],
    neighbors: [{ ...full.neighbors[1], events: [0, 2, 3, 4, 5, 6].map((d) => weekly(`Night ${d}`, d)) }],
  })
  assert.match(nightsOf(seven), /<p class="lead">Weekly events fall on every night of the week\.<\/p>/)
  assert.ok(!nightsOf(seven).includes('class="top"'))
  assert.deepEqual(
    dayCounts(seven).map((d) => [d[1], d[2]]),
    Array(7).fill([1, '']),
  )
  // Every night with two each: still plain, and nothing highlighted since all seven share the top.
  const sevenTwice = render({
    ...full,
    events: [weekly('Trivia Night', 1), weekly('Open Mic', 1, '21:00')],
    neighbors: [
      { ...full.neighbors[1], events: [0, 2, 3, 4, 5, 6].flatMap((d) => [weekly(`Night ${d}`, d), weekly(`Late ${d}`, d, '22:00')]) },
    ],
  })
  assert.match(nightsOf(sevenTwice), /every night of the week\./)
  assert.ok(!nightsOf(sevenTwice).includes('class="top"'))
  // Four nights with two each (and one with one): plain line naming the four, which are highlighted.
  const fourTwice = render({
    ...full,
    events: [weekly('Trivia Night', 1), weekly('Open Mic', 1, '21:00')],
    neighbors: [
      {
        ...full.neighbors[1],
        events: [...[2, 3, 4].flatMap((d) => [weekly(`Night ${d}`, d), weekly(`Late ${d}`, d, '22:00')]), weekly('Solo', 6)],
      },
    ],
  })
  assert.match(nightsOf(fourTwice), /<p class="lead">Weekly events fall on Monday, Tuesday, Wednesday and Thursday\.<\/p>/)
  assert.deepEqual(
    dayCounts(fourTwice)
      .filter((d) => d[2] === 'top')
      .map((d) => d[0]),
    ['Mon', 'Tue', 'Wed', 'Thu'],
  )
})

test('weekly events are deduped per place, title, weekday and start time, so the tally matches the nearby list', () => {
  const twoSets = [
    weekly('Open Mic', 4, '18:00'),
    weekly('Open Mic', 4, '21:00'),
    weekly('Open Mic', 4, '21:00'),
    weekly('open mic ', 4, '18:00'),
  ]
  const html = render({ ...full, events: [weekly('Trivia Night', 1)], neighbors: [{ ...full.neighbors[1], events: twoSets }] })
  assert.deepEqual(
    dayCounts(html).find((d) => d[0] === 'Thu'),
    ['Thu', 2, 'top', 'events'],
  )
  assert.match(nightsOf(html), /3 weekly events at this bar and 1 nearby bar/)
  const list = /<ul class="near-ev"[\s\S]*?<\/ul>/.exec(html)[0]
  assert.equal((list.match(/<li><b>/g) ?? []).length, 2)
  assert.doesNotMatch(list, /more-ev/)
  // The same title and time at two different places are two events.
  const twoPlaces = render({
    ...full,
    events: [weekly('Trivia Night', 1)],
    neighbors: [
      { ...full.neighbors[1], events: [weekly('Open Mic', 4)] },
      { ...full.neighbors[2], events: [weekly('Open Mic', 4)] },
    ],
  })
  assert.deepEqual(
    dayCounts(twoPlaces).find((d) => d[0] === 'Thu'),
    ['Thu', 2, 'top', 'events'],
  )
})

test('distance bars treat unknown miles as 0 and never show 0 as a full bar', () => {
  const widths = (html) => [...html.matchAll(/<span class="dist" aria-hidden="true"><span style="width:(\d+)%">/g)].map((m) => Number(m[1]))
  const zeros = render({ ...thin, neighbors: thin.neighbors.map((n) => ({ ...n, miles: 0 })) })
  assert.deepEqual(widths(zeros), [2, 2, 2])
  const odd = render({
    ...thin,
    neighbors: [
      { ...thin.neighbors[0], miles: 'n/a' },
      { ...thin.neighbors[1], miles: 0 },
      { ...thin.neighbors[2], miles: 4 },
    ],
  })
  assert.deepEqual(widths(odd), [2, 2, 100])
  assert.deepEqual(widths(render(thin)), [6, 80, 100])
})

test('hostile neighbour names and event titles are escaped in the nearby list, the event nights note and aria-labels', () => {
  const name = 'A&B <b>"x"</b> \'y\''
  const title = '<script>alert(1)</script> & "night"'
  const hostile = { ...full.neighbors[1], name, events: [weekly(title, 4), weekly(`${title} 2`, 5)] }
  for (const bar of [
    { ...full, neighbors: [hostile, full.neighbors[2]] },
    { ...thin, neighbors: [hostile, full.neighbors[2]] },
  ]) {
    const html = withoutFooter(render(bar))
    assert.ok(!html.includes('<script>alert'), 'raw script never appears')
    assert.ok(!html.includes('<b>"x"'), 'raw markup never appears')
    assert.ok(html.includes('aria-label="Weekly events at A&amp;B &lt;b&gt;&quot;x&quot;&lt;/b&gt; &#39;y&#39;"'))
    assert.ok(html.includes('<li><b>Thu</b> &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;night&quot;<small> 7 PM</small></li>'))
    assert.ok(
      html.includes(
        'and the ones at <a href="/bars/fl/st-petersburg/root-down-kava/">A&amp;B &lt;b&gt;&quot;x&quot;&lt;/b&gt; &#39;y&#39;</a>',
      ) ||
        html.includes(
          'the weekly events at <a href="/bars/fl/st-petersburg/root-down-kava/">A&amp;B &lt;b&gt;&quot;x&quot;&lt;/b&gt; &#39;y&#39;</a>',
        ),
    )
    assert.ok(html.includes('<span class="nm">A&amp;B &lt;b&gt;&quot;x&quot;&lt;/b&gt; &#39;y&#39;</span>'))
    const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1].trim())
    assert.deepEqual(scripts, ['type="application/ld+json"', 'type="application/json" id="bar-data"', 'type="module"'])
  }
})

test('event nights output is byte-deterministic, prints no dates and keeps ids unique', () => {
  for (const bar of [full, thin, clearwater]) {
    const a = render(bar)
    assert.equal(a, render(bar))
    assert.equal(
      a,
      render({ ...bar, neighbors: [...bar.neighbors].map((n) => ({ ...n, events: [...n.events] })) }),
      'copies of the data give the same bytes',
    )
    const visible = stripScripts(a)
    assert.doesNotMatch(visible, /\d{4}-\d{2}-\d{2}/)
    assert.doesNotMatch(visible, /verified|last updated/i)
    const ids = [...visible.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
    assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.join(',')}`)
    assert.doesNotThrow(() => ldOf(a))
  }
  // Neighbour events never reach JSON-LD (only this bar's dated one-offs do) or the client data blob.
  const ld = ldOf(render())
  assert.deepEqual(
    ld['@graph']
      .filter((n) => n['@type'] === 'Event')
      .map((n) => n.name)
      .sort(),
    ['Edge One-off', 'Recent One-off'],
  )
  const blob = JSON.parse(/<script type="application\/json" id="bar-data">([\s\S]*?)<\/script>/.exec(render())[1])
  assert.equal(blob.events.length, full.events.length)
})

// ---------- thin page layout ----------

test('thin page renders the checklist, distance bars, a full-width CTA band and the Read more panel', () => {
  const html = render(thin)
  const known = /<section class="panel" id="known"[\s\S]*?<\/section>/.exec(html)[0]
  assert.deepEqual(
    [...known.matchAll(/<span class="nm">([^<]+)<\/span><span class="st">([^<]+)<\/span>/g)].map((m) => [m[1], m[2]]),
    [
      ['Hours', 'Not listed yet'],
      ['Events', 'Not listed yet'],
      ['Shell price', 'Not listed yet'],
      ['Menu', 'Not listed yet'],
      ['KavaCrawl Index', 'Not yet scored'],
    ],
  )
  assert.match(known, /<ul class="check" aria-label="Details not listed yet">/)
  assert.match(known, /Call ahead, or check the bar/)
  // Distance bars scaled to the farthest neighbour (21 mi); the miles text stays.
  const near = /<section class="panel near-panel" id="nearby"[\s\S]*?<\/section>/.exec(html)[0]
  assert.match(near, /<ul class="near with-dist">/)
  assert.deepEqual(
    [
      ...near.matchAll(
        /<span class="sub">([\d.]+) mi<\/span><span class="dist" aria-hidden="true"><span style="width:(\d+)%"><\/span><\/span>/g,
      ),
    ].map((m) => [m[1], m[2]]),
    [
      ['1.3', '6'],
      ['16.7', '80'],
      ['21', '100'],
    ],
  )
  assert.ok(!render().includes('class="dist"'), 'full pages have no distance bars')
  // The CTA band comes after the side column and is the only CTA card.
  assert.equal((html.match(/class="cta-card/g) ?? []).length, 1)
  assert.match(html, /<\/aside>\n\s*<section class="cta-card band">/)
  assert.match(html, /help build the map/)
  assert.ok(!render().includes('cta-card band'), 'full pages keep the card in the side column')
  // Read more sits in the side column under nearby when the event nights panel is present.
  assert.ok(html.indexOf('id="event-days"') < html.indexOf('class="bar-side"'))
  assert.ok(html.indexOf('id="nearby"') < html.indexOf('id="read-more"'))
  const more = /<section class="panel" id="read-more"[\s\S]*?<\/section>/.exec(html)[0]
  assert.deepEqual(
    [...more.matchAll(/<a href="([^"]+)"><span class="nm">([^<]+)<\/span><span class="sub">([^<]+)<\/span>/g)].map((m) => [
      m[1],
      m[2],
      m[3],
    ]),
    [
      ['/guides/kava-bar-events-what-to-expect/', 'Kava bar events, by the numbers', 'Guide'],
      ['/guides/kava-bars-by-state-and-city/', 'Kava bars by state and city', 'Guide'],
      ['/bars/fl/tampa/', 'Kava bars in Tampa, FL', 'Florida'],
    ],
  )
  assert.ok(!render().includes('id="read-more"'), 'full pages have no Read more panel')
  assert.ok(!html.includes('class="unavail"'))
})

test('every linked guide exists in the repo with that exact title, and the footer links the same guides', () => {
  assert.ok(GUIDES.length >= 2)
  for (const g of GUIDES) {
    assert.match(g.path, /^\/guides\/[a-z0-9-]+\/$/)
    const file = new URL(`..${g.path}index.html`, import.meta.url)
    const page = readFileSync(file, 'utf8')
    assert.equal(/<title>([^<]*)<\/title>/.exec(page)[1].trim(), g.title, g.path)
    assert.ok(footerFragment.includes(`href="${g.path}"`), `${g.path} is a real site link`)
    assert.ok(render(thin).includes(`href="${g.path}"`))
  }
  assert.ok(render(thinPhoneless).includes('id="read-more"'))
})

test('pages whose main column would end far above the side column fall back to one column', () => {
  assert.doesNotMatch(render(), /class="bar[^"]*one-col/)
  assert.doesNotMatch(render(thin), /class="bar[^"]*one-col/)
  // Hours only against compare + nearby + CTA: one column.
  const sparse = render({ ...full, events: [], menu: null, neighbors: full.neighbors.map((n) => ({ ...n, events: [] })) })
  assert.match(sparse, /<main class="bar one-col">/)
  assert.ok(sparse.includes('class="bar-main"') && sparse.includes('class="bar-side"'), 'same wrappers, only the class differs')
  // No side panels at all: one column.
  assert.match(render({ ...thin, neighbors: [] }), /<main class="bar thin one-col">/)
})
