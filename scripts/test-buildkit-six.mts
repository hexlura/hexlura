// Run: node --experimental-strip-types scripts/test-buildkit-six.mts
// Unit checks for HX-01 calendar, HX-11/HX-18 labels and HX-36 event data (pure helpers).
import { strict as assert } from 'node:assert'
import { buildIcs, calendarEnd, googleCalendarUrl, eventLocation, icsUtc } from '../lib/calendar.ts'
import { isNotOnSaleYet, isLastFew, formatOnSaleAt } from '../lib/tickets/sale-labels.ts'
import { buildEventJsonLd, shouldEmitEventJsonLd, jsonLdScript } from '../lib/event-jsonld.ts'

let n = 0
const t = (name: string, fn: () => void) => { fn(); n++; console.log('ok -', name) }

const ev = {
    id: '11111111-2222-3333-4444-555555555555', title: 'NYE Party; Bollywood, Live', slug: 'nye-party',
    start_at: '2026-12-31T21:00:00Z', end_at: '2027-01-01T02:00:00Z',
    venue_name: 'The Hall', venue_address: '1 High St, London E1 6AN', venue_postcode: 'E1 6AN',
}

t('ics has required fields, CRLF, escaped text', () => {
    const ics = buildIcs(ev, new Date('2026-12-24T10:00:00Z'))
    assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'))
    assert.ok(ics.includes('DTSTART:20261231T210000Z'))
    assert.ok(ics.includes('DTEND:20270101T020000Z'))
    assert.ok(ics.includes('SUMMARY:NYE Party\\; Bollywood\\, Live'))
    assert.ok(ics.includes(`UID:${ev.id}@hexlura.com`))
    assert.ok(ics.endsWith('END:VCALENDAR\r\n'))
    for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75, `line too long: ${line}`)
})
t('no end time -> 3 hours; end before start -> 3 hours', () => {
    assert.equal(calendarEnd({ start_at: ev.start_at, end_at: null }).toISOString(), '2027-01-01T00:00:00.000Z')
    assert.equal(calendarEnd({ start_at: ev.start_at, end_at: '2026-12-31T20:00:00Z' }).toISOString(), '2027-01-01T00:00:00.000Z')
})
t('location does not repeat postcode already in address', () => {
    assert.equal(eventLocation(ev), 'The Hall, 1 High St, London E1 6AN')
    assert.equal(eventLocation({ ...ev, venue_address: '1 High St' }), 'The Hall, 1 High St, E1 6AN')
})
t('google link has dates', () => {
    const u = new URL(googleCalendarUrl(ev))
    assert.equal(u.searchParams.get('dates'), `${icsUtc(new Date(ev.start_at))}/${icsUtc(new Date(ev.end_at))}`)
})
t('long title folds', () => {
    const ics = buildIcs({ ...ev, title: 'A'.repeat(200) + ' ✨ é' })
    assert.ok(ics.includes('\r\n '))
})

const now = new Date('2026-12-24T12:00:00Z')
t('not on sale yet', () => {
    assert.equal(isNotOnSaleYet({ quantity_total: 10, quantity_sold: 0, sale_starts_at: '2026-12-25T10:00:00Z' }, now), true)
    assert.equal(isNotOnSaleYet({ quantity_total: 10, quantity_sold: 0, sale_starts_at: '2026-12-20T10:00:00Z' }, now), false)
    assert.equal(isNotOnSaleYet({ quantity_total: 10, quantity_sold: 0, sale_starts_at: null }, now), false)
})
t('on sale time is UK time', () => {
    assert.equal(formatOnSaleAt('2027-01-09T10:00:00Z'), 'Sat 9 Jan, 10:00')
    assert.equal(formatOnSaleAt('2027-07-09T10:00:00Z'), 'Fri 9 Jul, 11:00') // BST
})
t('last few rule', () => {
    assert.equal(isLastFew({ quantity_total: 100, quantity_sold: 90 }), true)  // 10 left, 10%
    assert.equal(isLastFew({ quantity_total: 100, quantity_sold: 89 }), false) // 11 left
    assert.equal(isLastFew({ quantity_total: 20, quantity_sold: 16 }), true)   // 4 left, 20%
    assert.equal(isLastFew({ quantity_total: 20, quantity_sold: 15 }), false)  // 5 left, 25%
    assert.equal(isLastFew({ quantity_total: 5, quantity_sold: 4 }), true)     // 1 left
    assert.equal(isLastFew({ quantity_total: 5, quantity_sold: 3 }), false)    // 2 left = 40%
    assert.equal(isLastFew({ quantity_total: 50, quantity_sold: 50 }), false)  // sold out
    assert.equal(isLastFew({ quantity_total: 0, quantity_sold: 0 }), false)
})

const tickets = [
    { name: 'Early', price_pence: 1000, quantity_total: 50, quantity_sold: 50 },
    { name: 'General', price_pence: 1500, quantity_total: 100, quantity_sold: 10 },
    { name: 'Late', price_pence: 2000, quantity_total: 100, quantity_sold: 0, sale_starts_at: '2026-12-30T10:00:00Z' },
]
const allIn = (x: { price_pence: number }) => x.price_pence + 100 + 49
t('json-ld event', () => {
    const d = buildEventJsonLd({
        event: { ...ev, status: 'published', description: '<p>Big <b>night</b> &amp; fun</p>', venue_city: 'London', banner_url: 'https://x/y.jpg' },
        organiser: { org_name: 'OG Events', slug: 'og-events' },
        tickets, allInPence: allIn, now,
    }) as Record<string, any>
    assert.equal(d['@type'], 'Event')
    assert.equal(d.startDate, '2026-12-31T21:00:00.000Z')
    assert.equal(d.description, 'Big night & fun')
    assert.equal(d.offers.length, 3)
    assert.equal(d.offers[0].availability, 'https://schema.org/SoldOut')
    assert.equal(d.offers[1].availability, 'https://schema.org/InStock')
    assert.equal(d.offers[1].price, '16.49')
    assert.equal(d.offers[2].availability, 'https://schema.org/PreOrder')
    assert.equal(d.organizer.url, 'https://www.hexlura.com/organisers/og-events')
    assert.deepEqual(d.image, ['https://x/y.jpg'])
    assert.equal(d.location.address.postalCode, 'E1 6AN')
})
t('json-ld only for public events', () => {
    assert.equal(shouldEmitEventJsonLd({ status: 'published', is_unlisted: false }), true)
    assert.equal(shouldEmitEventJsonLd({ status: 'published', is_unlisted: true }), false)
    assert.equal(shouldEmitEventJsonLd({ status: 'draft', is_unlisted: false }), false)
    assert.equal(shouldEmitEventJsonLd({ status: 'cancelled', is_unlisted: false }), true)
})
t('json-ld script escapes </script>', () => {
    const s = jsonLdScript({ name: '</script><script>alert(1)</script>' })
    assert.ok(!s.includes('<'))
    assert.equal(JSON.parse(s).name, '</script><script>alert(1)</script>')
})

console.log(`\n${n} checks passed`)
