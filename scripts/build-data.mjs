// Snapshots public KavaCrawl data into mapdata/venues.json for the landing page map.
// Usage: node scripts/build-data.mjs [url or path of the venue list]
//   Default: the public list the KavaCrawl repository publishes (scripts/lib/venue-source.mjs).
//   A local menu_pipeline/venues.json path also works.
//
// - A stale, malformed or much smaller venue list, or a rankings call that still fails after retries,
//   exits non-zero and leaves mapdata/venues.json alone.
// - Up to MAX_LOOKUP_FAILURES single-bar lookups may fail: those bars keep their committed score and
//   price, with a warning. More than that exits non-zero in the same way.
// - Index scores come from /rankings. Every bar's shell price comes from /venues/:id, the same menu rows the bar
//   pages show: /rankings carries the weekly crawl's own copy, which misses menu fixes made in between.
// - Every bar is placed by geocoding its street address at build time (scripts/geocode.mjs, cached in
//   mapdata/geocache.json): US Census first, then Nominatim, then the ZIP centroid. Only ZIP-centroid rows
//   carry approx:true. A ranked bar whose address cannot be geocoded keeps the API's lat_r/lng_r.
//   Each row's geo field names the source: census, nominatim, zip or lat_r.
// - If /rankings returns no bars at all, the fetch is treated as failed: the script exits non-zero and
//   leaves mapdata/venues.json alone. If the rebuilt rows equal the existing file's rows (ignoring the
//   generated date), the file is not rewritten.
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { geocodeAll, parseAddress } from './geocode.mjs'
import { planVenuesWrite } from './lib/venues-file.mjs'
import { loadVenueList, statesIn, VENUE_LIST_URL } from './lib/venue-source.mjs'
import { getApiJson } from './lib/http.mjs'
import { excludedIds } from './lib/excluded.mjs'

const API = 'https://api.kavacrawl.shapehaveninnovations.com'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const here = (p) => new URL(p, import.meta.url)

// null only for 404; an outage or rate limit that outlasts the retries throws.
const get = (path) => getApiJson(API + path)

let prev = null
try {
  prev = JSON.parse(await readFile(here('../mapdata/venues.json'), 'utf8'))
} catch (e) {
  if (e.code !== 'ENOENT') throw e
}
// Only rows with a street address came from the venue list; the rest came from rankings alone.
const listed = (prev?.venues ?? []).filter((v) => v.addr).length
const pipeline = await loadVenueList(process.argv[2] ?? VENUE_LIST_URL, { prevCount: listed })
// Venues kept off the site on purpose (not kava businesses, repeat locations): mapdata/excluded-venues.json.
const excluded = excludedIds(JSON.parse(await readFile(here('../mapdata/excluded-venues.json'), 'utf8')))
const zj = JSON.parse(await readFile(here('../mapdata/zips.json'), 'utf8'))
const zip = new Map(zj.z.map((r) => [r[0], [r[1] / 100, r[2] / 100]]))

// Ranked bars missing from the pipeline list only have a region label (for example "Space Coast"),
// so take the real city from the nearest ZIP centroid.
function nearestCity(lat, lng) {
  let best = null,
    bd = Infinity
  for (const r of zj.z) {
    const d = (r[1] / 100 - lat) ** 2 + ((r[2] / 100 - lng) * Math.cos((lat * Math.PI) / 180)) ** 2
    if (d < bd) {
      bd = d
      best = r
    }
  }
  return zj.c[best[3]]
}

// The pipeline's own city field is sometimes a region label, so prefer the city in the street address.
const addrCity = (p) => /,\s*([^,]+),\s*[A-Z]{2}\s+\d{5}/.exec(p?.formatted_address || '')?.[1]?.trim()

// Street line only (no city, state or ZIP): tells same-name stores in one city apart, such as chain locations.
const street = (p) => (p?.formatted_address || '').split(',')[0].trim() || null

const pipeById = new Map(pipeline.map((p) => [p.place_id, p]))
const prevById = new Map((prev?.venues ?? []).map((v) => [v.id, v]))
const MAX_LOOKUP_FAILURES = 5
let lookupFailures = 0

// One bar's /venues/:id record. d is null when it is unknown or the lookup failed; a failed one also has the
// committed row in kept.
async function lookup(id, name) {
  await sleep(250)
  try {
    return { d: await get(`/venues/${id}`) }
  } catch (err) {
    if (++lookupFailures > MAX_LOOKUP_FAILURES) throw err
    console.log(`::warning::${err.message}; keeping the committed values for ${name}`)
    return { d: null, kept: prevById.get(id) }
  }
}

