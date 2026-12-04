// One bar page (/bars/{st}/{city}/{slug}/) as a complete HTML document. Pure and deterministic: no clock,
// no randomness, no dates printed. CSS (assets/bar.css) and the client module (assets/bar-client.mjs) are
// inlined so the page makes no extra requests beyond the icon images. Every dynamic string goes through
// escapeHtml; JSON in script elements goes through scriptJson ("<" as <).
import { readFileSync } from 'node:fs'
import { barJsonLd, scriptJson, STATE_NAMES, crumbPaths } from './jsonld.mjs'
import { DAYS, fmtTime } from '../../../assets/bar-client.mjs'

const CSS = readFileSync(new URL('../../../assets/bar.css', import.meta.url), 'utf8').trim()
const CLIENT = readFileSync(new URL('../../../assets/bar-client.mjs', import.meta.url), 'utf8')
  .replace(/^export /gm, '')
  .trim()
if (/<\/?script|<!--/i.test(CLIENT) || /<\/style/i.test(CSS)) throw new Error('bar.css / bar-client.mjs must not contain <script, </script, <!-- or </style')

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/** HTML-escape any value for text or a double-quoted attribute; null/undefined become "". */
export function escapeHtml(v) {
  if (v == null) return ''
  return String(v).replace(/[&<>"']/g, (c) => ESC[c])
}

const e = escapeHtml
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] // Mon first, as the mockup
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const money = (n) => `$${n.toFixed(2)}`
const isNum = (n) => typeof n === 'number' && Number.isFinite(n)
const hasItems = (a) => Array.isArray(a) && a.length > 0
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** Fewest weekly events (this bar plus nearby) for the event-nights panel; at least one must be at a nearby bar. */
export const MIN_EVENT_NIGHTS = 3
/** Weekly events listed under one nearby bar before "and N more". */
const MAX_NEARBY_EVENT_ROWS = 2

/** Guides linked from thin pages. Paths and titles are pinned by tests against guides/<slug>/index.html on disk. */
export const GUIDES = [
  { path: '/guides/kava-bar-events-what-to-expect/', title: 'Kava bar events, by the numbers' },
  { path: '/guides/kava-bars-by-state-and-city/', title: 'Kava bars by state and city' },
]

const ICON = {
  arrow: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4"/></svg>',
  call: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 2h2.3l1.2 3-1.6 1.1a8 8 0 0 0 4.5 4.5L11 9l3 1.2v2.3A1.5 1.5 0 0 1 12.5 14 11.5 11.5 0 0 1 2 3.5 1.5 1.5 0 0 1 3.5 2z"/></svg>',
  directions: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.5 14.5 8 8 14.5 1.5 8z"/><path d="M6 9.5V7h3.5L8 5.5M9.5 7 8 8.5"/></svg>',
  web: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M1.5 8h13M8 1.5c2 2 2 11 0 13M8 1.5c-2 2-2 11 0 13"/></svg>',
}

/** A plain https Google Maps search URL pinned to the place_id (works in any browser and opens the app). */
function directionsUrl(bar) {
  const q = [bar.name, bar.street, bar.city, `${bar.state} ${bar.zip}`.trim()].filter(Boolean).join(', ')
  const p = new URLSearchParams({ api: '1', query: q, query_place_id: bar.place_id })
  return `https://www.google.com/maps/search/?${p}`
}

/** Events in display order (Mon first, then start time, as snapshot sorted the rest). */
function orderedEvents(events) {
  const key = (d) => (Number.isInteger(d) ? (d + 6) % 7 : 7)
  return [...(events ?? [])].map((ev, i) => [ev, i])
    .sort((a, b) => key(a[0].day_of_week) - key(b[0].day_of_week) || a[1] - b[1])
    .map(([ev]) => ev)
}

function timeRange(start, end, short) {
  const s = fmtTime(start, short)
  const t = fmtTime(end, short)
  return s && t ? `${s} &ndash; ${t}` : s
}

// ---------- sections ----------

function headerBlock(bar, { statePath, cityPath }, hasHours) {
  const stateName = STATE_NAMES[bar.state] ?? bar.state
  let status = ''
  if (!hasHours) status = '<div class="status"><span class="rbox na">Hours not listed yet</span></div>'
  else if (bar.tz) status = '<div class="status"><span class="pill" id="open-now" hidden></span></div>'
  const street = bar.street ? `<b>${e(bar.street)}</b><br>` : ''
  const locality = `${e(bar.city)}, ${e(bar.state)}${bar.zip ? ` ${e(bar.zip)}` : ''}`
  const website = bar.website
    ? `\n      <a class="btn ghost" href="${e(bar.website)}" rel="noopener">${ICON.web}Website</a>`
    : ''
  // Phone is optional (most curated bars have none): no Call button, no tel: link, no phone text then,
  // and Directions takes the primary (mint) button style instead of ghost.
  const phone = bar.phone?.e164 ? bar.phone : null
  const phoneLine = phone ? `<br><a href="tel:${e(phone.e164)}">${e(phone.display)}</a>` : ''
  const call = phone ? `\n      <a class="btn" href="tel:${e(phone.e164)}">${ICON.call}Call</a>` : ''
  return `<header class="bar-head">
    <p class="crumb"><a href="${e(statePath)}">${e(stateName)}</a> &rsaquo; <a href="${e(cityPath)}">${e(bar.city)}</a></p>
    <h1>${e(bar.name)}</h1>
    ${status}
    <p class="addr">${street}${locality}${phoneLine}</p>
    <div class="actions">${call}
      <a class="${phone ? 'btn ghost' : 'btn'}" href="${e(directionsUrl(bar))}" rel="noopener">${ICON.directions}Directions</a>${website}
    </div>
  </header>`
}

function hoursPanel(hours) {
  const rows = WEEK_ORDER.map((day) => {
    const periods = hours.filter((h) => h.day === day)
    let text
    if (!periods.length) text = '<span class="closed">Closed</span>'
    else if (periods.length === 1 && periods[0].open === '00:00' && periods[0].close === '24:00') text = '<span>Open 24 hours</span>'
    else text = `<span>${periods.map((p) => timeRange(p.open, p.close, false)).join(', ')}</span>`
    return `      <li data-day="${day}"><b>${DAYS[day]}</b>${text}</li>`
  })
  return `<section class="panel" id="hours" aria-labelledby="hours-h">
    <header><h2 id="hours-h">Hours</h2><p>Local time</p></header>
    <ul class="hours">
${rows.join('\n')}
    </ul>
  </section>`
}

function eventsPanel(events) {
  const weekly = events.every((ev) => ev.is_recurring)
  const rows = events.map((ev, i) => {
    const d = Number.isInteger(ev.day_of_week) ? DAYS[ev.day_of_week] : ''
    const sub = ev.is_recurring ? '' : '<span class="sub">One-time</span>'
    return `      <li data-i="${i}"><span class="d">${e(d)}</span><span><span class="nm">${e(ev.title)}</span>${sub}</span><span class="t">${timeRange(ev.start_time, ev.end_time, true)}</span></li>`
  })
  return `<section class="panel" id="events" aria-labelledby="events-h">
    <header><h2 id="events-h">Events</h2><p>${weekly ? 'Weekly, as posted by the bar' : 'As posted by the bar'}</p></header>
    <ul class="chips" id="tonight" aria-label="Tonight" hidden></ul>
    <ul class="events">
${rows.join('\n')}
    </ul>
  </section>`
}

function menuPanel(menu, shell) {
  const selIdx = shell == null ? -1
    : menu.items.findIndex((it) => it.category === 'kava_shell' && isNum(it.price) && Math.round(it.price * 100) === Math.round(shell * 100))
  const items = selIdx < 0 ? menu.items : [menu.items[selIdx], ...menu.items.filter((_, i) => i !== selIdx)]
  const rows = items.map((it, i) => {
    const sel = selIdx >= 0 && i === 0
    const subs = []
    if (isNum(it.size_oz) && it.size_oz > 0) subs.push(`${e(it.size_oz)} oz`)
    if (sel) {
      subs.push('The price the map uses')
    }
    const name = `<span class="nm">${e(it.name)}</span>`
    const label = subs.length ? `<span>${name}<span class="sub">${subs.join(' &middot; ')}</span></span>` : name
    const price = isNum(it.price) ? `<span class="price">${money(it.price)}</span>` : ''
    return `      <li${sel ? ' class="sel"' : ''}>${label}${price}</li>`
  })
  return `<section class="panel" id="menu" aria-labelledby="menu-h">
    <header><h2 id="menu-h">Menu</h2><p>Latest prices we have</p></header>
    <ul class="menu">
${rows.join('\n')}
    </ul>
  </section>`
}

const f1 = (n) => n.toFixed(1)

function sparkline(history) {
  const vals = history.map((h) => h.median)
  const lo = Math.min(...vals)
  const hi = Math.max(...vals)
  const pts = vals.map((v, i) => {
    const x = 4 + (i * 142) / (vals.length - 1)
    const y = hi === lo ? 22 : 32 - ((v - lo) / (hi - lo)) * 20
    return [f1(x), f1(y)]
  })
  const line = pts.map(([x, y]) => `${x},${y}`).join(' ')
  const area = `M${pts.map(([x, y]) => `${x} ${y}`).join(' L')} L146.0 44 L4.0 44 Z`
  const [lx, ly] = pts[pts.length - 1]
  const first = money(vals[0])
  const last = money(vals[vals.length - 1])
  return `<div class="stat">
      <div class="spark">
        <svg viewBox="0 0 150 44" role="img" aria-label="Shell price over the last six months, from ${first} to ${last}">
          <defs><linearGradient id="sg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6ece8d" stop-opacity=".28"/><stop offset="1" stop-color="#6ece8d" stop-opacity="0"/></linearGradient></defs>
          <path d="${area}" fill="url(#sg)"/>
          <polyline points="${line}" fill="none" stroke="#6ece8d" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
          <circle cx="${lx}" cy="${ly}" r="3.5" fill="#6ece8d" stroke="#0b1d19" stroke-width="2"/>
          <text x="4" y="6" fill="#7d9a8c" font-size="9" font-family="ui-monospace,Menlo,monospace">${first}</text>
          <text x="146" y="42" fill="#9db8ac" font-size="9" text-anchor="end" font-family="ui-monospace,Menlo,monospace">${last}</text>
        </svg>
      </div>
      <span>Shell price, last 6 months</span>
    </div>`
}

function comparePanel(bar) {
  const stats = []
  const metro = bar.metro ? e(bar.metro) : ''
  if (bar.index && isNum(bar.index.total)) {
    stats.push(`<div class="stat"><b>${Math.round(bar.index.total)}</b><span>KavaCrawl Index</span></div>`)
  }
  if (bar.compare) {
    stats.push(`<div class="stat"><b>${e(bar.compare.rank)} <small>of ${e(bar.compare.total)}</small></b><span>Shell price rank in ${metro}, cheapest first</span></div>`)
  }
  if (isNum(bar.shell)) {
    let line = 'Lowest shell price on the menu'
    if (bar.compare) {
      const p = bar.compare.pctVsMetro
      const rel = p === 0 ? 'right at' : `${e(Math.abs(p))}% ${p < 0 ? 'under' : 'over'}`
      line = `Shell, <strong>${rel}</strong> the ${metro} median of ${money(bar.compare.metroMedianShell)}`
    }
    stats.push(`<div class="stat"><b>${money(bar.shell)}</b><span>${line}</span></div>`)
  }
  if (hasItems(bar.history) && bar.history.length >= 2) stats.push(sparkline(bar.history))
  if (stats.length % 2 === 1) stats[stats.length - 1] = stats[stats.length - 1].replace('<div class="stat">', '<div class="stat span2">')
  return `<section id="compare" aria-labelledby="compare-h">
    <div class="divider"><h2 class="cta-tag" id="compare-h">// how it compares</h2></div>
    <div class="cmp">
    ${stats.join('\n    ')}
    </div>
  </section>`
}

/** Thin pages only: a checklist of what is not listed yet (every row is missing by definition of "thin"). */
function knownPanel(bar) {
  const rows = [
    ['Hours', 'Not listed yet'], ['Events', 'Not listed yet'],
    ...(isNum(bar.shell) ? [] : [['Shell price', 'Not listed yet']]),
    ['Menu', 'Not listed yet'],
    ...(bar.index ? [] : [['KavaCrawl Index', 'Not yet scored']]),
  ].map(([k, v]) => `      <li><span class="mark" aria-hidden="true"></span><span class="nm">${k}</span><span class="st">${v}</span></li>`)
  return `<section class="panel" id="known" aria-labelledby="known-h">
    <header><h2 id="known-h">What we know</h2><p>We list only what we've checked</p></header>
    <ul class="check" aria-label="Details not listed yet">
${rows.join('\n')}
    </ul>
    <p class="note">${bar.phone?.e164 ? "Call ahead, or check the bar's own listing before you go." : "Check the bar's own listing before you go."}</p>
  </section>`
}

/**
 * Weekly (recurring) events of a bar and its neighbours. The feed can repeat a row exactly, so one row per place,
 * lowercased title, weekday and start time: two sets of the same night on one day still count as two, matching what
 * the nearby list shows. Ended series never reach the snapshot (snapshot.mjs eventsOf drops rows whose end_date has
 * passed), so no clock is needed here.
 */
function weeklyEvents(bar) {
  const out = []
  const seen = new Set()
  const add = (events, who, id) => {
    for (const ev of events ?? []) {
      if (!ev.is_recurring || !Number.isInteger(ev.day_of_week) || ev.day_of_week < 0 || ev.day_of_week > 6) continue
      const key = JSON.stringify([id ?? '', String(ev.title ?? '').trim().toLowerCase(), ev.day_of_week, ev.start_time ?? ''])
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ ...ev, at: who })
    }
  }
  add(bar.events, null, bar.place_id ?? bar.path)
  for (const n of bar.neighbors ?? []) add(n.events, n, n.place_id ?? n.path)
  return out
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`

/**
 * Event nights: weekly events per weekday across this bar and its nearby bars, the busiest night, and the nearby bars
 * that count (linked). The nearby bars' own events are listed in the Nearby bars panel. '' (no panel) with fewer
 * than MIN_EVENT_NIGHTS weekly events in total, or none of them at a nearby bar.
 */
function eventNightsPanel(bar) {
  const all = weeklyEvents(bar)
  const nearby = all.filter((ev) => ev.at)
  if (all.length < MIN_EVENT_NIGHTS || nearby.length === 0) return ''
  const counts = [0, 0, 0, 0, 0, 0, 0]
  for (const ev of all) counts[ev.day_of_week]++
  const max = Math.max(...counts)
  const top = WEEK_ORDER.filter((d) => counts[d] === max)
  const bars = (bar.neighbors ?? []).filter((n) => nearby.some((ev) => ev.at === n))
  const here = all.length - nearby.length
  const barsWord = `${bars.length} nearby ${bars.length === 1 ? 'bar' : 'bars'}`
  const scope = here ? `this bar and ${barsWord}` : barsWord
  const names = top.map((d) => DAY_NAMES[d])
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]
  // "Busiest night" only means something with a real peak: one night, or two or three nights with more than one
  // event each. Otherwise (every night has one, or four or more share the top) just say which nights have events.
  const spread = max === 1 || top.length >= 4
  const topText = spread
    ? (top.length === 7 ? 'Weekly events fall on every night of the week' : `Weekly events fall on ${list}`)
    : top.length === 1
      ? `${names[0]} is the busiest night, with ${plural(max, 'weekly event')}`
      : `${list} tie for the busiest night, with ${plural(max, 'weekly event')} each`
  const highlight = top.length < 7 && !(max === 1 && top.length >= 4)
  // One column per weekday. The count text is the data (reads "Thu 2 events"); the bar is scaled to the busiest
  // night and aria-hidden.
  const cols = WEEK_ORDER.map((d) => {
    const n = counts[d]
    const cls = highlight && n === max ? ' class="top"' : n === 0 ? ' class="none"' : ''
    const h = Math.round((n / max) * 100)
    return `      <li${cls}><b>${DAYS[d]}</b> <span class="n">${n}<small> ${n === 1 ? 'event' : 'events'}</small></span><span class="track" aria-hidden="true"><span class="fill" style="height:${h}%"></span></span></li>`
  })
  const links = bars.map((n) => `<a href="${e(n.path)}">${e(n.name)}</a>`)
  const named = links.length > 1 ? `${links.slice(0, -1).join(', ')} and ${links[links.length - 1]}` : links[0]
  return `<section class="panel" id="event-days" aria-labelledby="event-days-h">
    <header><h2 id="event-days-h">Event nights nearby</h2><p>${plural(all.length, 'weekly event')} at ${scope}</p></header>
    <p class="lead">${topText}.</p>
    <ol class="days" aria-label="Weekly events by weekday, here and nearby">
