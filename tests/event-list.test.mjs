import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildEventList } from '../scripts/lib/event-list.mjs'
import { loadRules } from '../scripts/lib/event-types.mjs'

const rules = loadRules(fileURLToPath(new URL('../scripts/event-rules.json', import.meta.url)))
const index = new Map([['a', { st: 'FL', city: 'Tampa' }]])
const build = (rows) => buildEventList(rows, index, rules, '2026-12-31T05:00:00Z').events
const weekly = { place_id: 'a', title: 'Trivia Night', day_of_week: 2, start_time: '19:00', end_time: '21:00', is_recurring: 1 }

test('a weekly event keeps its type and times and has no dates', () => {
  assert.deepEqual(build([weekly]), [{ id: 'a', title: 'Trivia Night', type: 'Trivia', day: 2, start: '19:00', end: '21:00' }])
})

test('a one-time event keeps its date and is dropped once it is over', () => {
  const once = { ...weekly, is_recurring: 0, start_date: '2026-12-31', end_date: null }
  assert.deepEqual([build([once])[0].from, build([once])[0].to, build([once])[0].once], ['2026-12-31', '2026-12-31', true])
  assert.deepEqual(build([{ ...once, start_date: '2026-12-30' }]), [])
  assert.deepEqual(build([{ ...once, start_date: null }]), [])
})

test('repeats, bare listings, unknown bars and rows with a bad day or start time are left out', () => {
  const rows = [
    weekly,
    { ...weekly, title: 'trivia night ' },
    { ...weekly, title: 'Weekly schedule' },
    { ...weekly, place_id: 'b' },
    { ...weekly, title: 'X', day_of_week: 7 },
    { ...weekly, title: 'Y', start_time: 'late' },
  ]
  assert.equal(build(rows).length, 1)
})

test('the app association file names the app and only single-bar pages', () => {
  const json = JSON.parse(readFileSync(new URL('../.well-known/apple-app-site-association', import.meta.url), 'utf8'))
  const [detail] = json.applinks.details
  assert.deepEqual(detail.appIDs, ['P9Z5QB8965.org.ShapehavenInnovations.KavaCrawl'])
  assert.deepEqual(
    detail.components.map((c) => c['/']),
    ['/bars/?*/?*/?*'],
  )
})
