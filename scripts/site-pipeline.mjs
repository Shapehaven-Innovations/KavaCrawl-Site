// Builds the bar pages (/bars/...), their hubs and the sitemaps from the curated list and D1.
// Usage:
//   node scripts/site-pipeline.mjs [--dry-run] [--rebuild-all] [--max-new-pages N] [--root dir]
//   node scripts/site-pipeline.mjs notify <changed-urls-file>      (IndexNow ping, after the deploy is live)
//
// - Reads mapdata/venues.json (the curated list), slugs.json and lastmod.json, runs the five read-only D1
//   queries (env CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, D1_DATABASE_ID) and joins them with buildBars.
// - Guards abort with nothing written: zero eligible bars, eligible below 80% of the previous run's count
//   (lastmod.json meta.eligible), or fewer than half of the curated bars present in D1.
// - A bar whose render throws is skipped and listed; more than 5% failing aborts. A failed bar that already
//   had a page keeps its old file and lastmod entry.
// - Admission (rollout) state lives in lastmod.json: files["/bars/.../index.html"].admitted === true.
//   Non-admitted bars are rendered noindex and left out of the sitemaps; hubs list indexable bars only and are noindex when they list none.
//   Indexable hubs go to sitemap-hubs.xml (second in the index); a leftover sitemap-hubs.xml is deleted when none is indexable.
// - Content gate (lib/site/content.mjs): a bar with no hours, no menu items, no current event and no shell price is
//   "thin": rendered noindex, out of the sitemaps, the hub counts and the IndexNow list, and marked
//   files[...].thin === true. A thin bar is never newly admitted (so it takes no slot of the daily cap); one already
//   admitted keeps its admission and flips back to indexable, without a slot, on the run that first sees data for it.
//   Valves (site-config.json contentGate), checked before anything is written: more than maxThinShare of the eligible
//   bars thin aborts the run; more than maxNoindexFlips previously indexable pages flipping to noindex in one run
//   aborts too. "Previously indexable" comes from lastmod.json (admitted, not thin) on a gated run (meta.thin set);
//   on the first gated run, which has no thin flags yet, an admitted page counts only if the page already on disk
//   is not thin (no thin layout, no noindex), so pages that were thin all along are not flips while a data outage
//   (a D1 table coming back empty) still trips the valve. When a valve trips for a real, permanent data change, raise
//   contentGate.maxNoindexFlips or maxThinShare in scripts/site-config.json for one run via a commit, then restore it.
// - A plain-text gate summary (indexable, held back, flipped either way, leads) goes to the log and, when
//   GITHUB_STEP_SUMMARY is set, to that file.
// - Removed pages get a noindex stub for 90 days (planWrites), then the file is deleted.
// - sitemap-pages.xml holds the non-bar URLs and is hand-maintained; the first run seeds it from the
//   old urlset in sitemap.xml. sitemap.xml becomes the index. Files are written only when their bytes change.
// - .site-changed-urls.txt (gitignored) lists the indexable URLs whose pages changed, for `notify`.
// - .site-retained.txt (gitignored) lists the pages kept from a previous run because their bar failed to render;
//   validate-site downgrades lint findings on those pages to warnings.
// - --dry-run writes nothing and prints the planned adds, changes and removals.
import { readFileSync, readdirSync, writeFileSync, appendFileSync, mkdirSync, rmSync } from 'node:fs'
import { join, dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { queryD1 } from './lib/site/d1.mjs'
import { SQL } from './lib/site/queries.mjs'
import { buildBars, curatedIds } from './lib/site/snapshot.mjs'
import { admit } from './lib/site/admit.mjs'
import { contentOf } from './lib/site/content.mjs'
import { renderBar, documentShell, escapeHtml as e } from './lib/site/render.mjs'
import { STATE_NAMES } from './lib/site/jsonld.mjs'
import { stubTitle } from './lib/site/title.mjs'
import { buildHubs } from './lib/site/hubs.mjs'
import { planWrites } from './lib/site/diff.mjs'
import { buildSitemaps } from './lib/site/sitemaps.mjs'
import { submitIndexNow } from './lib/site/indexnow.mjs'
import { checkTotals } from './lib/guard.mjs'

const CFG = JSON.parse(readFileSync(new URL('./site-config.json', import.meta.url), 'utf8'))
const CHANGED_URLS = '.site-changed-urls.txt'
// Pages kept from a previous run because their bar failed to render this run (gitignored, never committed): validate-site
// reports lint findings on them as warnings, so a stale page cannot block the gate.
const RETAINED_FILES = '.site-retained.txt'
const MAX_RENDER_FAIL = 0.05
const MIN_CURATED_IN_D1 = 0.5
const MAX_ELIGIBLE_DROP = 0.2
/** Paths listed per gate summary section before "and N more". */
const SUMMARY_LIST_MAX = 50

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const pct = (n, d) => (d ? `${Math.round((n / d) * 1000) / 10}%` : '0%')
const sortedObject = (o) =>
  Object.fromEntries(
    Object.keys(o)
      .sort(cmp)
      .map((k) => [k, o[k]]),
  )
const fileOf = (barPath) => `${barPath}index.html`
const urlOf = (file) => CFG.SITE_URL + file.replace(/index\.html$/, '')

function readText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}
function readJson(path) {
  const t = readText(path)
  return t == null ? null : JSON.parse(t)
}