${cols.join('\n')}
    </ol>
    <p class="note">Counting ${here ? `${plural(here, 'weekly event')} here and the ones at ` : 'the weekly events at '}${named}.</p>
  </section>`
}

/**
 * distance: add a bar per row scaled to the farthest listed neighbour (thin pages). The miles text stays.
 * Each nearby bar also lists up to MAX_NEARBY_EVENT_ROWS of its weekly events (weekday and start time), after the
 * link rather than inside it, so the link's accessible name stays the bar's name.
 */
function nearbyPanel(neighbors, { distance = false } = {}) {
  const miles = (n) => (isNum(n.miles) && n.miles > 0 ? n.miles : 0)
  // Scale to the farthest listed neighbour; if every distance is 0 or unknown, scale to 2 mi so 0 is not 100%.
  const scale = Math.max(...neighbors.map(miles), 0) || 2
  const key = (ev) => (ev.day_of_week + 6) % 7
  const rows = neighbors.map((n) => {
    const meta = [
      isNum(n.shell) ? `<span class="price">${money(n.shell)}</span>` : '',
      isNum(n.indexTotal) ? `<span class="score" title="KavaCrawl Index">${Math.round(n.indexTotal)}</span>` : '',
    ].join('')
    const w = Math.max(2, Math.round((miles(n) / scale) * 100))
    const dist = distance ? `<span class="dist" aria-hidden="true"><span style="width:${w}%"></span></span>` : ''
    const weekly = weeklyEvents({ events: n.events, place_id: n.place_id, path: n.path }).sort((a, b) => key(a) - key(b) || cmp(a.start_time ?? '', b.start_time ?? '') || cmp(a.title, b.title))
    const shown = weekly.slice(0, MAX_NEARBY_EVENT_ROWS)
    const extra = weekly.length - shown.length
    const events = shown.length
      ? `<ul class="near-ev" aria-label="Weekly events at ${e(n.name)}">${shown.map((ev) => `<li><b>${DAYS[ev.day_of_week]}</b> ${e(ev.title)}${fmtTime(ev.start_time, true) ? `<small> ${fmtTime(ev.start_time, true)}</small>` : ''}</li>`).join('')}${extra ? `<li class="more-ev">and ${plural(extra, 'more weekly event')}</li>` : ''}</ul>`
      : ''
    return `      <li><a href="${e(n.path)}"><span class="nm">${e(n.name)}</span>${meta ? `<span class="meta">${meta}</span>` : ''}<span class="sub">${e(n.miles)} mi</span>${dist}</a>${events}</li>`
  })
  return `<section class="panel near-panel" id="nearby" aria-labelledby="nearby-h">
    <header><h2 id="nearby-h">Nearby bars</h2><p>Closest, in a straight line</p></header>
    <ul class="near${distance ? ' with-dist' : ''}">
