// Title and meta description of a bar page (and the hub titles), within the limits in lint.mjs (60 / 155 UTF-16 code
// units, the same counting as the SEO repo's lint_pages.py). Pure and deterministic.
//
// Title: "{name}{ qualifier} in {City}, {ST} | KavaCrawl". When that is over MAX_TITLE the name is shortened first,
// the city and the brand are always kept, and the ", {ST}" state suffix goes only when no acceptable name fits:
//   1. the name is cut before a mention of its own city ("Casa De Kava Fort Lauderdale Kava Bar" -> "Casa De Kava";
//      Saint/St./St and Fort/Ft match each other, whole words only, and a leading Port/North/... of the city may be
//      absent: "Island Root Kava Bar St Lucie West" in Port St. Lucie -> "Island Root Kava Bar");
//   2. the name is cut at its first natural separator that fits: strong (" - ", " | ", " ~ ", ":", " ("), then weak
//      (",", "/ "), then conjunctions (" & ", " and ", " + ");
//   3. else at the last word boundary that fits, trailing punctuation and dangling stopwords ("and", "&", "of"...)
//      removed, an unclosed "(" or quote dropped with what follows it;
//   a cut must leave at least NAME_MIN units (or the whole name when it is shorter); otherwise the state is dropped and
//   2-3 run again with the room gained; as a last resort the longest fitting word prefix, then a grapheme-cluster cut
//   (never inside a surrogate pair or an emoji sequence). With a qualifier the state goes before the name is cut, so
//   siblings of a chain keep the same name.
// The qualifier (bar.qualifier, set by titleQualifiers in a pre-pass over the whole set) is never shortened: it is
// what keeps same-name bars in one city apart. bar.titleName (same pre-pass) is a shared shortened name for the
// members of such a group. Escaping is not done here (documentShell escapes).
//
// Description: built from priority-ordered parts, the first combination within MAX_META wins, never cut mid-sentence:
// lead "{name} is a kava bar at {street}, {City}, {ST}." (or "in {City}, {ST}." without the street), then a tail
// "See hours, events, menu prices and how its shell price compares in {metro}, plus nearby kava bars." The compare
// clause goes first, then the street, then "plus nearby kava bars", then the whole list; the last resort shortens
// the name at a word boundary so the lead alone fits.
import { MAX_TITLE, MAX_META, utf16Length as len } from './lint.mjs'
import { STATE_NAMES } from './jsonld.mjs'
import { collisionSuffix } from './slugs.mjs'

const BRAND = ' | KavaCrawl'
/** The fewest units of the bar name a shortened title keeps before the state suffix is dropped instead. */
export const NAME_MIN = 12
/** The same floor when a qualifier (street, ZIP or location n) also identifies the bar, so a street fits beside a short name. */
export const QUALIFIED_NAME_MIN = 8