const XML_UNESC = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" }
const unxml = (s) => s.trim().replace(/&(amp|lt|gt|quot|apos);/g, (m) => XML_UNESC[m])

/** [{loc, lastmod?}] from a <urlset>; null when the xml is not a urlset. */
function parseUrlset(xml) {
  if (!/<urlset[\s>]/.test(xml)) return null
  return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => {
    const loc = /<loc>([\s\S]*?)<\/loc>/.exec(m[1])
    const lastmod = /<lastmod>([\s\S]*?)<\/lastmod>/.exec(m[1])
    if (!loc) throw new Error('a <url> without <loc> in the pages sitemap')
    return lastmod ? { loc: unxml(loc[1]), lastmod: unxml(lastmod[1]) } : { loc: unxml(loc[1]) }
  })
}

/** Non-bar sitemap entries: sitemap-pages.xml, or on the first run the old urlset in sitemap.xml. */
function loadPagesEntries(root) {
  const pages = readText(join(root, 'sitemap-pages.xml'))
  if (pages != null) {
    const entries = parseUrlset(pages)
    if (!entries) throw new Error('sitemap-pages.xml is not a <urlset>')
    return entries
  }
  const old = readText(join(root, 'sitemap.xml'))
  if (old == null) return []
  const entries = parseUrlset(old)
  if (!entries) throw new Error('sitemap.xml is an index but sitemap-pages.xml is missing: the page URLs would be lost')
  return entries
}

/**
 * Noindex page left at a removed URL: a bar links to its state hub, a hub to the level above. The title names the
 * removed path (stubTitle), so two stubs do not share one; the h1 and description stay generic.
 */
function stubHtml(file, ctx) {
  const segs = file.split('/').filter(Boolean) // ['bars', st?, city?, slug?, 'index.html']
  const isBar = segs.length === 5
  const st = segs.length >= 4 ? segs[1] : null
  const href = st ? `/bars/${st}/` : '/bars/'
  const label = st ? `Kava bars in ${STATE_NAMES[st.toUpperCase()] ?? st.toUpperCase()}` : 'Kava bars by state'
  const text = isBar ? 'This bar is no longer listed' : 'This page is no longer listed'
  const body = `<main class="bar thin">
  <header class="bar-head">
    <h1>${e(text)}</h1>
    <p class="addr"><a href="${e(href)}">${e(label)}</a></p>
  </header>
  </main>`
  const description = `${text} on KavaCrawl. See ${label[0].toLowerCase()}${label.slice(1)}.`
  return documentShell(stubTitle(file), description, file.replace(/index\.html$/, ''), body, { ...ctx, indexable: false, afterFooter: '' })
}

/**
 * The content-gate summary as plain text lines, for the log and the step summary.
 * g: { indexable, probed, thin, share, flippedToNoindex, flippedBack, heldBackNew, heldBackAdmitted, leads, gatedBefore, maxNew, gate }.
 */
