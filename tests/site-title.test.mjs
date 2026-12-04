// Title / meta description rules (scripts/lib/site/title.mjs) and the shared lint helper (scripts/lib/site/lint.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_TITLE, MAX_META, utf16Length, unescapeHtml, cleanText, headOf, lintHtml, lintPages } from '../scripts/lib/site/lint.mjs'
import {
  NAME_MIN,
  trimTail,
  cutSeparators,
  cutWords,
  cutGraphemes,
  stripCity,
  streetPart,
  houseNumber,
  cleanStreet,
  stripTrailingPeriod,
  barTitle,
  titleParts,
  titleQualifiers,
  describe,
  stubTitle,
  hubTitle,
  fitMeta,
} from '../scripts/lib/site/title.mjs'

/** [[place_id, qualifier], ...] sorted, from a titleQualifiers map. */
const qs = (m) => [...m].map(([id, v]) => [id, v.qualifier]).sort()
/** Titles of bars with their qualifiers and shared names applied. */
const titled = (bars) => {
  const m = titleQualifiers(bars)
  return bars.map((b) => barTitle({ ...b, ...m.get(b.place_id) }))
}

const BRAND = ' | KavaCrawl'
const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const page = ({
  title = 'T',
  description = 'D',
  canonical = true,
  noindex = false,
} = {}) => `<!DOCTYPE html><html><head><title>${title}</title>
<meta name="description" content="${description}">${noindex ? '<meta name="robots" content="noindex">' : ''}
${canonical ? '<link rel="canonical" href="https://kavacrawl.app/x/">' : ''}</head><body><title>not this</title><meta name="description" content="nor this"></body></html>`

// ---------- lint.mjs ----------

test('limits are 60 and 155 and lengths count UTF-16 units', () => {
  assert.equal(MAX_TITLE, 60)
  assert.equal(MAX_META, 155)
  assert.equal(utf16Length('abc'), 3)
  assert.equal(utf16Length('🌴'), 2)
  assert.equal(utf16Length('🇺🇸'), 4)
  assert.equal(utf16Length('é'), 1)
  assert.equal(utf16Length(null), 0)
})

test('unescapeHtml and cleanText decode entities and collapse whitespace like lint_pages.py', () => {
  assert.equal(
    unescapeHtml('A&amp;B &lt;b&gt; &quot;x&quot; &#39;y&#39; &#x1F334; &#8211; &ndash; &unknown;'),
    'A&B <b> "x" \'y\' 🌴 – – &unknown;',
  )
  assert.equal(cleanText('  Kava\n\n  Haven\t|  KavaCrawl '), 'Kava Haven | KavaCrawl')
})

test('headOf reads title, description, canonical and noindex from the head only, ignoring comments, scripts and svg', () => {
  const h = headOf(`<html><head><!-- <title>no</title> --><script>document.title="<title>x</title>"</script><svg><title>svg</title></svg>
<title> Kava &amp; Co  in Tampa </title><meta content="  Desc &quot;here&quot; " name="description"><META NAME="ROBOTS" CONTENT="noindex, follow">
<link href="https://x/" rel="canonical"></head><body><title>body</title></body></html>`)
  assert.deepEqual(h, { title: 'Kava & Co in Tampa', description: 'Desc "here"', canonical: true, noindex: true })
  assert.deepEqual(headOf('<html><head></head><body></body></html>'), { title: '', description: '', canonical: false, noindex: false })
  // a ">" inside a quoted attribute value does not end the tag
  assert.equal(headOf('<head><meta name="description" content="a > b"><title>t</title></head>').description, 'a > b')
  // the first description meta counts, like lint_pages.py: an empty first one is missing even when a later one is set
  assert.equal(headOf('<head><meta name="description" content=""><meta name="description" content="later"></head>').description, '')
  assert.equal(
    headOf('<head><meta name="description" content="first"><meta name="description" content="later"></head>').description,
    'first',
  )
  assert.deepEqual(
    lintHtml(page({ description: '' }).replace('</head>', '<meta name="description" content="later"></head>')).map((v) => v.rule),
    ['meta-missing'],
  )
})

test('lintHtml: at the limit passes, one over fails, emoji count two units, rules named as lint_pages.py', () => {
  const ok = page({ title: 'K'.repeat(60), description: 'D'.repeat(155) })
  assert.deepEqual(lintHtml(ok), [])
  const long = lintHtml(page({ title: 'K'.repeat(61), description: 'D'.repeat(156) }))
  assert.deepEqual(
    long.map((v) => v.rule),
    ['title-too-long', 'meta-too-long'],
  )
  assert.match(long[0].detail, /^61 > 60: K+$/)
  assert.match(long[1].detail, /^156 > 155: D{80}\.\.\.$/)
  assert.deepEqual(lintHtml(page({ title: '🌴'.repeat(30) })), [])
  assert.deepEqual(
    lintHtml(page({ title: '🌴'.repeat(30) + 'x' })).map((v) => v.rule),
    ['title-too-long'],
  )
  assert.deepEqual(lintHtml(page({ title: '🇺🇸'.repeat(15) })), [])
  assert.deepEqual(
    lintHtml(page({ title: '🇺🇸'.repeat(15) + 'x' })).map((v) => v.rule),
    ['title-too-long'],
  )
  // entity-encoded title counts decoded: &amp; is one unit
  assert.deepEqual(lintHtml(page({ title: '&amp;'.repeat(60) })), [])
  assert.deepEqual(
    lintHtml(page({ title: '', description: '', canonical: false })).map((v) => v.rule),
    ['title-missing', 'meta-missing', 'canonical-missing'],
  )
  assert.deepEqual(
    lintHtml(page({ title: '   ' })).map((v) => v.rule),
    ['title-missing'],
  )
})

