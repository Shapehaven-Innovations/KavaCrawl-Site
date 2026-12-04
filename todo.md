# Backlog

- Data collection workflow for the thin pages: a scheduled workflow that looks at each held-back bar (noindex: no
  hours, menu or events) and gathers real data so it can pass the content gate, for example the venue's own site or
  public listing for hours and menu, and the KavaCrawl D1 fields not yet used. Output goes to a reviewed data file or
  PR (never straight into live pages), with the source named per field, so the gate re-admits a page only when it has
  verified content. Design questions for later: which sources are allowed (terms of service), who reviews, how often
  it re-checks, and whether the SEO cloud routine or a separate job does it. The daily pipeline summary (run log and
  the Actions step summary) lists the held-back pages and what they lack; the gate itself is
  scripts/lib/site/content.mjs and the thresholds are `contentGate` in scripts/site-config.json.

## Thin pages: what was found (4 Dec 2026)

Cross-checked the 95 held-back bar pages (2 removed-bar stubs not counted) against the KavaCrawl `menu_pipeline`
data (venues.json, facts.json, extract/, manual_menus/, needs_review/):

- All 95 are in the pipeline's venue list, so none is missing from it. Only **10 have a website** and only **6 a menu
  link**; the other 85 have no website on file, so there is nothing for a collector to read.
- The 10 with a website are mostly vape, smoke and kratom shops where kava is a side line (Pharmaca/"Kratom Kava Bar",
  Tampa Vapor, Vaperior, The Herb Bar, and so on). The 6 with facts hold only a timezone: no hours, menu or events
  were extracted. Nothing in the pipeline's data could lift any of them over the gate today.
- **26 of 95 look like non-kava businesses by name** (smoke shops, hookah lounges, vape, botanicals). Three names repeat
  across several locations (Kratom Kava Bar x4, Nectar Lab Kava Bar x3, Kava Works x2).
- The remaining 69 are kava bars or cafes with no website on file.

Decisions needed before any collector is worth building:

1. Hours for the 85 with no website can only come from Google Places (the source D1 already uses), refreshed for these
   place ids; that costs API quota, so confirm it is wanted. Menus for them have no automated source: they would be
   manual (`manual_menus/`), by a reviewer, with the source named.
2. Whether the 26 non-kava-sounding businesses should be on the site at all. Dropping them from `mapdata/venues.json`
   removes them from the sitemap and the counts; keeping them leaves them thin and noindex indefinitely.
3. Whether the repeated-name chains should share one reviewed menu per business (the pipeline already has a
   `shared_menu` field for this).
