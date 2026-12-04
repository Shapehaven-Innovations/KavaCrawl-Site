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
2. Decided 4 Dec 2026: the 9 clearly non-kava businesses (smoke shops, hookah lounges, botanicals) and the extra
   locations of repeated names (Kratom Kava Bar kept 1 of 4, Nectar Lab Kava Bar 1 of 3, Kava Works 1 of 2) are
   dropped. They are listed in `mapdata/excluded-venues.json`, which `scripts/build-data.mjs` honours, so the daily
   refresh does not bring them back. 15 venues removed, 80 held-back pages left. Still on the site: 17 hybrids that
   call themselves a kava bar and also sell vape, hookah or kratom.
   Correction, same day: The Berm Botanicals (Merritt Island) and Southeast Botanicals (Largo) are real kava sellers
   (confirmed by the owner) and were put back, so 13 venues are excluded and 82 pages are held back.
3. Next week: the owner's rule is that smoke shops and hookah bars are usually good to dump. Of the hybrids still on
   the site, these eight fit it and are the candidates to add to `mapdata/excluded-venues.json`: Vaperior Smoke Shop &
   Kava Bar (Davenport FL), Xpress Smoke Shop & Kava Bar (Wesley Chapel FL), Sun Flare Smoke and Kava Bar (Largo FL),
   Johnny's Kava Bar & Hookah Lounge (St. Petersburg FL), Kayf Kava Bar and Hookah Lounge (North Miami Beach FL),
   Aladdin Cafe Hookah & Kava Bar (Roseville CA), Exotic Smoke Shop Hookah Lounge and Kava Bar (Clearwater FL),
   umKAVA X VAPERIOR SMOKESHOP (Lakeland FL). Vape-only and kratom hybrids stay unless told otherwise.
4. Open: menus for the remaining chains are manual (`manual_menus/`), by a reviewer, with the source named.