test('lintPages flags duplicate titles among indexable pages only, and sorts', () => {
  const pages = [
    { path: 'b/index.html', html: page({ title: 'Same' }) },
    { path: 'a/index.html', html: page({ title: 'Same' }) },
    { path: 'c/index.html', html: page({ title: 'Same', noindex: true }) },
    { path: 'd/index.html', html: page({ title: 'Other' }) },
    { path: 'e/index.html', html: page({ title: 'K'.repeat(61), noindex: true }) },
  ]
  const errors = lintPages(pages)
  assert.deepEqual(errors, [
    'a/index.html: duplicate-title: "Same" also on b/index.html',
    'b/index.html: duplicate-title: "Same" also on a/index.html',
    `e/index.html: title-too-long: 61 > 60: ${'K'.repeat(61)}`,
  ])
  assert.deepEqual(
    lintPages([pages[2], { path: 'f/index.html', html: page({ title: 'Same', noindex: true }) }]),
    [],
    'two noindex pages may share a title',
  )
})

// ---------- helpers ----------

test('trimTail drops trailing separators, dangling stopwords, an unclosed parenthesis and an unbalanced quote', () => {
  assert.equal(trimTail('Kava Haven and'), 'Kava Haven')
  assert.equal(trimTail('Kava Haven & '), 'Kava Haven')
  assert.equal(trimTail('Kava Haven of the'), 'Kava Haven')
  assert.equal(trimTail('Heights Lounge (Coffee, Kombucha'), 'Heights Lounge')
  assert.equal(trimTail('Joe\'s "Kava'), "Joe's")
  assert.equal(trimTail('Kava -'), 'Kava')
  assert.equal(trimTail('and'), 'and', 'a single word is kept even if it is a stopword')
})

test('cutSeparators prefers the first strong separator, then the first weak one, within floor and max', () => {
  assert.equal(cutSeparators('Heights Lounge (Coffee, Kombucha, Herbal Teas, Hookah)', 40), 'Heights Lounge')
  assert.equal(cutSeparators('Dragonfly Lounge | Cannabis, Kava, & Kratom', 40), 'Dragonfly Lounge')
  assert.equal(cutSeparators('Prudential Club: Garden, Lounge & Liquors', 40), 'Prudential Club')
  assert.equal(cutSeparators('DRIP Clearwater Botanical Tea, Coffee, Kava, and More', 40), 'DRIP Clearwater Botanical Tea')
  assert.equal(
    cutSeparators('The Chill Room Kava Bar of Lake Worth - Original Location', 30),
    '',
    'the prefix before the only separator does not fit',
  )
  assert.equal(cutSeparators('Cup of Kava- Non Alcoholic Beverage Bar', 40), 'Cup of Kava')
  assert.equal(cutSeparators('A - Kava Bar of Tampa', 40, 5), '', 'a one-letter prefix is below the floor')
  assert.equal(cutSeparators('No Separators Here', 40), '')
  // conjunctions are the last tier: "&", "and", "+" between spaces
  assert.equal(cutSeparators('N7 Nitro Kava Bar & Smoke Shop US19', 40), 'N7 Nitro Kava Bar')
  assert.equal(cutSeparators('NAAR Hookah Cafe and Smoke Shop', 40), 'NAAR Hookah Cafe')
  assert.equal(cutSeparators('Kava + Tea House', 40), 'Kava')
  assert.equal(
    cutSeparators('Smoke & Brews Smokeshop & Kratom Kava Bar', 40, 12),
    'Smoke & Brews Smokeshop',
    'the first "&" leaves too little, the second is taken',
  )
  assert.equal(
    cutSeparators('Bula Kava Bar & Coffeehouse (Cocoa Beach)', 40),
    'Bula Kava Bar & Coffeehouse',
    'a strong separator wins over a conjunction',
  )
  assert.equal(cutSeparators('Rock and Root tea/kava house and wellness lounge', 40, 12), 'Rock and Root tea/kava house')
})

test('cutWords cuts at the last fitting space, never inside a word, and strips what dangles', () => {
  assert.equal(cutWords('Kayf Kava Bar and Hookah Lounge LLC', 23), 'Kayf Kava Bar')
  assert.equal(cutWords('Kava Haven', 20), 'Kava Haven')
  assert.equal(cutWords('Supercalifragilistic Kava', 10), '', 'the first word does not fit')
  assert.equal(cutWords('🌴 Kava 🌴 Haven', 10), '🌴 Kava 🌴', 'the palms count two units each')
  assert.equal(cutWords('🌴 Kava 🌴 Haven', 9), '🌴 Kava')
})

test('cutGraphemes never splits a surrogate pair or an emoji sequence', () => {
  assert.equal(cutGraphemes('abc', 2), 'ab')
  assert.equal(cutGraphemes('ab🌴cd', 3), 'ab')
  assert.equal(cutGraphemes('ab🌴cd', 4), 'ab🌴')
  const family = '👨‍👩‍👧‍👦'
  assert.equal(cutGraphemes(`ab${family}cd`, 2 + utf16Length(family) - 1), 'ab')
  assert.equal(cutGraphemes(`ab${family}cd`, 2 + utf16Length(family)), `ab${family}`)
  assert.equal(cutGraphemes('🇺🇸🇺🇸', 5), '🇺🇸')
  assert.doesNotMatch(cutGraphemes('🌴'.repeat(40), 59), lone)
  assert.equal(cutGraphemes('🌴'.repeat(40), 59).length, 58)
})

