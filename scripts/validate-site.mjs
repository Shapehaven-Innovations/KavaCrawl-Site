// Validates the generated pages under bars/ (bar pages and hubs) and the sitemaps. No dependencies: regex scanning of
// our own markup. Head rules come from lib/site/lint.mjs (the renderer's own limits): title present and at most
// MAX_TITLE UTF-16 units, meta description present and at most MAX_META, canonical present, and no two indexable pages
// with the same title (noindex pages are exempt from the duplicate rule only). Content gate rules: an indexable bar
// page must not be thin (render.mjs marks a page with no hours, events, menu or compare panel `<main class="bar thin`;
// the gate in lib/site/content.mjs never lets such a page be indexable), every indexable page under bars/ must be in a
// sitemap, no noindex page may be in one, and every sitemap URL under /bars/ must have a file. Every finding is a hard
// error, except on pages the pipeline kept from a previous run because their bar failed to render (listed in
// .site-retained.txt, written by site-pipeline.mjs, gitignored): findings on those, and duplicates involving them, are
// warnings, so one stale page cannot block the daily run.
// Usage: node scripts/validate-site.mjs [root]   (default root = repo root; prints the first MAX_PRINT errors; exits 1 on errors)
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lintPages } from './lib/site/lint.mjs'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const MAX_PRINT = 50
const RETAINED_FILES = '.site-retained.txt'

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}
const unesc = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
const locs = (xml) => [...xml.matchAll(/<loc>([\s\S]*?)<\/loc>/g)].map((m) => unesc(m[1].trim()))
const attr = (tag, name) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag)
  return m ? unesc(m[2] ?? m[3]) : null
}

