/**
 * DEV-18: venue_address is free text, and organisers often paste a full address into it (postcode,
 * "UK", the city twice, the venue name again). These helpers tidy it for display only; the stored
 * data is not changed.
 *
 * - splits on commas, trims, drops empty parts (",," in the data)
 * - drops parts that repeat an earlier part, ignoring case, spaces and punctuation
 * - drops a bare country part ("UK", "United Kingdom", "GB", "Great Britain")
 * - drops the stored postcode wherever it appears (alone or at the end of a part) and adds it once at the end
 * - optionally drops parts equal to the venue name, when the name is shown next to the address
 */

const COUNTRY_KEYS = new Set(['uk', 'unitedkingdom', 'gb', 'greatbritain'])

// Comparison key: case, accents, spaces and punctuation ignored; letters of any script kept
// (built with new RegExp because the project's TS target does not allow the u flag in literals)
const NOT_LETTER_OR_DIGIT = new RegExp('[^\\p{L}\\p{N}]', 'gu')
function key(s: string): string {
    return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(NOT_LETTER_OR_DIGIT, '')
}

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Address parts, tidied, without the postcode. */
function addressParts(address: string | null | undefined, postcode: string, venueName?: string | null): string[] {
    const pcKey = key(postcode)
    // Matches the postcode as the last word(s) of a part, with any spacing or punctuation inside or
    // after it ("London N7 9AP", "London N7-9AP.", "London (N7 9AP)"), but not inside a word.
    // Only for postcode-length values, so junk like "1" or "TBA" never cuts into an address.
    const pcAtEnd = pcKey.length >= 5
        ? new RegExp(`(^|[\\s,(])[^\\p{L}\\p{N}]*${pcKey.split('').map(escapeRegExp).join('[^\\p{L}\\p{N}]*')}[^\\p{L}\\p{N}]*$`, 'iu')
        : null
    const nameKey = venueName ? key(venueName) : ''

    const seen = new Set<string>()
    const out: string[] = []
    for (const raw of (address || '').split(',')) {
        let part = raw.trim()
        if (!part) continue
        if (pcAtEnd && key(part) !== pcKey) {
            part = part.replace(pcAtEnd, '').trim()
        }
        const k = key(part)
        if (!k) continue
        if (pcKey && k === pcKey) continue
        if (COUNTRY_KEYS.has(k)) continue
        if (nameKey && k === nameKey) continue
        if (seen.has(k)) continue
        seen.add(k)
        out.push(part)
    }
    return out
}

/** Full address line: tidied parts, then the stored postcode once at the end. */
export function formatVenueAddress(
    address: string | null | undefined,
    postcode?: string | null,
    opts: { venueName?: string | null } = {},
): string {
    const pc = (postcode || '').trim()
    const parts = addressParts(address, pc, opts.venueName)
    if (pc) parts.push(pc)
    return parts.join(', ')
}

/** Venue name followed by the tidied address (or just its first part), with no repeats. */
export function formatVenueLine(
    venueName: string | null | undefined,
    address: string | null | undefined,
    opts: { postcode?: string | null; firstPartOnly?: boolean } = {},
): string {
    const name = (venueName || '').trim()
    const pc = (opts.postcode || '').trim()
    let parts = addressParts(address, pc, name)
    if (opts.firstPartOnly) parts = parts.slice(0, 1)
    else if (pc) parts.push(pc)
    return [name, ...parts].filter(Boolean).join(', ')
}