test('stripCity cuts before a whole-word mention of the city anywhere, with Saint/St and Fort/Ft equivalent and a floor', () => {
  assert.equal(stripCity('Hideout Kava Fort Lauderdale', 'Fort Lauderdale'), 'Hideout Kava')
  assert.equal(stripCity('Black Klover Kava Bar - Fort Lauderdale', 'Fort Lauderdale'), 'Black Klover Kava Bar')
  assert.equal(stripCity('Kava Culture north fort myers', 'North Fort Myers'), 'Kava Culture')
  assert.equal(
    stripCity('Casa De Kava Fort Lauderdale Kava Bar', 'Fort Lauderdale'),
    'Casa De Kava',
    'a mention in the middle cuts what follows too',
  )
  assert.equal(stripCity('Casa De Kava Ft. Lauderdale Kava Bar', 'Fort Lauderdale'), 'Casa De Kava')
  assert.equal(stripCity('Island Root Kava Bar Port Saint Lucie', 'Port St. Lucie'), 'Island Root Kava Bar')
  assert.equal(
    stripCity('Island Root Kava Bar St Lucie West', 'Port St. Lucie'),
    'Island Root Kava Bar',
    'the city lead word may be missing',
  )
  assert.equal(stripCity('Kavasutra Kava Bar Port Saint Lucie', 'Port St. Lucie'), 'Kavasutra Kava Bar')
  assert.equal(stripCity('Formesa Kava Lounge', 'Mesa'), 'Formesa Kava Lounge', 'whole words only')
  assert.equal(stripCity('Kava Mesa Lounge', 'Mesa'), 'Kava', 'with the default floor of 1 even one word remains')
  assert.equal(
    stripCity('DRIP Clearwater Botanical Tea', 'Clearwater', NAME_MIN),
    'DRIP Clearwater Botanical Tea',
    'below the floor the name stays',
  )
  assert.equal(stripCity('Tampa Kava Bar', 'Tampa'), 'Tampa Kava Bar', 'a name that starts with the city stays')
  assert.equal(stripCity('Tampa', 'Tampa'), 'Tampa')
})

test('houseNumber, cleanStreet and stripTrailingPeriod', () => {
  assert.equal(houseNumber('6323 S Rural Rd Ste 103'), '6323')
  assert.equal(houseNumber('100-102 Main St'), '100-102')
  assert.equal(houseNumber('Fountain Plaza'), '')
  assert.equal(houseNumber(''), '')
  assert.equal(cleanStreet('17010 W Dixie Hwy Ste E (2nd Floor'), '17010 W Dixie Hwy Ste E')
  assert.equal(cleanStreet('100 Franklin St, '), '100 Franklin St')
  assert.equal(cleanStreet(null), '')
  assert.equal(stripTrailingPeriod('Zen Clarity Kava lounge.'), 'Zen Clarity Kava lounge')
  assert.equal(stripTrailingPeriod('Kava Co.'), 'Kava Co.')
  assert.equal(stripTrailingPeriod('Roots Inc.'), 'Roots Inc.')
  assert.equal(stripTrailingPeriod('Kava on Main St.'), 'Kava on Main St.')
  assert.equal(stripTrailingPeriod('Bob Jr.'), 'Bob Jr.')
  assert.equal(stripTrailingPeriod('Kava Haven'), 'Kava Haven')
})

test('streetPart drops the house number and unit, keeps the street, falls back to the street itself', () => {
  assert.equal(streetPart('6323 S Rural Rd Ste 103'), 'S Rural Rd')
  assert.equal(streetPart('1105 Palm Bay Rd NE #103C'), 'Palm Bay Rd NE')
  assert.equal(streetPart('17010 W Dixie Hwy Ste E (2nd Floor'), 'W Dixie Hwy')
  assert.equal(streetPart('16681 McGregor Blvd Ste 203 Suite 104'), 'McGregor Blvd')
  assert.equal(streetPart('10931 US-1'), 'US-1')
  assert.equal(streetPart('100 Franklin St, Floor 2'), 'Franklin St')
  assert.equal(streetPart('100'), '100', 'nothing but a number: the street as given')
  assert.equal(streetPart(''), '')
  assert.equal(streetPart(null), '')
})

// ---------- barTitle ----------

const tampa = (name, extra = {}) => ({ name, city: 'Tampa', state: 'FL', ...extra })

test('a short title is the plain "{name} in {City}, {ST} | KavaCrawl"', () => {
  assert.equal(barTitle(tampa('Kava Haven')), 'Kava Haven in Tampa, FL | KavaCrawl')
  assert.equal(barTitle(tampa('  Kava   Haven ')), 'Kava Haven in Tampa, FL | KavaCrawl', 'whitespace squashed')
})

test('exactly 60 units is kept whole; 61 is shortened to at most 60', () => {
  const fixed = ' in Tampa, FL | KavaCrawl'.length
  const at60 = tampa(`Kava ${'K'.repeat(60 - fixed - 5)}`)
  assert.equal(barTitle(at60).length, 60)
  assert.equal(barTitle(at60), `${at60.name} in Tampa, FL | KavaCrawl`)
  const at61 = tampa(`Kava Haven Botanical Lounge ${'K'.repeat(61 - fixed - 28)}`)
  assert.equal(`${at61.name} in Tampa, FL | KavaCrawl`.length, 61)
  const t = barTitle(at61)
  assert.ok(t.length <= 60, t)
  assert.equal(t, 'Kava Haven Botanical Lounge in Tampa, FL | KavaCrawl', 'the name is cut at a word boundary, city and state kept')
})