/** Returns { ok, errors, warnings }: ok is errors.length === 0; warnings are lint findings on retained (stale) pages. */
export function validateSite(root) {
  const errors = []
  const warnings = []
  const cfg = JSON.parse(readFileSync(join(REPO, 'scripts', 'site-config.json'), 'utf8'))
  const site = String(cfg.SITE_URL).replace(/\/+$/, '')
  const rel = (p) => relative(root, p).split(sep).join('/')
  const isFile = (r) => existsSync(join(root, r)) && statSync(join(root, r)).isFile()
  const pathToFile = (p) => p.replace(/^\//, '') + (p.endsWith('/') ? 'index.html' : '')

  // Pages kept from a previous run (their bar failed to render this run): findings on them are warnings.
  const retained = new Set(
    (isFile(RETAINED_FILES) ? readFileSync(join(root, RETAINED_FILES), 'utf8') : '')
      .split('\n')
      .map((s) => s.trim().replace(/^\//, ''))
      .filter(Boolean),
  )

  const noindex = new Set() // url paths ('/bars/.../') of pages with noindex
  const indexablePages = new Map() // url path -> file, for pages without noindex (must each be in a sitemap)
  const files = walk(join(root, 'bars'))
    .filter((f) => f.endsWith('.html'))
    .sort()
  const pages = []
  for (const f of files) {
    const r = rel(f)
    const html = readFileSync(f, 'utf8')
    pages.push({ path: r, html })
    const err = (m) => errors.push(`${r}: ${m}`)
    const soft = (m) => (retained.has(r) ? warnings : errors).push(`${r}: ${m}`)
    const body = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    const h1s = (body.match(/<h1[\s>]/gi) || []).length
    if (h1s !== 1) err(`expected exactly one h1, found ${h1s}`)
    const isNoindex = [...html.matchAll(/<meta\b[^>]*>/gi)].some(
      (m) => attr(m[0], 'name') === 'robots' && /noindex/i.test(attr(m[0], 'content') || ''),
    )
    const urlPath = '/' + r.replace(/index\.html$/, '')
    if (isNoindex) noindex.add(urlPath)
    else indexablePages.set(urlPath, r)
    // Content gate: a bar page (bars/{st}/{city}/{slug}/index.html) laid out as thin has no hours, events or menu.
    if (!isNoindex && r.split('/').length === 5 && /<main class="bar thin[" ]/.test(body))
      soft('indexable page is thin: no hours, events or menu (content gate)')
    // Presence of the canonical is a lint rule (below); here it must also be this page's own URL.
    const canon = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => attr(t, 'rel') === 'canonical')
    if (canon && attr(canon, 'href') !== site + urlPath) err(`canonical ${attr(canon, 'href')} should be ${site + urlPath}`)
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const src = attr(m[1], 'src')
      if (src && /^(https?:)?\/\//i.test(src)) err(`external script ${src}`)
      if (attr(m[1], 'type') === 'application/ld+json') {
        try {
          JSON.parse(m[2])
        } catch (x) {
          err(`invalid JSON-LD (${x.message})`)
        }
      }
    }
    for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
      const href = attr(m[0], 'href')
      if (!href || !href.startsWith('/bars/')) continue
      const p = href.split(/[?#]/)[0]
      if (!isFile(pathToFile(p))) err(`broken internal link ${href}`)
    }
  }
  // Title / meta description / canonical limits and duplicate titles, same rules as the renderer (lib/site/lint.mjs).
  // Errors are the findings over the fresh pages alone (a duplicate among fresh pages stays an error even when a
  // retained page shares the title too). Findings that only appear once the retained pages are counted in, on a
  // retained page or on a fresh page with no error of the same rule already, are warnings.
  const hard = lintPages(pages.filter((p) => !retained.has(p.path)))
  errors.push(...hard)
  const ruleKey = (m) => m.replace(/^(.*?: [a-z-]+): .*$/s, '$1') // "path: rule" (paths under bars/ carry no ": ")
  const hardKeys = new Set(hard.map(ruleKey))
  if (retained.size) for (const m of lintPages(pages)) if (!hardKeys.has(ruleKey(m))) warnings.push(m)

  // Sitemaps: every /bars/ URL listed has a file and is not noindex; every indexable page under bars/ is listed.
  if (!isFile('sitemap.xml')) errors.push('sitemap.xml: missing')
  else {
    const listed = new Set() // url paths under /bars/ found in any child sitemap
    const idx = readFileSync(join(root, 'sitemap.xml'), 'utf8')
    if (!/<sitemapindex\b/.test(idx)) errors.push('sitemap.xml: not a sitemapindex')
    for (const loc of locs(idx)) {
      if (!loc.startsWith(site + '/')) {
        errors.push(`sitemap.xml: child ${loc} is not under ${site}/`)
        continue
      }
      const child = loc.slice(site.length + 1)
      if (!isFile(child)) {
        errors.push(`sitemap.xml: child sitemap ${child} does not exist`)
        continue
      }
      const xml = readFileSync(join(root, child), 'utf8')
      if (!/<urlset\b/.test(xml)) errors.push(`${child}: not a urlset`)
      for (const u of locs(xml)) {
        if (!u.startsWith(site + '/')) {
          errors.push(`${child}: url ${u} is not under ${site}/`)
          continue
        }
        const p = u.slice(site.length)
        if (!p.startsWith('/bars/')) continue // home, guides: live outside bars/
        listed.add(p)
        if (noindex.has(p)) errors.push(`${child}: noindex page ${p} listed in sitemap`)
        if (!isFile(pathToFile(p))) errors.push(`${child}: url ${u} has no file`)
      }
    }
    for (const [p, r] of indexablePages) {
      if (!listed.has(p)) (retained.has(r) ? warnings : errors).push(`${r}: indexable page is in no sitemap`)
    }
  }

  errors.sort()
  warnings.sort()
  return { ok: errors.length === 0, errors, warnings }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { ok, errors, warnings } = validateSite(process.argv[2] || REPO)
  for (const m of warnings.slice(0, MAX_PRINT)) console.log(`warning (retained page): ${m}`)
  if (warnings.length > MAX_PRINT) console.log(`... ${warnings.length - MAX_PRINT} more warnings`)
  for (const m of errors.slice(0, MAX_PRINT)) console.log(m)
  if (errors.length > MAX_PRINT) console.log(`... ${errors.length - MAX_PRINT} more`)
  if (!ok) {
    console.log(`site invalid: ${errors.length} error(s)`)
    process.exit(1)
  }
  console.log('site ok')
}