function gateSummaryLines(g) {
  const list = (paths) => {
    const shown = paths.slice(0, SUMMARY_LIST_MAX).map((p) => `    ${p}`)
    if (paths.length > SUMMARY_LIST_MAX) shown.push(`    and ${paths.length - SUMMARY_LIST_MAX} more`)
    return shown
  }
  const flipValve = `valve ${g.gate.maxNoindexFlips} per run${g.gatedBefore ? '' : '; first gated run: baseline is each page on disk'}`
  return [
    `content gate: ${g.indexable} indexable, ${g.thin} held back as thin (no hours, menu, current event or shell price), ${pct(g.thin, g.probed)} of ${g.probed} rendered (valve ${pct(g.gate.maxThinShare, 1)})`,
    `  flipped to noindex: ${g.flippedToNoindex.length} (${flipValve})`,
    ...list(g.flippedToNoindex),
    `  flipped back to indexable: ${g.flippedBack.length}`,
    ...list(g.flippedBack),
    `  held back, admitted earlier (keep their admission): ${g.heldBackAdmitted}`,
    `  held back, never admitted (take no slot of the daily cap of ${g.maxNew}): ${g.heldBackNew}`,
    `  leads among the held back: website ${g.leads.website}, phone ${g.leads.phone}, Index score ${g.leads.index}, past events only ${g.leads.pastEventsOnly}`,
  ]
}

/**
 * opts: { root, env, now (YYYY-MM-DD or ISO), dryRun, rebuildAll, maxNewPages, contentGate?, fetchFn?, log?, renderBarFn?, writeFileFn? }.
 * contentGate overrides site-config.json's { maxThinShare, maxNoindexFlips } (tests).
 * Returns the Summary; throws (with nothing written) when a guard refuses.
 */