test('a long name is cut at its natural separator first', () => {
  const cases = [
    ['Beach Side Vapors (THC, VAPE, SMOKE, KRATOM, MUSHROOMS, ADULT 21+)', 'Melbourne', 'Beach Side Vapors in Melbourne, FL | KavaCrawl'],
    ['The Chill Room Kava Bar of Lake Worth - Original Location', 'Greenacres', 'The Chill Room Kava Bar in Greenacres, FL | KavaCrawl'],
    ['Root of Happiness Kava Bar | Rancho Cordova', 'Rancho Cordova', 'Root of Happiness Kava Bar in Rancho Cordova, CA | KavaCrawl'],
    ['Dragonfly Lounge | Cannabis, Kava, & Kratom', 'Neptune Beach', 'Dragonfly Lounge in Neptune Beach, FL | KavaCrawl'],
    ['Prudential Club: Garden, Lounge & Liquors', 'Jacksonville', 'Prudential Club in Jacksonville, FL | KavaCrawl'],
    ['Kayf Kava Bar and Hookah Lounge LLC', 'North Miami Beach', 'Kayf Kava Bar in North Miami Beach, FL | KavaCrawl'],
    ['Hideout Kava Fort Lauderdale', 'Fort Lauderdale', 'Hideout Kava in Fort Lauderdale, FL | KavaCrawl'],
    ['Casa De Kava Fort Lauderdale Kava Bar', 'Fort Lauderdale', 'Casa De Kava in Fort Lauderdale, FL | KavaCrawl'],
    ['Island Root Kava Bar Port Saint Lucie', 'Port St. Lucie', 'Island Root Kava Bar in Port St. Lucie, FL | KavaCrawl'],
    ['Island Root Kava Bar St Lucie West', 'Port St. Lucie', 'Island Root Kava Bar in Port St. Lucie, FL | KavaCrawl'],
    ['Yerb Labs Kava Lounge & Smoke Shop', 'Plant City', 'Yerb Labs Kava Lounge in Plant City, FL | KavaCrawl'],
    ['NAAR Hookah Cafe and Smoke Shop', 'Myrtle Beach', 'NAAR Hookah Cafe in Myrtle Beach, FL | KavaCrawl'],
    ['N7 Nitro Kava Bar & Smoke Shop US19', 'Clearwater', 'N7 Nitro Kava Bar in Clearwater, FL | KavaCrawl'],
    ['Formesa Kava Lounge of the Valley Plaza', 'Mesa', 'Formesa Kava Lounge of the Valley in Mesa, FL | KavaCrawl'],
    ['DRIP Clearwater Botanical Tea, Coffee, Kava, and More', 'Clearwater', 'DRIP Clearwater Botanical Tea in Clearwater, FL | KavaCrawl'],
  ]
  for (const [name, city, want] of cases) {
    const got = barTitle({ name, city, state: city === 'Rancho Cordova' ? 'CA' : 'FL' })
    assert.equal(got, want)
    assert.ok(got.length <= 60)
  }
})

test('the state goes only when no acceptable name fits beside it', () => {
  // One long first word: the only word cut leaves less than NAME_MIN, so the state goes and the whole name stays.
  const fixed = ' in Tampa, FL | KavaCrawl'.length
  const b = tampa(`Kava ${'K'.repeat(61 - fixed - 5)}`)
  assert.equal(barTitle(b), `${b.name} in Tampa | KavaCrawl`)
  assert.ok(barTitle(b).length <= 60)
  // A name that cannot be cut at all: cut by grapheme, state dropped, still at most 60.
  const t = barTitle({ name: 'Supercalifragilisticexpialidociouskavabarofthewestcoast', city: 'Fort Lauderdale', state: 'FL' })
  assert.equal(t, 'Supercalifragilisticexpialido in Fort Lauderdale | KavaCrawl')
  assert.equal(t.length, 60)
  assert.ok(titleParts({ name: 'Supercalifragilisticexpialidociouskavabarofthewestcoast', city: 'Fort Lauderdale', state: 'FL' }).degraded)
  assert.ok(NAME_MIN >= 8)
})

test('emoji and multi-unit characters: never a lone surrogate, still at most 60 units', () => {
  for (const name of [
    '🌴'.repeat(24),
    '🌴 Kava Haven 🌴 Lounge & Botanical Tea House of the Islands',
    '🇺🇸'.repeat(20),
    'Kava 👨‍👩‍👧‍👦'.repeat(6),
  ]) {
    const t = barTitle(tampa(name))
    assert.ok(t.length <= 60, `${t.length}: ${t}`)
    assert.doesNotMatch(t, lone)
    assert.ok(t.endsWith(BRAND))
  }
  assert.equal(barTitle(tampa('🌴'.repeat(24))), `${'🌴'.repeat(19)} in Tampa | KavaCrawl`)
})

test('the title is not escaped here: ampersands, quotes and angle brackets pass through for documentShell', () => {
  assert.equal(barTitle(tampa('A&B "Kava" <Bar>')), 'A&B "Kava" <Bar> in Tampa, FL | KavaCrawl')
})

test('a qualifier is appended to the name as given and never shortened; with one, the state goes before the name is cut', () => {
  assert.equal(barTitle(tampa('Kava Haven', { qualifier: '(Franklin St)' })), 'Kava Haven (Franklin St) in Tampa, FL | KavaCrawl')
  assert.equal(barTitle(tampa('Kava Haven', { qualifier: 'location 2' })), 'Kava Haven location 2 in Tampa, FL | KavaCrawl')
  const t = barTitle({ name: 'Kavasutra Kava Bar', city: 'Phoenix', state: 'AZ', qualifier: '(E Thunderbird Rd)' })
  assert.equal(t, 'Kavasutra Kava Bar (E Thunderbird Rd) in Phoenix | KavaCrawl')
  assert.equal(t.length, 60)
  assert.equal(
    barTitle({ name: 'Kavasutra Kava Bar', city: 'Melbourne', state: 'FL', qualifier: '(8530 N Wickham Rd)' }),
    'Kavasutra Kava (8530 N Wickham Rd) in Melbourne | KavaCrawl',
    'cut without the state rather than cut shorter with it',
  )
  // a qualifier-like token already at the end of the name is dropped so the two never stack
  assert.equal(barTitle(tampa('Kava Works (Main St)', { qualifier: '(Elm St)' })), 'Kava Works (Elm St) in Tampa, FL | KavaCrawl')
  assert.equal(barTitle(tampa('Kava Works #1', { qualifier: 'location 2' })), 'Kava Works location 2 in Tampa, FL | KavaCrawl')
  assert.equal(barTitle(tampa('Kava Works (Main St)')), 'Kava Works (Main St) in Tampa, FL | KavaCrawl', 'kept when there is no qualifier')
  // bar.titleName replaces the name as the starting point
  assert.equal(
    barTitle(tampa('Kava Haven Botanical Lounge', { titleName: 'Kava Haven', qualifier: '(Franklin St)' })),
    'Kava Haven (Franklin St) in Tampa, FL | KavaCrawl',
  )
  // pathological: qualifier + city alone overflow; the result is still within the limit and ends with the brand
  const p = barTitle({
    name: 'Kava Haven',
    city: 'Rancho Santa Margarita Heights Village Estates Township',
    state: 'CA',
    qualifier: '(Some Very Long Avenue Name)',
  })
  assert.ok(p.length <= 60 && p.endsWith(BRAND))
})

// ---------- titleQualifiers ----------

