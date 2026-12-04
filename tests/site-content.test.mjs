// The content gate (scripts/lib/site/content.mjs): what a bar page needs to be indexable.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { contentOf, isThin, currentEvents } from '../scripts/lib/site/content.mjs'
import { buildBars, curatedIds } from '../scripts/lib/site/snapshot.mjs'
import { renderBar } from '../scripts/lib/site/render.mjs'

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/site/${name}`, import.meta.url), 'utf8'))
const cfg = JSON.parse(readFileSync(new URL('../scripts/site-config.json', import.meta.url), 'utf8'))
const footerFragment = readFileSync(new URL('../assets/footer.fragment.html', import.meta.url), 'utf8')
const NOW = '2026-10-28'
const { bars } = buildBars(fixture('gate-d1.json'), curatedIds(fixture('gate-venues.json')), {}, cfg, NOW)
const by = (id) => bars.find((b) => b.place_id === id)
const hours = [{ day: 1, open: '10:00', close: '22:00' }]
const weekly = {
  title: 'Trivia',
  day_of_week: 1,
  start_time: '19:00',
  end_time: null,
  is_recurring: true,
  start_date: null,
  end_date: null,
}

test('gate fixture: one bar per way of passing, one with only a past one-off, one with nothing', () => {
  assert.equal(bars.length, 6)
  const rich = contentOf(by('ChIJGateRich001'), NOW)
  assert.deepEqual(rich, { ok: true, has: { hours: true, menu: true, events: true, shell: true }, missing: [] })
  assert.deepEqual(contentOf(by('ChIJGateHour002'), NOW).has, { hours: true, menu: false, events: false, shell: false })
  assert.deepEqual(contentOf(by('ChIJGateMenu003'), NOW).has, { hours: false, menu: true, events: false, shell: true })
  assert.deepEqual(contentOf(by('ChIJGateEvnt004'), NOW).has, { hours: false, menu: false, events: true, shell: false })
  // The one-off on 2026-10-24 is still in bar.events (snapshot keeps a week of grace) but is over: no current content.
  const past = by('ChIJGatePast005')
  assert.equal(past.events.length, 1)
  assert.deepEqual(contentOf(past, NOW), {
    ok: false,
    has: { hours: false, menu: false, events: false, shell: false },
    missing: ['hours', 'menu', 'events', 'shell'],
  })
  assert.equal(isThin(by('ChIJGateBare006'), NOW), true)
  assert.deepEqual(
    bars.filter((b) => isThin(b, NOW)).map((b) => b.place_id),
    ['ChIJGateBare006', 'ChIJGatePast005'],
  )
})

test('any one field alone passes the gate', () => {
  assert.equal(contentOf({ hours }, NOW).ok, true)
  assert.equal(contentOf({ menu: { items: [{ name: 'Shell', price: 5 }] } }, NOW).ok, true)
  assert.equal(contentOf({ events: [weekly] }, NOW).ok, true)
  assert.equal(contentOf({ shell: 5 }, NOW).ok, true)
  assert.deepEqual(contentOf({ shell: 5 }, NOW).missing, ['hours', 'menu', 'events'])
})

test('nothing, empty lists and malformed values fail the gate', () => {
  for (const bar of [
    {},
    null,
    undefined,
    { hours: [], menu: { items: [] }, events: [], shell: null },
    { hours: null, menu: null, events: null, shell: NaN },
    { hours: 'Mon 10-22', menu: { items: 'x' }, events: {}, shell: '5' },
  ]) {
    const r = contentOf(bar, NOW)
    assert.equal(r.ok, false, JSON.stringify(bar))
    assert.deepEqual(r.missing, ['hours', 'menu', 'events', 'shell'])
    assert.equal(isThin(bar, NOW), true)
  }
})

test('current events: weekly ones count; one-offs count until their end (else start) date has passed; undated ones count', () => {
  const one = (start_date, end_date) => ({ ...weekly, is_recurring: false, start_date, end_date })
  assert.equal(currentEvents([weekly], NOW).length, 1)
  assert.equal(currentEvents([{ ...weekly, day_of_week: null }], NOW).length, 0, 'a weekly event needs a weekday')
  assert.equal(currentEvents([{ ...weekly, day_of_week: 7 }], NOW).length, 0)
  assert.equal(currentEvents([{ ...weekly, end_date: '2026-10-27' }], NOW).length, 0, 'a weekly series that ended yesterday is over')
  assert.equal(currentEvents([{ ...weekly, end_date: '2026-10-28' }], NOW).length, 1, 'a series ending today still counts')
  assert.equal(currentEvents([{ ...weekly, start_date: '2025-01-01', end_date: '2027-01-01' }], NOW).length, 1)
  assert.equal(contentOf({ events: [{ ...weekly, end_date: '2026-01-31' }] }, NOW).ok, false, 'an ended series is not content')
  assert.equal(currentEvents([one('2026-10-30', null)], NOW).length, 1, 'upcoming')
  assert.equal(currentEvents([one('2026-10-28', '2026-10-28')], NOW).length, 1, 'today counts')
  assert.equal(currentEvents([one('2026-10-27', '2026-10-27')], NOW).length, 0, 'yesterday does not')
  assert.equal(currentEvents([one('2026-10-20', '2026-10-30')], NOW).length, 1, 'a run that ends later counts')
  assert.equal(currentEvents([one(null, null)], NOW).length, 1, 'undated one-offs are shown, so they count')
  assert.equal(currentEvents([one('2026-10-27T20:00:00Z', null)], NOW).length, 0, 'ISO timestamps compare by their date')
  assert.equal(currentEvents([null, 'x', 5], NOW).length, 0)
  assert.equal(currentEvents(null, NOW).length, 0)
  // ISO `today` values are read as their date.
  assert.equal(currentEvents([one('2026-10-28', null)], '2026-10-28T11:00:00.000Z').length, 1)
  assert.equal(contentOf({ events: [one('2026-10-27', null)] }, NOW).ok, false)
})

test('a page that passes the gate never has the thin layout; one that fails may still have panels', () => {
  const ctx = { siteUrl: cfg.SITE_URL, appStoreUrl: cfg.appStoreUrl, footerFragment, indexable: true }
  for (const b of bars) {
    const html = renderBar(b, ctx)
    const thinLayout = /<main class="bar thin[" ]/.test(html)
    if (contentOf(b, NOW).ok) assert.equal(thinLayout, false, b.place_id)
  }
  // The past-one-off bar renders its events panel (the client hides the past date) but still fails the gate; the bare
  // bar has only an Index score, so it renders the compare panel and fails the gate too (a score is not content).
  assert.match(renderBar(by('ChIJGatePast005'), ctx), /id="events-h"/)
  const bare = by('ChIJGateBare006')
  assert.ok(bare.index)
  assert.match(renderBar(bare, ctx), /id="compare-h"/)
  assert.doesNotMatch(renderBar(bare, ctx), /<main class="bar thin/)
  assert.match(renderBar({ ...bare, index: null }, ctx), /<main class="bar thin/)
  assert.equal(isThin({ ...bare, index: null }, NOW), true)
})

test('pure: the same answer twice, and the bar is not mutated', () => {
  const bar = { hours: null, menu: { items: [] }, events: [{ ...weekly }], shell: null }
  const copy = JSON.parse(JSON.stringify(bar))
  assert.deepEqual(contentOf(bar, NOW), contentOf(bar, NOW))
  assert.deepEqual(bar, copy)
})