// Natural split points in a name: strong (a dash, pipe or tilde between spaces, a colon, an opening parenthesis), weak
// (a comma, a slash followed by a space), then conjunctions.
const SEPARATOR_TIERS = [/\s*[-–—|~]\s+|:\s+|\s+\(/g, /,\s+|\s*\/\s+/g, /\s+(?:&|and|\+)\s+/gi]
const TRAIL_PUNCT = /[\s,;:\-–—|/&~(+]+$/
const STOPWORDS = new Set(['and', '&', 'of', 'the', 'at', 'for', 'in', 'on', 'by', 'a', 'an', 'to', 'with', 'plus', 'or'])
// Words that may differ between a bar's name and its city ("Saint"/"St."/"St", "Fort"/"Ft") and a city's optional lead word.
const WORD_ALIASES = { saint: 'st', fort: 'ft', mount: 'mt' }
const CITY_LEAD_WORDS = new Set(['north', 'south', 'east', 'west', 'port', 'ft', 'st', 'mt', 'lake', 'new'])
// A trailing token in a name that already looks like one of our qualifiers: "(Downtown)", "#2", "location 2".
const QUALIFIER_TOKEN = /\s*(?:\([^()]*\)|#\d+|location \d+)$/i
const ABBREVIATIONS = new Set(['co', 'inc', 'ltd', 'llc', 'corp', 'st', 'jr', 'sr', 'mt', 'ft', 'dr', 'ave', 'blvd', 'rd'])
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

const squash = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** Trailing separators, punctuation, dangling stopwords and an unclosed "(" or quote segment removed. */
export function trimTail(s) {
  let out = squash(s)
  for (;;) {
    const before = out
    out = out.replace(TRAIL_PUNCT, '')
    const words = out.split(' ')
    if (words.length > 1 && STOPWORDS.has(words[words.length - 1].toLowerCase())) out = words.slice(0, -1).join(' ')
    const open = (out.match(/\(/g) ?? []).length
    const close = (out.match(/\)/g) ?? []).length
    if (open > close) out = out.slice(0, out.lastIndexOf('('))
    if ((out.match(/"/g) ?? []).length % 2 === 1) out = out.slice(0, out.lastIndexOf('"'))
    out = out.trim()
    if (out === before) return out
  }
}

/**
 * s cut before its first natural separator (strong separators tried before weak ones, conjunctions last) whose prefix,
 * tail-trimmed, has between floor and max units; '' if none. The first separator keeps the part before any list or
 * subtitle: "Heights Lounge (Coffee, Kombucha, Hookah)" -> "Heights Lounge", "DRIP Tea, Coffee, Kava" -> "DRIP Tea",
 * "N7 Nitro Kava Bar & Smoke Shop" -> "N7 Nitro Kava Bar".
 */
export function cutSeparators(s, max, floor = 1) {
  const t = squash(s)
  for (const re of SEPARATOR_TIERS) {
    for (const m of t.matchAll(re)) {
      const c = trimTail(t.slice(0, m.index))
      if (c && len(c) <= max && len(c) >= floor) return c
    }
  }
  return ''
}

/** The longest prefix of s cut at a space and tail-trimmed, with at most max units; '' if not even the first word fits. */
export function cutWords(s, max) {
  const t = squash(s)
  if (len(t) <= max) return t
  let best = ''
  for (let i = t.indexOf(' '); i > 0; i = t.indexOf(' ', i + 1)) {
    const c = trimTail(t.slice(0, i))
    if (c && len(c) <= max && len(c) > len(best)) best = c
  }
  return best
}

/** The longest prefix of whole grapheme clusters with at most max units: never inside a surrogate pair or an emoji sequence. */
export function cutGraphemes(s, max) {
  let out = ''
  for (const { segment } of segmenter.segment(String(s ?? ''))) {
    if (len(out) + len(segment) > max) break
    out += segment
  }
  return out.trim()
}

/** A word normalised for city matching: lowercased, punctuation dropped, Saint/Fort/Mount abbreviated. */
function normWord(w) {
  const x = w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return WORD_ALIASES[x] ?? x
}

/**
 * The name cut before the first whole-word mention of its own city (not at the very start), tail-trimmed, when at
 * least `floor` units remain: "Casa De Kava Fort Lauderdale Kava Bar" -> "Casa De Kava", "Island Root Kava Bar Port
 * Saint Lucie" in Port St. Lucie -> "Island Root Kava Bar". The city's lead word (Port, North, St...) may be absent in
 * the name. "Formesa" never matches "Mesa". Unchanged when there is no match or too little would remain.
 */
export function stripCity(name, city, floor = 1) {
  const n = squash(name)
  const cityWords = squash(city).split(' ').map(normWord).filter(Boolean)
  if (!cityWords.length) return n
  const forms = [cityWords]
  if (cityWords.length > 1 && CITY_LEAD_WORDS.has(cityWords[0])) forms.push(cityWords.slice(1))
  const tokens = [...n.matchAll(/\S+/g)]
  const words = tokens.map((t) => normWord(t[0]))
  for (const form of forms) {
    for (let i = 1; i + form.length <= words.length; i++) {
      if (!form.every((w, j) => words[i + j] === w)) continue
      const c = trimTail(n.slice(0, tokens[i].index))
      if (c && len(c) >= floor) return c
    }
  }
  return n
}

/** The house number a street starts with ("6323" in "6323 S Rural Rd Ste 103"); '' when there is none. */
export function houseNumber(street) {
  const m = /^(\d+[a-z]?(?:-\d+[a-z]?)?)\s+\S/i.exec(squash(String(street ?? '').split(',')[0]))
  return m ? m[1] : ''
}

/**
 * The street without its house number and unit: "6323 S Rural Rd Ste 103" -> "S Rural Rd", "1105 Palm Bay Rd NE #103C" ->
 * "Palm Bay Rd NE". Only the first comma-separated part counts. '' when there is no street.
 */
export function streetPart(street) {
  const first = squash(String(street ?? '').split(',')[0])
  if (!first) return ''
  let s = first.replace(/^\d+[a-z]?(?:-\d+[a-z]?)?\s+/i, '')
  s = s.replace(/\s+(?:#\S*|(?:ste|suite|unit|apt|bldg|building|fl|floor|rm|room)\b.*|\(.*)$/i, '')
  s = trimTail(s)
  return s || first
}

/** The street as a description shows it: whole, but without an unclosed "(" tail or trailing punctuation. */
export function cleanStreet(street) {
  return trimTail(street)
}

/** The name without a trailing "." unless it ends an abbreviation ("Co.", "Inc.", "St."). */
export function stripTrailingPeriod(name) {
  const n = squash(name)
  if (!n.endsWith('.')) return n
  const last = n
    .slice(0, -1)
    .split(' ')
    .pop()
    .toLowerCase()
    .replace(/[^\p{L}]/gu, '')
  return ABBREVIATIONS.has(last) ? n : n.slice(0, -1).trimEnd()
}

/** The shortened name for a budget, or '' when nothing of at least `floor` units fits. */
function shortName(name, budget, floor) {
  for (const c of [cutSeparators(name, budget, floor), cutWords(name, budget)]) if (c && len(c) >= floor) return c
  return ''
}

/**
 * { title, name, degraded }: the page title, the (possibly shortened) name it shows, and whether it came from the last
 * resort (less than the floor of the name kept, or the suffix itself cut). bar.qualifier, when set, is appended to the
 * name as given, e.g. "(S Rural Rd)", "(33602)" or "location 2"; a trailing qualifier-like token already in the name
 * ("(Downtown)", "#2") is dropped first so the two never stack. bar.titleName, when set, replaces the name as the
 * starting point. title is always at most MAX_TITLE units.
 */
export function titleParts(bar) {
  let name = squash(bar.titleName || bar.name)
  const city = squash(bar.city)
  const q = bar.qualifier ? ` ${squash(bar.qualifier)}` : ''
  if (q) name = name.replace(QUALIFIER_TOKEN, '').trim() || name
  const withState = ` in ${city}, ${squash(bar.state)}`
  const noState = ` in ${city}`
  const build = (n, loc) => `${n}${q}${loc}${BRAND}`
  const fits = (n, loc) => len(build(n, loc)) <= MAX_TITLE
  if (fits(name, withState)) return { title: build(name, withState), name, degraded: false }
  const floor = Math.min(q ? QUALIFIED_NAME_MIN : NAME_MIN, len(name))
  const base = stripCity(name, city, floor)
  if (fits(base, withState)) return { title: build(base, withState), name: base, degraded: false }
  // With a qualifier the state goes before the name is cut (whole, and then for the cuts too), so the members of a
  // chain keep as much of the same name as possible.
  if (q) for (const n of [name, base]) if (fits(n, noState)) return { title: build(n, noState), name: n, degraded: false }
  for (const loc of q ? [noState, withState] : [withState, noState]) {
    const s = shortName(base, MAX_TITLE - len(q) - len(loc) - len(BRAND), floor)
    if (s) return { title: build(s, loc), name: s, degraded: false }
  }
  const budget = MAX_TITLE - len(q) - len(noState) - len(BRAND)
  const s = cutWords(base, budget) || cutGraphemes(base, budget)
  if (s) return { title: build(s, noState), name: s, degraded: true }
  // The qualifier, city and brand alone overflow (a pathological city or street): keep what identifies the page.
  return { title: cutGraphemes(`${base}${q}${noState}`, MAX_TITLE - len(BRAND)) + BRAND, name: '', degraded: true }
}

/** The page title for one bar: titleParts(bar).title. */
export const barTitle = (bar) => titleParts(bar).title

const slugOf = (bar) =>
  String(bar.path ?? '')
    .split('/')
    .filter(Boolean)
    .pop() || collisionSuffix(bar.place_id)

/** Case-insensitive count of each non-empty value. */
function counts(vals) {
  const m = new Map()
  for (const v of vals) if (v) m.set(v.toLowerCase(), (m.get(v.toLowerCase()) ?? 0) + 1)
  return m
}

/**
 * Qualifiers that make every bar title unique: Map place_id -> { qualifier, titleName } (both null for most bars).
 * Pure function of the whole set, so a bar's title never depends on build order. A bar whose title collides with no
 * other gets nulls; adding a bar to the set changes only the titles it collides with, directly or through the group it
 * joins (a group's qualifiers and shared name are recomputed for its members). Bars whose titles collide (compared
 * lowercased) form a group, members in place_id order; each member gets, in this order, the first that is unique
 * within the group and still leaves at least QUALIFIED_NAME_MIN units of its name in the title (titleParts not
 * degraded):
 *   (a) "(street part)"   the street without house number and unit,
 *   (b) "(ZIP)",          ZIP+4 counted as its five-digit ZIP,
 *   (c) "(house number + street part)",
 *   (d) "location n"      n = the member's position in the group in place_id order (worded as a place, not a rank).
 * One duplicate street only affects the members sharing it. The members then share one shortened name (titleName)
 * when the shortest of their shown names fits every member, so siblings look alike. A group spanning more than one
 * place (same name in Springfield, IL and Springfield, MO, shortened without the state for the name's sake) instead
 * gets the state back: each member's name is cut to what fits beside ", ST", below the usual floor if need be. Up to
 * three passes repeat this on titles that still collide (different names shortened alike); any collision left after
 * that gets "(slug)" from the bar's path (unique per city, so unique per title), as a guarantee.
 */
export function titleQualifiers(bars) {
  const out = new Map(bars.map((b) => [b.place_id, { qualifier: null, titleName: null }]))
  const forced = new Map() // place_id -> name cut to fit beside the state (cross-place collisions)
  const current = (b) => ({ ...b, ...out.get(b.place_id) })
  const groupsOf = () => {
    const groups = new Map()
    for (const b of bars) {
      const k = barTitle(current(b)).toLowerCase()
      if (!groups.has(k)) groups.set(k, [])
      groups.get(k).push(b)
    }
    return [...groups.values()].filter((g) => g.length > 1).map((g) => [...g].sort((a, b) => cmp(a.place_id, b.place_id)))
  }
  for (let pass = 0; pass < 3; pass++) {
    const groups = groupsOf()
    if (!groups.length) break
    for (const members of groups) {
      if (new Set(members.map((b) => `${squash(b.city)}|${squash(b.state)}`.toLowerCase())).size > 1) {
        // Same shown name in different places: only a dropped state can make city-bearing titles collide, so put it
        // back and cut the name to what fits beside it (whole words when at least QUALIFIED_NAME_MIN remain).
        for (const b of members) {
          const base = stripCity(squash(b.name), squash(b.city))
          const budget = MAX_TITLE - len(` in ${squash(b.city)}, ${squash(b.state)}`) - len(BRAND)
          const w = cutWords(base, budget)
          const n = len(w) >= Math.min(QUALIFIED_NAME_MIN, len(base)) ? w : cutGraphemes(base, budget) || w
          if (n) {
            forced.set(b.place_id, n)
            out.set(b.place_id, { qualifier: null, titleName: n })
          }
        }
        continue
      }
      const streets = members.map((b) => streetPart(b.street))
      const zips = members.map((b) => squash(b.zip).slice(0, 5)) // ZIP+4 counts as its ZIP
      const numbered = members.map((b, i) => (houseNumber(b.street) && streets[i] ? `${houseNumber(b.street)} ${streets[i]}` : ''))
      const [cs, cz, cn] = [counts(streets), counts(zips), counts(numbered)]
      const unique = (v, c) => v && c.get(v.toLowerCase()) === 1
      members.forEach((b, i) => {
        const candidates = [
          unique(streets[i], cs) ? `(${streets[i]})` : '',
          unique(zips[i], cz) ? `(${zips[i]})` : '',
          unique(numbered[i], cn) ? `(${numbered[i]})` : '',
        ].filter(Boolean)
        const titleName = forced.get(b.place_id) ?? null
        const q = candidates.find((c) => !titleParts({ ...b, titleName, qualifier: c }).degraded) ?? `location ${i + 1}`
        out.set(b.place_id, { qualifier: q, titleName })
      })
      // One shortened name for the whole group, where the shortest shown name fits every member unchanged (not for
      // members whose name was already cut to keep their state).
      const shown = members.map((b) => titleParts(current(b)).name)
      if (new Set(shown).size > 1 && !members.some((b) => forced.has(b.place_id))) {
        const shared = shown.filter(Boolean).sort((a, b) => len(a) - len(b) || cmp(a, b))[0]
        const ok =
          shared &&
          members.every((b) => {
            const p = titleParts({ ...current(b), titleName: shared })
            return !p.degraded && p.name === shared
          })
        if (ok) for (const b of members) out.get(b.place_id).titleName = shared
      }
    }
  }
  // Guarantee: whatever still collides is told apart by the slug, unique within a city.
  for (const members of groupsOf()) for (const b of members) out.set(b.place_id, { ...out.get(b.place_id), qualifier: `(${slugOf(b)})` })
  return out
}

/** The meta description for one bar. has: { hours, events, menu } booleans. Always at most MAX_META units. */
export function describe(bar, has) {
  const name = stripTrailingPeriod(bar.name)
  const city = squash(bar.city)
  const state = squash(bar.state)
  const street = cleanStreet(bar.street)
  const lead = (n, withStreet) => `${n} is a kava bar ${withStreet && street ? `at ${street}, ${city}` : `in ${city}`}, ${state}.`
  const listOf = (parts) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0])
  const parts = []
  if (has.hours) parts.push('hours')
  if (has.events) parts.push('events')
  if (has.menu) parts.push('menu prices')
  const compare = bar.compare && bar.metro ? `how its shell price compares in ${squash(bar.metro)}` : null
  const fallback = bar.phone?.e164 ? 'Call, get directions and see nearby kava bars.' : 'Get directions and see nearby kava bars.'
  const tails = parts.length
    ? [
        compare ? `See ${listOf([...parts, compare])}, plus nearby kava bars.` : null,
        `See ${listOf(parts)}, plus nearby kava bars.`,
        `See ${listOf(parts)}.`,
      ]
    : [fallback]
  // Compare clause first to go, then the street, then "plus nearby", then the list, then the lead alone.
  const order = [
    [true, 0],
    [true, 1],
    [false, 0],
    [false, 1],
    [true, 2],
    [false, 2],
    [true, null],
    [false, null],
  ]
  for (const [withStreet, t] of order) {
    if (t != null && (t >= tails.length || tails[t] == null)) continue
    const text = t == null ? lead(name, withStreet) : `${lead(name, withStreet)} ${tails[t]}`
    if (len(text) <= MAX_META) return text
  }
  const budget = MAX_META - len(lead('', false))
  const short = cutWords(name, budget) || cutGraphemes(name, budget)
  return lead(short, false)
}

/** The first candidate within MAX_META; else the last one cut at a word boundary (then by grapheme), ending with ".". */
export function fitMeta(candidates) {
  for (const c of candidates) if (len(c) <= MAX_META) return c
  const last = candidates[candidates.length - 1]
  const cut = cutWords(last, MAX_META - 1) || cutGraphemes(last, MAX_META - 1)
  return cut.replace(/[.,;:]+$/, '') + '.'
}

/**
 * Title of a city hub: "Kava bars in {City}, {ST} | KavaCrawl"; over MAX_TITLE the state goes, then the city is cut at
 * a word boundary (then by grapheme). Always at most MAX_TITLE units.
 */
export function hubTitle(cityName, state) {
  const city = squash(cityName)
  const full = `Kava bars in ${city}, ${squash(state)}${BRAND}`
  if (len(full) <= MAX_TITLE) return full
  const noState = `Kava bars in ${city}${BRAND}`
  if (len(noState) <= MAX_TITLE) return noState
  const budget = MAX_TITLE - len('Kava bars in ') - len(BRAND)
  return `Kava bars in ${cutWords(city, budget) || cutGraphemes(city, budget)}${BRAND}`
}

/** The longest prefix of a slug cut at a hyphen with at most max units; '' if not even the first segment fits. */
function cutHyphens(slug, max) {
  let best = ''
  for (let i = slug.indexOf('-'); i > 0; i = slug.indexOf('-', i + 1)) {
    const c = slug.slice(0, i)
    if (len(c) <= max && len(c) > len(best)) best = c
  }
  return best
}

/**
 * Title of the noindex stub left at a removed URL ("/bars/tn/nashville/cava-ecyfwy/index.html" or a hub path):
 * "No longer listed: {slug} in {City}, {ST} | KavaCrawl", derived from the path only (so a rerun gives the same
 * title), unique per path while it fits; over the limit the state, then the city go, then the slug is cut at a hyphen
 * (then by grapheme). Only that last case can make two stubs share a title, and stubs are noindex.
 */
export function stubTitle(file) {
  const [, st, citySlug, slug] = String(file)
    .split('/')
    .filter((s) => s && s !== 'index.html')
  const words = (s) =>
    s
      .split('-')
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(' ')
  const ST = st ? st.toUpperCase() : ''
  const city = citySlug ? words(citySlug) : ''
  let labels
  if (slug) labels = [`${slug} in ${city}, ${ST}`, `${slug} in ${city}`, slug]
  else if (citySlug) labels = [`${city}, ${ST}`, city]
  else if (st) labels = [STATE_NAMES[ST] ?? ST]
  else labels = ['kava bars']
  const prefix = 'No longer listed: '
  for (const l of labels) if (len(prefix + l + BRAND) <= MAX_TITLE) return prefix + l + BRAND
  const budget = MAX_TITLE - len(prefix) - len(BRAND)
  const last = labels[labels.length - 1]
  return prefix + (cutHyphens(last, budget) || cutGraphemes(last, budget)) + BRAND
}