const chain = (id, street, extra = {}) => ({ place_id: id, name: 'Kava Haven', city: 'Tampa', state: 'FL', street, zip: '', ...extra })
const unique = (titles) => assert.equal(new Set(titles.map((t) => t.toLowerCase())).size, titles.length, titles.join(' / '))

test('two same-name bars in one city get their street parts; an unrelated bar gets null', () => {
  const bars = [
    chain('B', '2200 E 7th Ave'),
    chain('A', '100 Franklin St'),
    { place_id: 'C', name: 'Other', city: 'Tampa', state: 'FL', street: '1 X St' },
  ]
  assert.deepEqual(qs(titleQualifiers(bars)), [
    ['A', '(Franklin St)'],
    ['B', '(E 7th Ave)'],
    ['C', null],
  ])
  assert.deepEqual(
    [...titleQualifiers(bars).values()].map((v) => v.titleName),
    [null, null, null],
  )
})

test('three same-name bars: per member, street if unique, else ZIP, else house number + street, else "location n"', () => {
  assert.deepEqual(qs(titleQualifiers([chain('C', '300 Kennedy Blvd'), chain('A', '100 Franklin St'), chain('B', '2200 E 7th Ave')])), [
    ['A', '(Franklin St)'],
    ['B', '(E 7th Ave)'],
    ['C', '(Kennedy Blvd)'],
  ])
  // one with no street and no ZIP: only that one falls to "location n" (its position in place_id order)
  assert.deepEqual(qs(titleQualifiers([chain('C', ''), chain('A', '100 Franklin St'), chain('B', '2200 E 7th Ave')])), [
    ['A', '(Franklin St)'],
    ['B', '(E 7th Ave)'],
    ['C', 'location 3'],
  ])
  // two share a street but have different ZIPs: those two get their ZIPs, the third keeps its street
  const melbourne = [
    chain('A', '8530 N Wickham Rd Ste 106', { city: 'Melbourne', zip: '32940' }),
    chain('B', '1070 N Wickham Rd', { city: 'Melbourne', zip: '32935' }),
    chain('C', '1105 Palm Bay Rd NE #103C', { city: 'Melbourne', zip: '32905' }),
  ]
  assert.deepEqual(qs(titleQualifiers(melbourne)), [
    ['A', '(32940)'],
    ['B', '(32935)'],
    ['C', '(Palm Bay Rd NE)'],
  ])
  // same street, no ZIPs: house number + street
  assert.deepEqual(qs(titleQualifiers(melbourne.map((b) => ({ ...b, zip: '' })))), [
    ['A', '(8530 N Wickham Rd)'],
    ['B', '(1070 N Wickham Rd)'],
    ['C', '(Palm Bay Rd NE)'],
  ])
  // ZIP+4 is its ZIP: "32940-1234" and "32940" share one, so those two take house number + street; a distinct ZIP+4 shows as five digits
  assert.deepEqual(
    qs(
      titleQualifiers([chain('A', '8530 N Wickham Rd Ste 106', { zip: '32940-1234' }), chain('B', '1070 N Wickham Rd', { zip: '32940' })]),
    ),
    [
      ['A', '(8530 N Wickham Rd)'],
      ['B', '(1070 N Wickham Rd)'],
    ],
  )
  assert.deepEqual(
    qs(
      titleQualifiers([chain('A', '8530 N Wickham Rd Ste 106', { zip: '33602-1234' }), chain('B', '1070 N Wickham Rd', { zip: '32940' })]),
    ),
    [
      ['A', '(33602)'],
      ['B', '(32940)'],
    ],
  )
  // same street and same ZIP, no numbers: counters, worded as places
  const bare = melbourne.map((b) => ({ ...b, street: 'N Wickham Rd', zip: '32940' }))
  assert.deepEqual(qs(titleQualifiers(bare)), [
    ['A', 'location 1'],
    ['B', 'location 2'],
    ['C', 'location 3'],
  ])
  // no street, no ZIP at all
  assert.deepEqual(qs(titleQualifiers([chain('B', ''), chain('A', '')])), [
    ['A', 'location 1'],
    ['B', 'location 2'],
  ])
  for (const set of [melbourne, bare]) unique(titled(set))
  assert.deepEqual(
    titled(bare).map((t) => t.length <= 60),
    [true, true, true],
  )
})

test('same-name bars in different cities or states are not a collision; case differences are', () => {
  const q = titleQualifiers([chain('A', '1 A St'), chain('B', '2 B St', { city: 'Orlando' }), chain('C', '3 C St', { state: 'GA' })])
  assert.deepEqual(qs(q), [
    ['A', null],
    ['B', null],
    ['C', null],
  ])
  assert.deepEqual(qs(titleQualifiers([chain('A', '1 A St'), chain('B', '2 B St', { name: 'KAVA HAVEN' })])), [
    ['A', '(A St)'],
    ['B', '(B St)'],
  ])
})

test('qualifiers are stable: input order and unrelated bars never change them', () => {
  const base = [chain('B', '2200 E 7th Ave'), chain('A', '100 Franklin St'), chain('C', '', { name: 'Solo Kava' })]
  const before = titleQualifiers(base)
  const reordered = titleQualifiers([...base].reverse())
  assert.deepEqual(qs(reordered), qs(before))
  const withMore = titleQualifiers([...base, chain('Z', '9 Z St', { name: 'Another Kava' }), chain('Y', '8 Y St', { city: 'Orlando' })])
  for (const [id, v] of before) assert.deepEqual(withMore.get(id), v, id)
  assert.deepEqual(withMore.get('Z'), { qualifier: null, titleName: null })
  assert.deepEqual(withMore.get('Y'), { qualifier: null, titleName: null })
  // and a bar whose title does not depend on the colliding group renders the same title either way
  assert.equal(barTitle({ ...base[2], ...withMore.get('C') }), barTitle({ ...base[2], ...before.get('C') }))
})