${rows.join('\n')}
    </ul>
  </section>`
}

/** Thin pages: the site's guides plus this bar's city hub. Only pages that exist in the repo (tests check). */
function readMorePanel(bar, { cityPath }) {
  const links = [
    ...GUIDES.map((g) => ({ path: g.path, title: g.title, sub: 'Guide' })),
    { path: cityPath, title: `Kava bars in ${bar.city}, ${bar.state}`, sub: STATE_NAMES[bar.state] ?? bar.state },
  ]
  const rows = links.map((l) => `      <li><a href="${e(l.path)}"><span class="nm">${e(l.title)}</span><span class="sub">${e(l.sub)}</span></a></li>`)
  return `<section class="panel" id="read-more" aria-labelledby="read-more-h">
    <header><h2 id="read-more-h">Read more</h2><p>On KavaCrawl</p></header>
    <ul class="more">
${rows.join('\n')}
    </ul>
  </section>`
}

/** band: the full-width version thin pages put under both columns. */
function ctaCard(bar, appStoreUrl, { band = false } = {}) {
  const thin = !isNum(bar.shell)
  const tag = thin ? '// help build the map' : '// take it with you'
  const head = thin ? `Been to ${e(bar.name)}? Add the shell price` : `See ${e(bar.name)} on the map`
  const copy = thin
    ? 'One price lights this bar up on the map for the next person.'
    : 'Set a budget, compare every bar nearby and get directions, all without an account.'
  return `<section class="cta-card${band ? ' band' : ''}">
    <div class="cta-copy">
      <div class="cta-tag">${tag}</div>
      <b>${head}</b>
      <p>${copy}</p>
    </div>
    <div class="cta-act">
      <a class="btn go big" href="${e(appStoreUrl)}">Open in KavaCrawl ${ICON.arrow}</a>
      <small>Free for iPhone</small>
    </div>
  </section>`
}

function describe(bar, has) {
  const where = [bar.street, bar.city].filter(Boolean).join(', ')
  const parts = []
  if (has.hours) parts.push('hours')
  if (has.events) parts.push('events')
  if (has.menu) parts.push('menu prices')
  if (bar.compare && bar.metro) parts.push(`how its shell price compares in ${bar.metro}`)
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]
  const fallback = bar.phone?.e164 ? 'Call, get directions and see nearby kava bars.' : 'Get directions and see nearby kava bars.'
  const tail = list ? `See ${list}, plus nearby kava bars.` : fallback
  return `${bar.name} is a kava bar at ${where}, ${bar.state}. ${tail}`
}

/**
 * The shared document: head (title, description, robots, canonical, icons, social tags, inline CSS, JSON-LD),
 * the brand nav, `bodyHtml` (a complete <main>), the footer fragment, then optional `ctx.afterFooter`.
 * ctx: { siteUrl, appStoreUrl, footerFragment, indexable, jsonLd?: string (already scriptJson-safe), afterFooter?: string,
 * extraCss?: string (appended after bar.css in the same style element; hub pages only, bar pages pass none) }.
 */
export function documentShell(title, description, canonicalPath, bodyHtml, ctx) {
  const url = ctx.siteUrl + canonicalPath
  const robots = ctx.indexable ? '' : '\n<meta name="robots" content="noindex">'
  const image = `${ctx.siteUrl}/assets/lifestyle.png`
  const ld = ctx.jsonLd ? `\n<script type="application/ld+json">${ctx.jsonLd}</script>` : ''
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)}</title>
<meta name="description" content="${e(description)}">${robots}
<link rel="canonical" href="${e(url)}">
<link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32.png">
<link rel="icon" type="image/png" sizes="48x48" href="/assets/favicon-48.png">
<link rel="apple-touch-icon" href="/assets/icon-180.png">
<meta property="og:type" content="website">
<meta property="og:site_name" content="KavaCrawl">
<meta property="og:title" content="${e(title)}">
<meta property="og:description" content="${e(description)}">
<meta property="og:url" content="${e(url)}">
<meta property="og:image" content="${e(image)}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${e(title)}">
<meta name="twitter:description" content="${e(description)}">
<meta name="twitter:image" content="${e(image)}">
<style>
${CSS}${ctx.extraCss ? `\n${ctx.extraCss}` : ''}
</style>${ld}
</head>
<body>
<div class="wrap">
  <nav><a class="brand" href="/"><img src="/assets/icon.webp" alt="" width="40" height="40"><span class="wm">KavaCrawl</span></a><a class="btn go" href="${e(ctx.appStoreUrl)}">Get the app ${ICON.arrow}</a></nav>
  ${bodyHtml}
</div>
${ctx.footerFragment}${ctx.footerFragment.endsWith('\n') ? '' : '\n'}${ctx.afterFooter ?? ''}</body>
</html>
`
}