// Cheapest shell on the latest menu. Only real prices: a null, missing or non-numeric price must not become 0 in Math.min.
function shellOf({ d, kept }) {
  if (kept) return { price: kept.price ?? null, updated: kept.updated ?? null }
  const shells = (d?.prices?.items ?? [])
    .filter((i) => i.category === 'kava_shell' && i.price != null)
    .map((i) => Number(i.price))
    .filter((p) => Number.isFinite(p) && p > 0)
  return shells.length ? { price: Math.min(...shells), updated: d.prices.observed_on } : { price: null, updated: null }
}

const ranked = []
for (const st of statesIn(pipeline, prev?.venues)) {
  const j = await get(`/rankings?state=${st}`)
  for (const v of j?.venues ?? []) if (v.lat_r != null && !excluded.has(v.place_id)) ranked.push(v)
  await sleep(300)
}
console.log('ranked', ranked.length)
if (ranked.length === 0) {
  console.error(`refused: mapdata/venues.json not written: ${planVenuesWrite(0).reason}`)
  process.exit(1)
}

// Geocode every pipeline address (cached; only new or changed addresses reach the network).
const entries = pipeline
  .map((p) => {
    const a = parseAddress(p.formatted_address)
    return a && { id: p.place_id, ...a }
  })
  .filter(Boolean)
const geo = await geocodeAll(entries, (z) => zip.get(z), fileURLToPath(here('../mapdata/geocache.json')))
const located = (id) => {
  const g = geo.get(id)
  return g && (g.src === 'census' || g.src === 'nominatim') ? g : null
}

const byId = new Map()
const latrFallback = []
for (const v of ranked) {
  const g = located(v.place_id)
  if (!g) latrFallback.push(`${v.place_id} ${v.name}`)
  byId.set(v.place_id, {
    id: v.place_id,
    name: v.name,
    city: addrCity(pipeById.get(v.place_id)) ?? nearestCity(v.lat_r, v.lng_r),
    metro: v.metro,
    addr: street(pipeById.get(v.place_id)),
    st: v.state,
    lat: g ? g.lat : v.lat_r,
    lng: g ? g.lng : v.lng_r,
    geo: g ? g.src : 'lat_r',
    idx: v.total,
    ...shellOf(await lookup(v.place_id, v.name)),
  })
}
if (latrFallback.length) console.log('ranked bars kept at API lat_r/lng_r (no plausible geocode):\n  ' + latrFallback.join('\n  '))

let approx = 0,
  skipped = 0
for (const p of pipeline) {
  if (byId.has(p.place_id) || excluded.has(p.place_id)) continue
  const m = /,\s*([A-Z]{2})\s+(\d{5})/.exec(p.formatted_address || '')
  const g = geo.get(p.place_id)
  if (!m || !g || g.lat == null) {
    skipped++
    continue
  }
  const found = await lookup(p.place_id, p.name)
  const { d, kept } = found
  const row = {
    id: p.place_id,
    name: p.name,
    city: addrCity(p) ?? p.city,
    addr: street(p),
    metro: (kept ?? d)?.metro ?? null,
    st: m[1],
    lat: g.lat,
    lng: g.lng,
  }
  if (g.src === 'zip') {
    row.approx = true
    approx++
  }
  row.geo = g.src
  Object.assign(row, {
    idx: kept ? (kept.idx ?? null) : d?.score?.ranked ? d.score.total : null,
    ...shellOf(found),
  })
  byId.set(p.place_id, row)
}
const venues = [...byId.values()]
const next = { generated: new Date().toISOString().slice(0, 10), venues }
const plan = planVenuesWrite(ranked.length, prev, next)
if (plan.action === 'refuse') {
  console.error(`refused: mapdata/venues.json not written: ${plan.reason}`)
  process.exit(1)
}
if (plan.action === 'unchanged') console.log('unchanged mapdata/venues.json (same rows; date-only change skipped)')
else await writeFile(here('../mapdata/venues.json'), JSON.stringify(next))
const bySrc = {}
for (const v of venues) bySrc[v.geo] = (bySrc[v.geo] || 0) + 1
console.log(
  'total',
  venues.length,
  'approx',
  approx,
  'skipped (no geocode or zip)',
  skipped,
  'by source',
  JSON.stringify(bySrc),
  'priced',
  venues.filter((v) => v.price != null).length,
  'ranked',
  venues.filter((v) => v.idx != null).length,
)