test('a street that leaves too little of the name is skipped for that member only; different names that shorten alike are told apart', () => {
  // "Kava Works" beside "(E Pikes Peak Ave)" in Colorado Springs cannot keep QUALIFIED_NAME_MIN of its name: that member
  // takes its ZIP; its sibling keeps its street.
  const cs = [
    { place_id: 'A', name: 'Kava Works', city: 'Colorado Springs', state: 'CO', street: '111 E Pikes Peak Ave', zip: '80903' },
    { place_id: 'B', name: 'Kava Works', city: 'Colorado Springs', state: 'CO', street: '6820 N Academy Blvd', zip: '80918' },
  ]
  assert.deepEqual(qs(titleQualifiers(cs)), [
    ['A', '(80903)'],
    ['B', '(N Academy Blvd)'],
  ])
  assert.deepEqual(
    qs(titleQualifiers(cs.map((b) => ({ ...b, zip: '' })))),
    [
      ['A', 'location 1'],
      ['B', '(N Academy Blvd)'],
    ],
    'no ZIP and the number makes it longer still: a counter',
  )
  const two = [
    { place_id: 'A', name: 'Kava Haven Botanical Lounge of the East Side', city: 'Rancho Santa Margarita', state: 'CA', street: '1 A St' },
    { place_id: 'B', name: 'Kava Haven Botanical Lounge of the West Side', city: 'Rancho Santa Margarita', state: 'CA', street: '2 B St' },
  ]
  assert.equal(barTitle(two[0]), barTitle(two[1]), 'without qualifiers the shortened titles collide')
  const titles = titled(two)
  unique(titles)
  assert.deepEqual(
    titles.map((t) => t.length <= 60),
    [true, true],
  )
  assert.deepEqual(qs(titleQualifiers(two)), [
    ['A', '(A St)'],
    ['B', '(B St)'],
  ])
})

test('siblings of a street-qualified group share one shortened name', () => {
  const phoenix = [
    { place_id: 'ChIJv', name: 'Kavasutra Kava Bar', city: 'Phoenix', state: 'AZ', street: '777 E Thunderbird Rd #105', zip: '85022' },
    { place_id: 'ChIJx', name: 'Kavasutra Kava Bar', city: 'Phoenix', state: 'AZ', street: '15030 N Tatum Blvd #140', zip: '85032' },
  ]
  assert.deepEqual(titled(phoenix), [
    'Kavasutra Kava Bar (E Thunderbird Rd) in Phoenix | KavaCrawl',
    'Kavasutra Kava Bar (N Tatum Blvd) in Phoenix, AZ | KavaCrawl',
  ])
  const naples = [
    { place_id: 'A', name: 'Kava Luv Social Lounge', city: 'Naples', state: 'FL', street: '7550 Mission Hills Dr #310', zip: '34119' },
    { place_id: 'B', name: 'Kava Luv Social Lounge', city: 'Naples', state: 'FL', street: '1575 Pine Ridge Rd Ste 5', zip: '34109' },
  ]
  const m = titleQualifiers(naples)
  assert.deepEqual(
    [...m.values()].map((v) => v.titleName),
    ['Kava Luv Social', 'Kava Luv Social'],
    'the shortest shown name is shared',
  )
  assert.deepEqual(titled(naples), [
    'Kava Luv Social (Mission Hills Dr) in Naples, FL | KavaCrawl',
    'Kava Luv Social (Pine Ridge Rd) in Naples, FL | KavaCrawl',
  ])
  const melbourne = ['8530 N Wickham Rd Ste 106', '1070 N Wickham Rd', '1105 Palm Bay Rd NE #103C'].map((street, i) =>
    chain('ABC'[i], street, { name: 'Kavasutra Kava Bar', city: 'Melbourne' }),
  )
  assert.deepEqual(titled(melbourne), [
    'Kavasutra Kava (8530 N Wickham Rd) in Melbourne | KavaCrawl',
    'Kavasutra Kava (1070 N Wickham Rd) in Melbourne | KavaCrawl',
    'Kavasutra Kava (Palm Bay Rd NE) in Melbourne, FL | KavaCrawl',
  ])
})

test('with a qualifier the state is dropped before the name is cut, so siblings keep their whole name', () => {
  // "Kava Haven & Roots (Franklin St) in Fort Myers, FL | KavaCrawl" is 62: without the state the whole name fits (58);
  // cutting the name first would give "Kava Haven (Franklin St) in Fort Myers, FL".
  const bars = [
    { place_id: 'A', name: 'Kava Haven & Roots', city: 'Fort Myers', state: 'FL', street: '100 Franklin St', zip: '33901' },
    { place_id: 'B', name: 'Kava Haven & Roots', city: 'Fort Myers', state: 'FL', street: '200 Cypress Ave', zip: '33907' },
  ]
  assert.deepEqual(titled(bars), [
    'Kava Haven & Roots (Franklin St) in Fort Myers | KavaCrawl',
    'Kava Haven & Roots (Cypress Ave) in Fort Myers | KavaCrawl',
  ])
  assert.equal(barTitle({ ...bars[0], qualifier: '(Franklin St)' }), 'Kava Haven & Roots (Franklin St) in Fort Myers | KavaCrawl')
  assert.equal(barTitle(bars[0]), 'Kava Haven & Roots in Fort Myers, FL | KavaCrawl', 'without a qualifier the state stays')
})

