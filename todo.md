# Backlog

- Data collection workflow for the thin pages: a scheduled workflow that looks at each held-back bar (noindex: no
  hours, menu or events) and gathers real data so it can pass the content gate, for example the venue's own site or
  public listing for hours and menu, and the KavaCrawl D1 fields not yet used. Output goes to a reviewed data file or
  PR (never straight into live pages), with the source named per field, so the gate re-admits a page only when it has
  verified content. Design questions for later: which sources are allowed (terms of service), who reviews, how often
  it re-checks, and whether the SEO cloud routine or a separate job does it. The daily pipeline summary (run log and
  the Actions step summary) lists the held-back pages and what they lack; the gate itself is
  scripts/lib/site/content.mjs and the thresholds are `contentGate` in scripts/site-config.json.
