// Place ids listed in mapdata/excluded-venues.json: venues build-data.mjs leaves out of mapdata/venues.json.
export function excludedIds(doc) {
  return new Set((doc?.venues ?? []).map((v) => v?.id).filter((id) => typeof id === 'string' && id))
}