test('the same name in two places that collides only because the state was dropped gets the state back instead', () => {
  // "Kava Supercalifragilisticexpiali in Springfield, IL | KavaCrawl" is 63; with the state no whole-word cut keeps
  // NAME_MIN units, so the state goes and both titles read "... in Springfield | KavaCrawl".
  const name = 'Kava Supercalifragilisticexpiali'
  const il = { place_id: 'A', name, city: 'Springfield', state: 'IL', street: '1 A St', zip: '62701' }
  const mo = { place_id: 'B', name, city: 'Springfield', state: 'MO', street: '2 B St', zip: '65801' }
  assert.equal(barTitle(il), barTitle(mo), 'alone, the titles collide')
  assert.equal(barTitle(il), 'Kava Supercalifragilisticexpiali in Springfield | KavaCrawl')
  const titles = titled([il, mo])
  unique(titles)
  assert.deepEqual(titles, [
    'Kava Supercalifragilisticexpi in Springfield, IL | KavaCrawl',
    'Kava Supercalifragilisticexpi in Springfield, MO | KavaCrawl',
  ])
  assert.deepEqual(
    qs(titleQualifiers([il, mo])),
    [
      ['A', null],
      ['B', null],
    ],
    'no street qualifier is needed',
  )
  // a whole-word cut is preferred when it keeps enough of the name
  const long = 'Kava Haven Botanical Lounge of the Riverside'
  const two = [
    { ...il, name: long, city: 'Rancho Santa Margarita', state: 'CA' },
    { ...mo, name: long, city: 'Rancho Santa Margarita', state: 'TX' },
  ]
  assert.equal(barTitle(two[0]), 'Kava Haven Botanical in Rancho Santa Margarita | KavaCrawl')
  assert.equal(barTitle(two[0]), barTitle(two[1]))
  assert.deepEqual(titled(two), [
    'Kava Haven in Rancho Santa Margarita, CA | KavaCrawl',
    'Kava Haven in Rancho Santa Margarita, TX | KavaCrawl',
  ])
  // a same-place pair inside such a group still gets told apart, and still differs from the other place
  const mixed = [il, mo, { ...il, place_id: 'C', street: '3 C St', zip: '62702' }]
  const t3 = titled(mixed)
  unique(t3)
  assert.ok(
    t3.every((t) => t.length <= 60),
    t3.join('\n'),
  )
  assert.ok(t3[1].includes(', MO'), t3[1])
  // a bar in a third, unrelated city leaves all of them alone
  const more = titled([...mixed, { ...il, place_id: 'Z', city: 'Peoria', street: '9 Z St' }])
  assert.deepEqual(more.slice(0, 3), t3)
})

