import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { excludedIds } from '../scripts/lib/excluded.mjs'

test('excludedIds keeps string ids only', () => {
  assert.deepEqual([...excludedIds({ venues: [{ id: 'a' }, { id: '' }, {}, null, { id: 3 }] })], ['a'])
  assert.equal(excludedIds(null).size, 0)
})

test('no excluded venue is in mapdata/venues.json, and each has a name and a reason', async () => {
  const ex = JSON.parse(await readFile(new URL('../mapdata/excluded-venues.json', import.meta.url), 'utf8'))
  const have = new Set(JSON.parse(await readFile(new URL('../mapdata/venues.json', import.meta.url), 'utf8')).venues.map((v) => v.id))
  for (const v of ex.venues) {
    assert.ok(v.name && v.reason, v.id)
    assert.ok(!have.has(v.id), `${v.name} (${v.id}) is excluded but still in venues.json`)
  }
  assert.equal(new Set(ex.venues.map((v) => v.id)).size, ex.venues.length)
})
