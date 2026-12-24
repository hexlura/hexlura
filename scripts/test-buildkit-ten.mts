// Run: node --experimental-strip-types scripts/test-buildkit-ten.mts
// Unit checks for the pure helpers behind HX-19, HX-20, HX-27, HX-51.
import { strict as assert } from 'node:assert'
import { cleanFaqs, cleanLineup, MAX_FAQS } from '../lib/event-extras.ts'
import { trackingCodeForEvent, codeFromLabel, TRACKING_CODE_RE } from '../lib/tracking-links.ts'
import { parseHeardFrom, heardFromLabel } from '../lib/heard-from.ts'
import { isAddressHidden, publicArea } from '../lib/venue-privacy.ts'
import { buildEventJsonLd } from '../lib/event-jsonld.ts'

let n = 0
const t = (name: string, fn: () => void) => { fn(); n++; console.log('ok -', name) }
const EID = '11111111-2222-3333-4444-555555555555'

t('faqs: drops half-filled, non-objects, trims, caps count', () => {
    assert.deepEqual(cleanFaqs(null), [])
    assert.deepEqual(cleanFaqs('x'), [])
    assert.deepEqual(cleanFaqs([{ q: ' Dress code? ', a: ' Smart\r\n\r\n\r\ncasual ' }, { q: 'x' }, 5, { a: 'y' }]),
        [{ q: 'Dress code?', a: 'Smart\n\ncasual' }])
    const many = Array.from({ length: 40 }, (_, i) => ({ q: `q${i}`, a: 'a' }))
    assert.equal(cleanFaqs(many).length, MAX_FAQS)
    assert.equal(cleanFaqs([{ q: 'q'.repeat(500), a: 'a' }])[0].q.length, 200)
})

t('lineup: name required, time and note optional, script text kept as text', () => {
    assert.deepEqual(cleanLineup([{ name: '<b>DJ</b>', time: '22:00' }, { time: '23:00' }]),
        [{ name: '<b>DJ</b>', time: '22:00', note: '' }])
})

t('tracking cookie only counts on its own event', () => {
    assert.equal(trackingCodeForEvent(`${EID}:ig-bio`, EID), 'ig-bio')
    assert.equal(trackingCodeForEvent(encodeURIComponent(`${EID}:ig-bio`), EID), 'ig-bio')
    assert.equal(trackingCodeForEvent(`${EID}:ig-bio`, 'other'), null)
    assert.equal(trackingCodeForEvent(`${EID}:bad code!`, EID), null)
    assert.equal(trackingCodeForEvent(undefined, EID), null)
})

t('label to code', () => {
    assert.equal(codeFromLabel('IG bio'), 'ig-bio')
    assert.equal(codeFromLabel('  WhatsApp Group!! '), 'whatsapp-group')
    assert.equal(codeFromLabel('Café poster'), 'cafe-poster')
    assert.ok(!TRACKING_CODE_RE.test(codeFromLabel('!!')))
})

t('heard-from values', () => {
    assert.equal(parseHeardFrom('instagram'), 'instagram')
    assert.equal(parseHeardFrom('ai_assistant'), 'ai_assistant')
    assert.equal(parseHeardFrom('hacker'), null)
    assert.equal(parseHeardFrom(5), null)
    assert.equal(heardFromLabel('friend'), 'A friend')
})

t('hidden address: area, then city; JSON-LD drops street and postcode', () => {
    assert.equal(isAddressHidden({ hide_address: true }), true)
    assert.equal(isAddressHidden({}), false)
    assert.equal(publicArea({ venue_area: ' East London ', venue_city: 'London' }), 'East London')
    assert.equal(publicArea({ venue_area: '', venue_city: 'London' }), 'London')
    const base = { title: 'T', slug: 't', status: 'published', start_at: '2027-01-01T20:00:00Z', venue_name: 'Secret', venue_address: '1 High St', venue_city: 'London', venue_postcode: 'E1 6AN' }
    const open = buildEventJsonLd({ event: base, organiser: null, tickets: [], allInPence: () => 0 }) as any
    assert.equal(open.location.address.streetAddress, '1 High St')
    const hid = buildEventJsonLd({ event: { ...base, hide_address: true, venue_area: 'East London' }, organiser: null, tickets: [], allInPence: () => 0 }) as any
    assert.equal(hid.location.address.streetAddress, undefined)
    assert.equal(hid.location.address.postalCode, undefined)
    assert.equal(hid.location.address.addressLocality, 'East London')
})

console.log(`\n${n} passed`)