/** Full HTML document for one bar. ctx: { siteUrl, appStoreUrl, footerFragment, indexable }. */
export function renderBar(bar, ctx) {
  const events = orderedEvents(bar.events)
  const has = {
    hours: hasItems(bar.hours),
    events: events.length > 0,
    menu: hasItems(bar.menu?.items),
    compare: Boolean(bar.index || bar.compare || isNum(bar.shell) || (hasItems(bar.history) && bar.history.length >= 2)),
  }
  const none = !has.hours && !has.events && !has.menu && !has.compare
  const title = `${bar.name} in ${bar.city}, ${bar.state} | KavaCrawl`
  const description = describe(bar, has)

  const paths = crumbPaths(bar.path)
  const nights = eventNightsPanel(bar)
  const nearby = hasItems(bar.neighbors) ? nearbyPanel(bar.neighbors, { distance: none }) : ''
  const nearbyEst = nearby ? 70 + 80 * bar.neighbors.length + 22 * bar.neighbors.reduce((n, b) => n + Math.min(MAX_NEARBY_EVENT_ROWS + 1, weeklyEvents({ events: b.events, place_id: b.place_id, path: b.path }).length), 0) : 0

  // Two wrappers so bar.css can lay the page out as main column + side column on desktop. DOM order is unchanged
  // for the panels that existed before (header, hours, events, menu, compare, nearby, cta), so phones keep their
  // single column. Each entry carries a rough desktop height so the page can fall back to one column (class
  // one-col) when the main column would end far above the side column.
  let main, side, after = ''
  if (none) {
    // Thin page: checklist, then event nights (when there is data) or the guides; nearby and the rest on the side;
    // the "help build the map" card as a full-width band under both columns.
    const more = readMorePanel(bar, paths)
    main = [[knownPanel(bar), 330], nights ? [nights, 280] : [more, 280]]
    side = [[nearby, nearbyEst + 12 * (bar.neighbors?.length ?? 0)], nights ? [more, 280] : ['', 0]]
    after = ctaCard(bar, ctx.appStoreUrl, { band: true })
  } else {
    main = [
      [has.hours ? hoursPanel(bar.hours) : '', 310],
      [has.events ? eventsPanel(events) : '', 80 + 40 * events.length],
      [has.menu ? menuPanel(bar.menu, bar.shell) : '', 80 + 44 * (bar.menu?.items.length ?? 0)],
      [nights, 280],
    ]
    const nStats = [bar.index && isNum(bar.index.total), bar.compare, isNum(bar.shell), hasItems(bar.history) && bar.history.length >= 2].filter(Boolean).length
    side = [
      [has.compare ? comparePanel(bar) : '', 60 + 96 * nStats],
      [nearby, nearbyEst],
      [ctaCard(bar, ctx.appStoreUrl), 250],
    ]
  }
  const est = (list) => list.reduce((sum, [html, h]) => sum + (html ? h : 0), 0)
  const stack = main.map(([html]) => html).filter(Boolean)
  const aside = side.map(([html]) => html).filter(Boolean)
  const oneCol = aside.length === 0 || est(main) < 0.7 * est(side)
  const body = [
    headerBlock(bar, paths, has.hours),
    // Always emitted, even with an empty stack, so the side column keeps its desktop column.
    `<div class="bar-main">${stack.length ? `\n  <div class="stack">\n  ${stack.join('\n  ')}\n  </div>\n  ` : ''}</div>`,
    `<aside class="bar-side" aria-label="More about this bar">\n  ${aside.join('\n  ')}\n  </aside>`,
    after,
  ].filter(Boolean)

  const data = scriptJson({
    tz: bar.tz ?? null,
    hours: has.hours ? bar.hours : null,
    events: events.map((ev) => ({
      day: Number.isInteger(ev.day_of_week) ? ev.day_of_week : null,
      start: ev.start_time ?? null,
      end: ev.end_time ?? null,
      is_recurring: Boolean(ev.is_recurring),
      start_date: ev.start_date ?? null,
      end_date: ev.end_date ?? null,
    })),
  })

  return documentShell(title, description, bar.path, `<main class="bar${none ? ' thin' : ''}${oneCol ? ' one-col' : ''}">
  ${body.join('\n  ')}
  </main>`, {
    ...ctx,
    jsonLd: barJsonLd(bar, ctx.siteUrl),
    extraCss: '',
    afterFooter: `<script type="application/json" id="bar-data">${data}</script>
<script type="module">
${CLIENT}
</script>
`,
  })
}