test('whatever still collides after the passes gets the slug as a guaranteed-unique qualifier; qualifier-like tokens never stack', () => {
  // "Kava Works location 1" is a bar's real name: it collides with the counter the first "Kava Works" would get, and
  // the token is stripped before our qualifier is added, so the plain counters chase each other; the slug settles it.
  const kw = [
    {
      place_id: 'A',
      name: 'Kava Works',
      city: 'Colorado Springs',
      state: 'CO',
      street: '',
      zip: '',
      path: '/bars/co/colorado-springs/kava-works/',
    },
    {
      place_id: 'B',
      name: 'Kava Works',
      city: 'Colorado Springs',
      state: 'CO',
      street: '',
      zip: '',
      path: '/bars/co/colorado-springs/kava-works-ybe8dq/',
    },
    {
      place_id: 'C',
      name: 'Kava Works location 1',
      city: 'Colorado Springs',
      state: 'CO',
      street: '',
      zip: '',
      path: '/bars/co/colorado-springs/kava-works-location-1/',
    },
  ]
  const titles = titled(kw)
  unique(titles)
  assert.deepEqual(
    titles.map((t) => t.length <= 60),
    [true, true, true],
  )
  const q = qs(titleQualifiers(kw))
  assert.deepEqual(q.slice(0, 2), [
    ['A', '(kava-works)'],
    ['B', '(kava-works-ybe8dq)'],
  ])
  assert.doesNotMatch(titles.join('\n'), /location \d+ location|\) \(|#\d+ (?:location|\()/)
  // without a path the place_id's collision suffix stands in for the slug
  const noPath = kw.map(({ path, ...b }) => b)
  unique(titled(noPath))
  assert.ok(titleQualifiers(noPath).get('A').qualifier.startsWith('('))
})

test('hub titles drop the state, then cut the city at a word boundary; hub descriptions fit 155', () => {
  assert.equal(hubTitle('Tampa', 'FL'), 'Kava bars in Tampa, FL | KavaCrawl')
  assert.equal(hubTitle('Rancho Santa Margarita', 'CA'), 'Kava bars in Rancho Santa Margarita, CA | KavaCrawl')
  const long = 'Village of the Branch Township Heights Estates'
  assert.equal(`Kava bars in ${long}, FL${BRAND}`.length, 75)
  assert.equal(hubTitle(long, 'FL'), 'Kava bars in Village of the Branch Township | KavaCrawl')
  assert.ok(hubTitle(long, 'FL').length <= 60)
  const almost = 'Village of the Branch Township Hts' // 63 with the state, 59 without
  assert.equal(hubTitle(almost, 'FL'), `Kava bars in ${almost}${BRAND}`, 'the state alone goes when that is enough')
  const word = 'K'.repeat(50)
  assert.equal(hubTitle(word, 'FL').length, 60)
  assert.doesNotMatch(hubTitle('🌴'.repeat(40), 'FL'), lone)
  assert.equal(
    fitMeta(['3 kava bars in Tampa, Florida, cheapest shell first.', '3 kava bars in Tampa, FL.']),
    '3 kava bars in Tampa, Florida, cheapest shell first.',
  )
  const big = `3 kava bars in ${'Long '.repeat(40)}City, Florida, cheapest shell first.`
  assert.equal(fitMeta([big, `3 kava bars in ${'Long '.repeat(40)}City, FL.`]).length <= 155, true)
  assert.match(fitMeta([big]), /^3 kava bars in (Long )+Long\.$/)
})

// ---------- describe ----------

const full = {
  name: 'Kava Haven',
  city: 'Tampa',
  state: 'FL',
  street: '100 Franklin St',
  metro: 'Tampa',
  compare: { rank: 1 },
  phone: { e164: '+18135550100' },
}
const hasAll = { hours: true, events: true, menu: true }

test('the full description lists what the page has and ends with nearby bars', () => {
  assert.equal(
    describe(full, hasAll),
    'Kava Haven is a kava bar at 100 Franklin St, Tampa, FL. See hours, events, menu prices and how its shell price compares in Tampa, plus nearby kava bars.',
  )
  assert.equal(
    describe(full, { hours: true, events: false, menu: false }),
    'Kava Haven is a kava bar at 100 Franklin St, Tampa, FL. See hours and how its shell price compares in Tampa, plus nearby kava bars.',
  )
  assert.equal(
    describe({ ...full, compare: null }, { hours: false, events: false, menu: true }),
    'Kava Haven is a kava bar at 100 Franklin St, Tampa, FL. See menu prices, plus nearby kava bars.',
  )
  assert.equal(
    describe({ ...full, compare: null }, { hours: false, events: false, menu: false }),
    'Kava Haven is a kava bar at 100 Franklin St, Tampa, FL. Call, get directions and see nearby kava bars.',
  )
  assert.equal(
    describe({ ...full, compare: null, phone: null }, { hours: false, events: false, menu: false }),
    'Kava Haven is a kava bar at 100 Franklin St, Tampa, FL. Get directions and see nearby kava bars.',
  )
  assert.equal(
    describe({ ...full, street: '' }, hasAll),
    'Kava Haven is a kava bar in Tampa, FL. See hours, events, menu prices and how its shell price compares in Tampa, plus nearby kava bars.',
  )
  // a trailing "." on the name goes unless it ends an abbreviation; an unclosed "(" in the street goes
  assert.equal(
    describe(
      { ...full, name: 'Zen Clarity Kava lounge.', compare: null, street: '17010 W Dixie Hwy Ste E (2nd Floor' },
      { hours: true, events: false, menu: false },
    ),
    'Zen Clarity Kava lounge is a kava bar at 17010 W Dixie Hwy Ste E, Tampa, FL. See hours, plus nearby kava bars.',
  )
  assert.match(describe({ ...full, name: 'Kava Co.' }, hasAll), /^Kava Co\. is a kava bar at /)
})

test('exactly 155 is kept; 156 drops the compare clause first, then the street, then the list, never mid-sentence', () => {
  const tail =
    ' is a kava bar at 100 Franklin St, Tampa, FL. See hours, events, menu prices and how its shell price compares in Tampa, plus nearby kava bars.'
  const name155 = 'K'.repeat(155 - tail.length)
  assert.equal(describe({ ...full, name: name155 }, hasAll).length, 155)
  assert.equal(describe({ ...full, name: name155 }, hasAll), name155 + tail)
  const name156 = 'K'.repeat(156 - tail.length)
  const d = describe({ ...full, name: name156 }, hasAll)
  assert.equal(d, `${name156} is a kava bar at 100 Franklin St, Tampa, FL. See hours, events and menu prices, plus nearby kava bars.`)
  // longer still: the street goes too, then "plus nearby kava bars"; the list of what the page has stays
  const long = 'The Chill Room Kava Bar of Lake Worth - Original Location and Botanical Tea House'
  const d2 = describe({ ...full, name: long, street: '7392 Lake Worth Rd Suite 100 Building B', metro: 'West Palm Beach' }, hasAll)
  assert.ok(d2.length <= 155, d2)
  assert.equal(d2, `${long} is a kava bar in Tampa, FL. See hours, events and menu prices.`)
  // a little shorter and "plus nearby kava bars" comes back before the street does
  const mid = 'The Chill Room Kava Bar of Lake Worth - Original Location'
  assert.equal(
    describe({ ...full, name: mid, street: '7392 Lake Worth Rd', metro: 'West Palm Beach' }, hasAll),
    `${mid} is a kava bar in Tampa, FL. See hours, events and menu prices, plus nearby kava bars.`,
  )
  // shorter still and the street is back, the compare clause still out
  const short = 'The Chill Room Kava Bar'
  assert.equal(
    describe({ ...full, name: short, street: '7392 Lake Worth Rd', metro: 'West Palm Beach Metropolitan Statistical Area' }, hasAll),
    `${short} is a kava bar at 7392 Lake Worth Rd, Tampa, FL. See hours, events and menu prices, plus nearby kava bars.`,
  )
  for (const text of [d, d2]) assert.match(text, /\.$/)
})

test('a name too long for the lead alone is cut at a word boundary, never inside a surrogate pair', () => {
  const name = `${'Kava Haven Botanical '.repeat(10)}🌴🌴🌴🌴🌴🌴🌴🌴🌴🌴`
  const d = describe({ ...full, name }, hasAll)
  assert.ok(d.length <= 155, d)
  assert.match(d, /^Kava Haven Botanical( Kava Haven Botanical)* is a kava bar in Tampa, FL\.$/)
  const e = describe({ ...full, name: '🌴'.repeat(120) }, hasAll)
  assert.ok(e.length <= 155)
  assert.doesNotMatch(e, lone)
  assert.match(e, /^🌴+ is a kava bar in Tampa, FL\.$/u)
})

// ---------- stubTitle ----------

test('stub titles name the removed path, stay within 60 units and differ per path', () => {
  assert.equal(stubTitle('/bars/tn/nashville/cava-ecyfwy/index.html'), 'No longer listed: cava-ecyfwy in Nashville, TN | KavaCrawl')
  assert.equal(stubTitle('/bars/tn/nashville/cava/index.html'), 'No longer listed: cava in Nashville, TN | KavaCrawl')
  assert.equal(
    stubTitle('/bars/fl/st-petersburg/kava-haven/index.html'),
    'No longer listed: kava-haven in St Petersburg | KavaCrawl',
    'the state goes first when the title is over 60',
  )
  assert.equal(
    stubTitle('/bars/fl/north-miami-beach/kayf-kava-bar-and-hookah-lounge-llc/index.html'),
    'No longer listed: kayf-kava-bar-and-hookah | KavaCrawl',
  )
  assert.equal(stubTitle('/bars/fl/tampa/index.html'), 'No longer listed: Tampa, FL | KavaCrawl')
  assert.equal(stubTitle('/bars/fl/index.html'), 'No longer listed: Florida | KavaCrawl')
  assert.equal(stubTitle('/bars/index.html'), 'No longer listed: kava bars | KavaCrawl')
  const huge = stubTitle(`/bars/fl/tampa/${'k'.repeat(80)}/index.html`)
  assert.equal(huge.length, 60)
  assert.ok(huge.startsWith('No longer listed: kkk') && huge.endsWith(BRAND))
})