export async function run(opts) {
  const {
    root,
    env,
    dryRun = false,
    rebuildAll = false,
    fetchFn = fetch,
    log = console.log,
    renderBarFn = renderBar,
    writeFileFn = writeFileSync,
  } = opts
  const today = String(opts.now).slice(0, 10)
  const maxNew = Number.isFinite(opts.maxNewPages) ? opts.maxNewPages : CFG.maxNewPages
  const gate = { ...CFG.contentGate, ...(opts.contentGate ?? {}) }
  for (const k of ['maxThinShare', 'maxNoindexFlips']) {
    if (!Number.isFinite(gate[k]) || gate[k] < 0) throw new Error(`contentGate.${k} must be a non-negative number (site-config.json)`)
  }
  const base = resolve(root)
  // Every read, write and delete goes through at(): a data-derived path that escapes the site root aborts the run.
  const at = (p) => {
    const full = resolve(base, String(p).replace(/^\/+/, ''))
    if (!full.startsWith(base + sep)) throw new Error(`path escapes the site root: ${p}`)
    return full
  }

  const venuesDoc = readJson(at('mapdata/venues.json'))
  if (!Array.isArray(venuesDoc?.venues)) throw new Error('mapdata/venues.json is missing or has no venues array')
  const slugs = readJson(at('slugs.json')) ?? {}
  const prevDoc = readJson(at('lastmod.json')) ?? {}
  const prevFiles = prevDoc.files ?? {}
  const prevEligible = prevDoc.meta?.eligible
  const footerFragment = readText(at('assets/footer.fragment.html'))
  if (footerFragment == null) throw new Error('assets/footer.fragment.html is missing')
  const pagesEntries = loadPagesEntries(root)
  const ctx = { siteUrl: CFG.SITE_URL, appStoreUrl: CFG.appStoreUrl, footerFragment }

  // D1: the five bulk selects.
  const input = {}
  let rowsRead = 0
  for (const key of Object.keys(SQL)) {
    const r = await queryD1(env, SQL[key], undefined, fetchFn)
    input[key] = r.rows
    rowsRead += r.rowsRead
  }

  const curated = curatedIds(venuesDoc)
  const inD1 = new Set((input.places ?? []).map((p) => p.place_id))
  const curatedInD1 = [...curated].filter((id) => inD1.has(id)).length
  const { bars, skipped, paths } = buildBars(input, curated, slugs, CFG, today)

  // Sanity guards: abort before anything is written.
  if (bars.length === 0) throw new Error(`0 eligible bars (curated ${curated.size}, in D1 ${curatedInD1}, rows read ${rowsRead})`)
  if (curatedInD1 < venuesDoc.venues.length * MIN_CURATED_IN_D1) {
    throw new Error(`only ${curatedInD1} curated bars found in D1, below half of the ${venuesDoc.venues.length} in mapdata/venues.json`)
  }
  const g = checkTotals(typeof prevEligible === 'number' ? prevEligible : null, bars.length, {
    maxDrop: MAX_ELIGIBLE_DROP,
    maxRise: Infinity,
  })
  if (!g.ok) throw new Error(`eligible ${g.reason}`)

  // Render probe: a bar that cannot render is skipped (its old page, if any, is kept as it is).
  const failed = []
  const fail = (b, err) =>
    failed.push({ place_id: b.place_id, reason: 'render-error', detail: err?.message ?? String(err), file: fileOf(b.path) })
  const tooMany = () => {
    if (failed.length / bars.length > MAX_RENDER_FAIL) {
      throw new Error(
        `${failed.length} of ${bars.length} bars failed to render (more than 5%): ${failed.map((f) => `${f.place_id} (${f.detail})`).join(', ')}`,
      )
    }
  }
  const probed = []
  const noindexHtml = new Map()
  for (const b of bars) {
    try {
      noindexHtml.set(b.place_id, renderBarFn(b, { ...ctx, indexable: false }))
      probed.push(b)
    } catch (err) {
      fail(b, err)
    }
  }
  tooMany()

  // Content gate: a probed bar with no hours, menu items, current event or shell price is thin (lib/site/content.mjs).
  const thin = new Set(probed.filter((b) => !contentOf(b, today).ok).map((b) => b.place_id))
  const prevOf = (b) => prevFiles[fileOf(b.path)]
  // lastmod.json meta.thin is written by every gated run. Without it (the first gated run) there are no thin flags, so
  // the page already on disk is the baseline: one with the thin layout or noindex was not indexable content before.
  // A missing or unreadable page is not counted as indexable either (no crash, no flip).
  const gatedBefore = typeof prevDoc.meta?.thin === 'number'
  const indexableOnDisk = (b) => {
    let html = null
    try {
      html = readText(at(fileOf(b.path)))
    } catch {
      html = null
    }
    return typeof html === 'string' && !/<main class="bar thin[" ]/.test(html) && !/<meta name="robots" content="noindex">/.test(html)
  }
  const wasIndexable = (b) => Boolean(prevOf(b)?.admitted) && !prevOf(b).thin && !prevOf(b).removedOn && (gatedBefore || indexableOnDisk(b))
  const wasThinAdmitted = (b) => Boolean(prevOf(b)?.admitted) && Boolean(prevOf(b).thin)
  const flippedToNoindex = probed
    .filter((b) => thin.has(b.place_id) && wasIndexable(b))
    .map((b) => fileOf(b.path))
    .sort(cmp)
  // Safety valves: abort with nothing written rather than de-index a large part of the site in one run.
  const unblock =
    'For a real, permanent data change, raise this value in scripts/site-config.json (contentGate) for one run via a commit, then restore it.'
  if (thin.size > probed.length * gate.maxThinShare) {
    throw new Error(
      `content gate would hold back ${thin.size} of ${probed.length} bars (${pct(thin.size, probed.length)}), above the ${pct(gate.maxThinShare, 1)} valve (contentGate.maxThinShare); is the hours, menu or events data missing? ${unblock}`,
    )
  }
  if (flippedToNoindex.length > gate.maxNoindexFlips) {
    throw new Error(
      `content gate would flip ${flippedToNoindex.length} indexable pages to noindex, above the ${gate.maxNoindexFlips} valve (contentGate.maxNoindexFlips): ${flippedToNoindex.slice(0, 10).join(', ')}${flippedToNoindex.length > 10 ? ', ...' : ''}. Is a D1 table (hours, prices, events) empty? ${unblock}`,
    )
  }

  // Admission. Fresh admissions come from rich bars only, so a thin bar takes no slot of the daily cap; a bar admitted
  // earlier keeps its admission while thin (rendered noindex) and is indexable again, without a slot, once it has data.
  const already = new Set(probed.filter((b) => prevOf(b)?.admitted).map((b) => b.place_id))
  const candidates = probed.filter((b) => already.has(b.place_id) || !thin.has(b.place_id))
  const admitted = admit(
    candidates.map((b) => ({ place_id: b.place_id, indexTotal: b.index?.total ?? null })),
    already,
    maxNew,
  )

  // Pages: bars (indexable only when admitted and not thin) and hubs (one per state/city of every rendered bar; indexable only when they list an indexable bar; indexable ones go to sitemap-hubs.xml).
  // The indexable render can fail too: that bar is skipped like a probe failure and loses its admission.
  const files = []
  const indexable = new Map()
  const ok = []
  for (const b of probed) {
    const live = admitted.has(b.place_id) && !thin.has(b.place_id)
    let html = noindexHtml.get(b.place_id)
    if (live) {
      try {
        html = renderBarFn(b, { ...ctx, indexable: true })
      } catch (err) {
        fail(b, err)
        admitted.delete(b.place_id)
        continue
      }
    }
    ok.push(b)
    files.push({ path: fileOf(b.path), html })
    indexable.set(fileOf(b.path), live)
  }
  tooMany()
  const newlyAdmitted = [...admitted].filter((id) => !already.has(id)).sort(cmp)
  const indexableIds = new Set(ok.filter((b) => indexable.get(fileOf(b.path))).map((b) => b.place_id))
  const hubFiles = buildHubs(ok, indexableIds, ctx)
  for (const h of hubFiles) {
    files.push({ path: h.path, html: h.html })
    indexable.set(h.path, h.indexable)
  }

  // Failed bars that already have a page keep their lastmod entry; planWrites must not see them as removed.
  const retained = {}
  const prevForPlan = { ...prevFiles }
  for (const f of failed) {
    if (prevFiles[f.file]) {
      retained[f.file] = prevFiles[f.file]
      delete prevForPlan[f.file]
    }
  }
  const plan = planWrites(files, prevForPlan, today, (p) => readText(at(p)))
  const writes = rebuildAll ? [...files].sort((a, b) => cmp(a.path, b.path)) : plan.writes
  const unchanged = rebuildAll ? [] : plan.unchanged

  const lastmodFiles = { ...plan.lastmod, ...retained }
  for (const b of ok) {
    if (admitted.has(b.place_id)) lastmodFiles[fileOf(b.path)].admitted = true
    if (thin.has(b.place_id)) lastmodFiles[fileOf(b.path)].thin = true
  }
  const lastmodDoc = { meta: { eligible: bars.length, thin: thin.size }, files: sortedObject(lastmodFiles) }

  const stubs = []
  for (const p of plan.removals) {
    const html = stubHtml(p, ctx)
    if (readText(at(p)) !== html) stubs.push({ path: p, html })
  }

  // Sitemap entries: admitted, not thin, not removed bars (a retained failed bar keeps its old page and entry).
  const entries = []
  for (const b of bars) {
    const file = fileOf(b.path)
    const entry = lastmodDoc.files[file]
    if (!entry?.admitted || entry.thin || entry.removedOn) continue
    entries.push({ loc: CFG.SITE_URL + b.path, lastmod: entry.lastmod, state: b.path.split('/')[2] })
  }
  // Hub entries: the indexable hubs of this run (directory URL, as the canonical), lastmod from planWrites.
  const hubEntries = hubFiles.filter((h) => h.indexable).map((h) => ({ loc: urlOf(h.path), lastmod: lastmodDoc.files[h.path]?.lastmod }))
  const sitemaps = buildSitemaps(entries, pagesEntries, CFG.SITE_URL, hubEntries)
  const keep = new Set(sitemaps.map((s) => s.path))
  // Generated children no longer referenced by the index (sitemap-pages.xml is hand-maintained and always kept).
  const staleSitemaps = readdirSync(root)
    .filter((n) => /^sitemap-(bars-[a-z0-9-]+|hubs(-\d+)?)\.xml$/.test(n) && !keep.has(n))
    .sort(cmp)

  // Containment check for every path a write or delete will touch, before anything is written.
  for (const p of [...writes.map((w) => w.path), ...plan.removals, ...plan.expiredStubs, ...staleSitemaps, ...sitemaps.map((x) => x.path)])
    at(p)

  const changedUrls = writes
    .filter((w) => indexable.get(w.path))
    .map((w) => urlOf(w.path))
    .sort(cmp)

  const skippedAll = [...skipped, ...failed].sort((a, b) => cmp(a.place_id, b.place_id))
  const skippedCounts = {}
  for (const s of skippedAll) skippedCounts[s.reason] = (skippedCounts[s.reason] ?? 0) + 1

  // Content gate summary (ok bars: a failed bar keeps its old page and is not a flip).
  const thinOk = ok.filter((b) => thin.has(b.place_id))
  const flippedBack = ok
    .filter((b) => wasThinAdmitted(b) && indexable.get(fileOf(b.path)))
    .map((b) => fileOf(b.path))
    .sort(cmp)
  const leads = {
    website: thinOk.filter((b) => b.website).length,
    phone: thinOk.filter((b) => b.phone?.e164).length,
    index: thinOk.filter((b) => b.index).length,
    pastEventsOnly: thinOk.filter((b) => Array.isArray(b.events) && b.events.length > 0).length,
  }
  const gateInfo = {
    indexable: indexableIds.size,
    probed: probed.length,
    thin: thin.size,
    flippedToNoindex,
    flippedBack,
    heldBackAdmitted: thinOk.filter((b) => admitted.has(b.place_id)).length,
    heldBackNew: thinOk.filter((b) => !admitted.has(b.place_id)).length,
    leads,
    gatedBefore,
    maxNew,
    gate,
  }
  const gateLines = gateSummaryLines(gateInfo)

  const summary = {
    eligible: bars.length,
    skipped: sortedObject(skippedCounts),
    skippedIds: skippedAll.map((s) => s.place_id),
    newlyAdmitted,
    indexable: indexableIds.size,
    thin: thin.size,
    heldBackNew: gateInfo.heldBackNew,
    flippedToNoindex,
    flippedBack,
    thinLeads: leads,
    written: writes.length,
    unchanged: unchanged.length,
    removed: plan.removals.length,
    rowsRead,
    changedUrls,
  }

  log(`site build ${today}${dryRun ? ' (dry run: nothing written)' : ''}`)
  log(`eligible: ${summary.eligible} of ${curated.size} curated (${curatedInD1} in D1)`)
  log(
    `skipped: ${skippedAll.length}${
      skippedAll.length
        ? ` (${Object.entries(summary.skipped)
            .map(([r, n]) => `${r} ${n}`)
            .join(', ')})`
        : ''
    }`,
  )
  for (const s of skippedAll) log(`  ${s.place_id} (${s.reason}${s.detail ? `: ${s.detail}` : ''})`)
  log(`admitted: ${admitted.size} (${newlyAdmitted.length} new${newlyAdmitted.length ? `: ${newlyAdmitted.join(', ')}` : ''})`)
  for (const line of gateLines) log(line)
  log(
    `pages: ${summary.written} written, ${summary.unchanged} unchanged, ${summary.removed} removed${plan.expiredStubs.length ? `, ${plan.expiredStubs.length} expired stubs deleted` : ''}`,
  )
  log(`rows read: ${rowsRead}`)

  // The same gate lines for the Actions run summary, when there is one. Plain text; never fails the run.
  const stepSummary = () => {
    const file = env?.GITHUB_STEP_SUMMARY
    if (typeof file !== 'string' || !file) return
    const text = [
      `## Site build ${today}${dryRun ? ' (dry run)' : ''}`,
      '',
      '```',
      `eligible: ${summary.eligible}, admitted: ${admitted.size} (${newlyAdmitted.length} new)`,
      ...gateLines,
      `pages: ${summary.written} written, ${summary.unchanged} unchanged, ${summary.removed} removed`,
      '```',
      '',
    ].join('\n')
    try {
      appendFileSync(file, text)
    } catch (err) {
      log(`step summary not written (${err.message})`)
    }
  }

  if (dryRun) {
    for (const w of writes) log(`${prevFiles[w.path] ? 'change' : 'add'} ${w.path}`)
    for (const p of plan.removals) log(`remove ${p} (stub)`)
    for (const p of plan.expiredStubs) log(`delete ${p} (expired stub)`)
    for (const n of staleSitemaps) log(`delete ${n}`)
    stepSummary()
    return summary
  }

  const writeIfChanged = (p, text) => {
    if (readText(at(p)) === text) return
    mkdirSync(dirname(at(p)), { recursive: true })
    writeFileFn(at(p), text)
  }
  for (const w of writes) {
    mkdirSync(dirname(at(w.path)), { recursive: true })
    writeFileFn(at(w.path), w.html)
  }
  for (const s of stubs) writeIfChanged(s.path, s.html)
  for (const p of plan.expiredStubs) rmSync(at(p), { force: true })
  writeIfChanged('slugs.json', JSON.stringify(sortedObject(paths), null, 2) + '\n')
  writeIfChanged('lastmod.json', JSON.stringify(lastmodDoc, null, 2) + '\n')
  // sitemap.xml goes last: on the first run it still holds the only copy of the page URLs (until
  // sitemap-pages.xml exists), and the index should name only children that are already on disk.
  for (const s of sitemaps) if (s.path !== 'sitemap.xml') writeIfChanged(s.path, s.xml)
  writeIfChanged('sitemap.xml', sitemaps.find((s) => s.path === 'sitemap.xml').xml)
  for (const n of staleSitemaps) rmSync(at(n), { force: true })
  writeIfChanged(CHANGED_URLS, changedUrls.map((u) => u + '\n').join(''))
  writeIfChanged(
    RETAINED_FILES,
    Object.keys(retained)
      .sort(cmp)
      .map((p) => p + '\n')
      .join(''),
  )
  stepSummary()
  return summary
}

