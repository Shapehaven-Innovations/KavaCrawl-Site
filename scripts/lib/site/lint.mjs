// Page-head limits shared by the renderer (title.mjs), validate-site.mjs and the tests. One place for the numbers.
// Mirrors the SEO repo's scripts/lint_pages.py: lengths count UTF-16 code units (JavaScript's String.length, Python's
// utf-16-le byte length / 2), so an emoji counts 2 and a flag 4, the same as that linter; the title and the meta
// description are read from the <head> after comments, script, style and svg elements are stripped; entities are
// decoded and whitespace collapsed before measuring. Pure, no I/O.

export const MAX_TITLE = 60
export const MAX_META = 155

/** Length in UTF-16 code units (what String.length already is; named so the intent is explicit at the call sites). */
export const utf16Length = (s) => String(s ?? '').length

const NAMED = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  rsaquo: '›',
  lsaquo: '‹',
  laquo: '«',
  raquo: '»',
  copy: '©',
  reg: '®',
  trade: '™',
}

/**
 * Decodes numeric entities and the named ones our pages can emit: render.mjs escapeHtml's five (&amp; &lt; &gt; &quot;
 * &#39;) plus the typographic ones hubs.mjs/render.mjs write by hand. This targets our own markup; lint_pages.py
 * decodes the full HTML5 set, which only matters for entities we never emit.
 */
export function unescapeHtml(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, body) => {
    if (body[0] === '#') {
      const cp = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m
    }
    return Object.hasOwn(NAMED, body.toLowerCase()) ? NAMED[body.toLowerCase()] : m
  })
}

/** Entities decoded, whitespace runs collapsed to one space, trimmed (lint_pages.py _clean). */
export const cleanText = (s) => unescapeHtml(s).replace(/\s+/g, ' ').trim()

const STRIP_RE = /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>|<svg\b[\s\S]*?<\/svg\s*>/gi
const TITLE_RE = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i
// Quote-aware tag body: a ">" inside a quoted attribute value does not end the tag.
const TAG = `(?:[^>"']|"[^"]*"|'[^']*')*`
const META_RE = new RegExp(`<meta\\b${TAG}>`, 'gi')
const LINK_RE = new RegExp(`<link\\b${TAG}>`, 'gi')

function attrOf(tag, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  if (!m) return null
  return m[1] ?? m[2] ?? m[3] ?? null
}

/**
 * What the linter sees in one document's head: { title, description, canonical, noindex }.
 * title and description are cleaned text ('' when absent); canonical is whether a <link rel=...canonical...> exists;
 * noindex is whether a robots meta says noindex (used to exempt a page from the duplicate-title rule).
 */
export function headOf(html) {
  const text = String(html ?? '').replace(STRIP_RE, ' ')
  const head = text.split(/<\/head\s*>/i, 1)[0]
  const t = TITLE_RE.exec(head)
  const metas = head.match(META_RE) ?? []
  let description = null
  let noindex = false
  for (const tag of metas) {
    const name = (attrOf(tag, 'name') ?? '').toLowerCase()
    // The first description meta counts, as in lint_pages.py: an empty first one is "missing" even if a later one is set.
    if (name === 'description' && description == null) description = cleanText(attrOf(tag, 'content') ?? '')
    if (name === 'robots' && /\bnoindex\b/i.test(attrOf(tag, 'content') ?? '')) noindex = true
  }
  description ??= ''
  const canonical = (head.match(LINK_RE) ?? []).some((tag) => (attrOf(tag, 'rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'))
  return { title: t ? cleanText(t[1]) : '', description, canonical, noindex }
}

/**
 * Violations for one document, as [{ rule, detail }] with the same rule names as lint_pages.py:
 * title-missing, title-too-long, meta-missing, meta-too-long, canonical-missing.
 */
export function lintHtml(html) {
  const { title, description, canonical } = headOf(html)
  const out = []
  if (!title) out.push({ rule: 'title-missing', detail: 'no <title>' })
  else if (utf16Length(title) > MAX_TITLE) out.push({ rule: 'title-too-long', detail: `${utf16Length(title)} > ${MAX_TITLE}: ${title}` })
  if (!description) out.push({ rule: 'meta-missing', detail: 'no meta description' })
  else if (utf16Length(description) > MAX_META)
    out.push({ rule: 'meta-too-long', detail: `${utf16Length(description)} > ${MAX_META}: ${description.slice(0, 80)}...` })
  if (!canonical) out.push({ rule: 'canonical-missing', detail: 'no canonical link' })
  return out
}

/**
 * Lints a set of pages together: per-page rules plus duplicate titles among indexable pages (a noindex page is exempt
 * from the duplicate rule only). pages: [{ path, html }]. Returns sorted "path: rule: detail" strings.
 */
export function lintPages(pages) {
  const errors = []
  const byTitle = new Map()
  for (const { path, html } of pages) {
    for (const v of lintHtml(html)) errors.push(`${path}: ${v.rule}: ${v.detail}`)
    const { title, noindex } = headOf(html)
    if (title && !noindex) {
      if (!byTitle.has(title)) byTitle.set(title, [])
      byTitle.get(title).push(path)
    }
  }
  for (const [title, paths] of byTitle) {
    if (paths.length < 2) continue
    const sorted = [...paths].sort()
    for (const p of sorted) errors.push(`${p}: duplicate-title: "${title}" also on ${sorted.filter((q) => q !== p).join(', ')}`)
  }
  return errors.sort()
}
