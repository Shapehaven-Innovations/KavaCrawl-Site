// The public event rows the KavaCrawl app reads (mapdata/events.json): the same rows the bar pages show, minus
// repeats, bare listings, bars that are not on the map, and events that are over. Drops the same rows as event-stats.
import { classify, LISTING } from './event-types.mjs'

const clean = (s) => (typeof s === 'string' ? s.trim() : '')
const time = (s) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(clean(s)) ? clean(s) : null)
const date = (s) => (/^\d{4}-\d{2}-\d{2}/.test(clean(s)) ? clean(s).slice(0, 10) : null)

export function buildEventList(events, venueIndex, rules, asOf) {
  const today = asOf.slice(0, 10)
  const seen = new Set()
  const out = []
  for (const e of events ?? []) {
    const title = clean(e?.title)
    const day = e?.day_of_week
    const start = time(e?.start_time)
    if (!title || !start || !Number.isInteger(day) || day < 0 || day > 6 || !venueIndex.has(e.place_id)) continue
    const once = !e.is_recurring
    const from = date(e.start_date)
    const to = date(e.end_date) ?? (once ? from : null)
    // A one-time event with no date cannot be placed on a calendar.
    if ((once && !from) || (to && to < today)) continue
    const type = classify(title, rules)
    if (type === LISTING) continue
    const key = JSON.stringify([e.place_id, title.toLowerCase(), day, from])
    if (seen.has(key)) continue
    seen.add(key)
    const row = { id: e.place_id, title, type, day, start }
    if (time(e.end_time)) row.end = time(e.end_time)
    if (from) row.from = from
    if (to) row.to = to
    if (once) row.once = true
    out.push(row)
  }
  const order = (r) => `${r.id}|${r.day}|${r.start}|${r.title}|${r.from ?? ''}`
  out.sort((a, b) => (order(a) < order(b) ? -1 : 1))
  return { generated: asOf, events: out }
}