/** The IndexNow key: env INDEXNOW_KEY, else the {32 hex}.txt file at the site root whose content is its name. */
function findKey(root, env) {
  if (env?.INDEXNOW_KEY) return env.INDEXNOW_KEY
  for (const n of readdirSync(root).sort(cmp)) {
    const m = /^([0-9a-f]{32})\.txt$/i.exec(n)
    if (m && readText(join(root, n))?.trim() === m[1]) return m[1]
  }
  return null
}

async function notify(file, { root, env, fetchFn, log }) {
  if (!file) throw new Error('notify needs the changed-urls file')
  const urls = (readText(resolve(file)) ?? '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!urls.length) {
    log('notify: no changed urls, nothing sent')
    return 0
  }
  const key = findKey(root, env)
  if (!key) throw new Error('no IndexNow key (INDEXNOW_KEY or a {key}.txt at the site root)')
  const r = await submitIndexNow(new URL(CFG.SITE_URL).host, key, urls, fetchFn)
  log(`notify: ${r.ok ? 'ok' : 'failed'}, HTTP ${r.status}, ${r.submitted} of ${urls.length} urls submitted`)
  return r.ok ? 0 : 1
}

/** CLI. deps (for tests): { root, env, fetchFn, log, now }. Returns the exit code. */
export async function main(argv = process.argv.slice(2), deps = {}) {
  const log = deps.log ?? console.log
  const fetchFn = deps.fetchFn ?? fetch
  const env = deps.env ?? process.env
  let root = deps.root ?? fileURLToPath(new URL('..', import.meta.url))
  try {
    if (argv[0] === 'notify') return await notify(argv[1], { root, env, fetchFn, log })
    const o = { dryRun: false, rebuildAll: false, maxNewPages: CFG.maxNewPages }
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]
      if (a === '--dry-run') o.dryRun = true
      else if (a === '--rebuild-all') o.rebuildAll = true
      else if (a === '--max-new-pages') {
        const v = argv[++i]
        if (!/^\d+$/.test(v ?? '')) throw new Error('--max-new-pages needs a whole number')
        o.maxNewPages = Number(v)
      } else if (a === '--root') {
        if (!argv[i + 1]) throw new Error('--root needs a value')
        root = resolve(argv[++i])
      } else throw new Error(`unknown argument ${a}`)
    }
    await run({ ...o, root, env, fetchFn, log, now: deps.now ?? new Date().toISOString().slice(0, 10) })
    return 0
  } catch (err) {
    log(`refused: ${err.message}`)
    return 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => {
    process.exitCode = code
  })
}
