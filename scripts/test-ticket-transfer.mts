// Run: node --experimental-strip-types scripts/test-ticket-transfer.mts
import { strict as assert } from 'node:assert'
import {
    currentHolderId, isHeldByBuyer, isTransferredAway, isTransferPending, sendBlockReason, transferCutoffAt,
    normaliseEmail, normaliseName, transferErrorMessage, isLinkedChildTicket, TRANSFER_ERROR_MESSAGES,
} from '../lib/tickets/transfer.ts'

let n = 0
const t = (name: string, fn: () => void) => { fn(); n++; console.log('ok -', name) }

const BUYER = 'buyer'
const FRIEND = 'friend'
const now = new Date('2026-12-24T12:00:00Z')
const event = { status: 'published', start_at: '2026-12-31T21:00:00Z', transfers_enabled: true, transfer_cutoff_minutes: 120, transfer_max: 3 }
const base = {
    item: {}, buyerId: BUYER, viewerId: BUYER, bookingStatus: 'confirmed', event,
    ticketType: { is_group: false }, checkedIn: false, refundOpen: false, now,
}

t('a ticket with no holder belongs to the buyer, exactly as before', () => {
    assert.equal(currentHolderId({}, BUYER), BUYER)
    assert.equal(isHeldByBuyer({}, BUYER), true)
    assert.equal(isHeldByBuyer({ holder_user_id: null, transfer_status: null, transfer_count: 0 }, BUYER), true)
    assert.equal(isTransferredAway({}, BUYER), false)
})
t('a claimed ticket belongs to the friend and leaves the buyer', () => {
    const item = { holder_user_id: FRIEND, transfer_count: 1 }
    assert.equal(currentHolderId(item, BUYER), FRIEND)
    assert.equal(isHeldByBuyer(item, BUYER), false)
    assert.equal(isTransferredAway(item, BUYER), true)
})
t('a pending ticket is held by nobody usable', () => {
    const item = { transfer_status: 'pending' }
    assert.equal(isTransferPending(item), true)
    assert.equal(isHeldByBuyer(item, BUYER), false)
})
t('a ticket passed back to the buyer is the buyer\'s again', () => {
    assert.equal(isHeldByBuyer({ holder_user_id: BUYER, transfer_count: 2 }, BUYER), true)
    assert.equal(isTransferredAway({ holder_user_id: BUYER }, BUYER), false)
})
t('buyer with no account id (deleted) keeps untouched tickets', () => {
    assert.equal(isHeldByBuyer({}, null), true)
    assert.equal(isHeldByBuyer({ holder_user_id: FRIEND }, null), false)
})
t('cut-off is start minus minutes, default 2 hours', () => {
    assert.equal(transferCutoffAt(event).toISOString(), '2026-12-31T19:00:00.000Z')
    assert.equal(transferCutoffAt({ start_at: '2026-12-31T21:00:00Z' }).toISOString(), '2026-12-31T19:00:00.000Z')
    assert.equal(transferCutoffAt({ ...event, transfer_cutoff_minutes: 0 }).toISOString(), '2026-12-31T21:00:00.000Z')
})
t('an ordinary ticket can be sent', () => {
    assert.equal(sendBlockReason(base), null)
})
t('only the holder can send', () => {
    assert.equal(sendBlockReason({ ...base, viewerId: FRIEND }), 'not_holder')
    assert.equal(sendBlockReason({ ...base, item: { holder_user_id: FRIEND }, viewerId: FRIEND }), null)
    assert.equal(sendBlockReason({ ...base, item: { holder_user_id: FRIEND } }), 'not_holder')
})
t('every block has a message', () => {
    const blocks = [
        sendBlockReason({ ...base, bookingStatus: 'refunded' }),
        sendBlockReason({ ...base, event: { ...event, status: 'cancelled' } }),
        sendBlockReason({ ...base, event: { ...event, status: 'ended' } }),
        sendBlockReason({ ...base, event: { ...event, transfers_enabled: false } }),
        sendBlockReason({ ...base, now: new Date('2026-12-31T19:00:00Z') }),
        sendBlockReason({ ...base, item: { transfer_status: 'pending' } }),
        sendBlockReason({ ...base, item: { transfer_count: 3 } }),
        sendBlockReason({ ...base, ticketType: { is_group: true } }),
        sendBlockReason({ ...base, ticketType: { requires_ticket_type_ids: ['x'] } }),
        sendBlockReason({ ...base, checkedIn: true }),
        sendBlockReason({ ...base, refundOpen: true }),
    ]
    assert.deepEqual(blocks, ['not_confirmed', 'event_closed', 'event_closed', 'transfers_off', 'cutoff_passed', 'already_pending', 'limit_reached', 'group_ticket', 'child_ticket', 'checked_in', 'refund_open'])
    for (const b of blocks) assert.ok(TRANSFER_ERROR_MESSAGES[b!], `message for ${b}`)
})
t('limit counts transfers already made, event setting respected', () => {
    assert.equal(sendBlockReason({ ...base, item: { transfer_count: 2 } }), null)
    assert.equal(sendBlockReason({ ...base, item: { transfer_count: 1 }, event: { ...event, transfer_max: 1 } }), 'limit_reached')
})
t('one minute before cut-off is still open', () => {
    assert.equal(sendBlockReason({ ...base, now: new Date('2026-12-31T18:59:00Z') }), null)
})
t('Child Entry detection', () => {
    assert.equal(isLinkedChildTicket(null), false)
    assert.equal(isLinkedChildTicket({ requires_ticket_type_ids: [] }), false)
    assert.equal(isLinkedChildTicket({ requires_ticket_type_ids: ['a'] }), true)
})
t('emails are trimmed, lower-cased and checked', () => {
    assert.equal(normaliseEmail('  Priya.Nair@Example.COM '), 'priya.nair@example.com')
    assert.equal(normaliseEmail('nope'), null)
    assert.equal(normaliseEmail('a@b'), null)
    assert.equal(normaliseEmail(42), null)
})
t('names are tidied and markup refused', () => {
    assert.equal(normaliseName('  Priya   Nair '), 'Priya Nair')
    assert.equal(normaliseName('P'), null)
    assert.equal(normaliseName('<b>x</b>'), null)
    assert.equal(normaliseName('x'.repeat(81)), null)
})
t('unknown error codes get a safe message', () => {
    assert.match(transferErrorMessage('zzz'), /Something went wrong/)
    assert.match(transferErrorMessage(null), /Something went wrong/)
})

console.log(`\n${n} checks passed`)
