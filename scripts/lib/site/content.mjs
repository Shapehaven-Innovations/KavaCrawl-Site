// Content gate: the minimum a bar page must carry to be indexable. Pure, no I/O; `today` (YYYY-MM-DD) is a parameter.
//
// A page passes when it has at least one of
//   hours   normalized opening hours (bar.hours, a non-empty array),
//   menu    a menu with at least one item (bar.menu.items),
//   events  a current event: a weekly (recurring) one whose series has not ended (no end date, or one today or later),
//           or a one-off that is undated or whose end date (else start date) is today or later. A one-off that already
//           happened is still rendered for a few days (the client hides it), but it is not content a searcher can use,
//           so it does not count.
//   shell   a shell price (bar.shell). In practice a shell price always comes from a menu row, so this adds no cases;
//           it is here so a price alone would never be judged thin.
// Anything else (an Index score, a phone, a website, nearby bars) is not content of this bar: a page with only those
// is "thin" and is rendered noindex, kept out of the sitemaps and the IndexNow list, and re-admitted automatically on
// the run that first sees data for it (site-pipeline.mjs). The layout's own "thin" class (render.mjs: no hours,
// events, menu or compare panel) is never set on a page that passes this gate, so validate-site can treat an indexable
// page with that class as a hard failure.

const isNum = (n) => typeof n === 'number' && Number.isFinite(n)
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s)
const isDay = (d) => Number.isInteger(d) && d >= 0 && d <= 6

/** Events that count as current content on `today`: weekly ones whose series has not ended, and one-offs that are undated or not yet over. */
export function currentEvents(events, today) {
  const day = String(today).slice(0, 10)
  return (Array.isArray(events) ? events : []).filter((ev) => {
    if (!ev || typeof ev !== 'object') return false
    if (ev.is_recurring) return isDay(ev.day_of_week) && !(isDate(ev.end_date) && ev.end_date.slice(0, 10) < day)
    const until = isDate(ev.end_date) ? ev.end_date.slice(0, 10) : isDate(ev.start_date) ? ev.start_date.slice(0, 10) : null
    return until == null || until >= day
  })
}

/**
 * { ok, has: { hours, menu, events, shell }, missing: ['hours', 'menu', 'events', 'shell'] (the fields not present) }.
 * ok is true when any field is present.
 */
export function contentOf(bar, today) {
  const has = {
    hours: Array.isArray(bar?.hours) && bar.hours.length > 0,
    menu: Array.isArray(bar?.menu?.items) && bar.menu.items.length > 0,
    events: currentEvents(bar?.events, today).length > 0,
    shell: isNum(bar?.shell),
  }
  const missing = Object.keys(has).filter((k) => !has[k])
  return { ok: missing.length < Object.keys(has).length, has, missing }
}

/** True when the page fails the content gate. */
export const isThin = (bar, today) => !contentOf(bar, today).ok
