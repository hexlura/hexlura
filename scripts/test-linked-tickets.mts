// Run: node --experimental-strip-types scripts/test-linked-tickets.mts
import { strict as assert } from 'node:assert'
import { checkLinkedTickets, linkedAllowance, isLinkedTicket, listingTicketTypes, unlockingNames, perLinkedTicket } from '../lib/linked-tickets.ts'

const gold = { id: 'g', name: 'Gold', price_pence: 2000 }
const silver = { id: 's', name: 'Silver', price_pence: 1500 }
const junior = { id: 'j', name: 'Junior', price_pence: 1000 }
const child = { id: 'c', name: 'Child Entry', price_pence: 0, requires_ticket_type_ids: ['g', 's'], per_linked_ticket: 1 }
const child2 = { ...child, id: 'c2', per_linked_ticket: 2 }
const all = Object.fromEntries([gold, silver, junior, child, child2].map(t => [t.id, t]))
let n = 0
const t = (name: string, fn: () => void) => { fn(); n++; console.log('ok -', name) }

t('ordinary tickets are never linked', () => {
  assert.equal(isLinkedTicket(gold), false)
  assert.equal(isLinkedTicket({ requires_ticket_type_ids: null }), false)
  assert.equal(isLinkedTicket({ requires_ticket_type_ids: [] }), false)
  assert.equal(isLinkedTicket(child), true)
})
t('order without linked tickets passes unchanged', () => {
  assert.equal(checkLinkedTickets([{ ticket_type_id: 'g', quantity: 3 }, { ticket_type_id: 'j', quantity: 1 }], all), null)
})
t('child alone is refused', () => {
  assert.match(checkLinkedTickets([{ ticket_type_id: 'c', quantity: 1 }], all)!, /only be added together/)
})
t('child with junior only (not ticked) is refused', () => {
  assert.notEqual(checkLinkedTickets([{ ticket_type_id: 'j', quantity: 2 }, { ticket_type_id: 'c', quantity: 1 }], all), null)
})
t('2 gold allow 2 children, not 3', () => {
  assert.equal(checkLinkedTickets([{ ticket_type_id: 'g', quantity: 2 }, { ticket_type_id: 'c', quantity: 2 }], all), null)
  assert.match(checkLinkedTickets([{ ticket_type_id: 'g', quantity: 2 }, { ticket_type_id: 'c', quantity: 3 }], all)!, /up to 2/)
})
t('gold + silver add up', () => {
  assert.equal(checkLinkedTickets([{ ticket_type_id: 'g', quantity: 1 }, { ticket_type_id: 's', quantity: 1 }, { ticket_type_id: 'c', quantity: 2 }], all), null)
})
t('per ticket 2 doubles the allowance', () => {
  assert.equal(linkedAllowance(child2, { g: 2 }, all), 4)
  assert.equal(checkLinkedTickets([{ ticket_type_id: 'g', quantity: 2 }, { ticket_type_id: 'c2', quantity: 5 }], all) !== null, true)
})
t('a linked ticket never unlocks another', () => {
  const weird = { id: 'w', name: 'W', requires_ticket_type_ids: ['c'], per_linked_ticket: 1 }
  const m = { ...all, w: weird }
  assert.notEqual(checkLinkedTickets([{ ticket_type_id: 'g', quantity: 1 }, { ticket_type_id: 'c', quantity: 1 }, { ticket_type_id: 'w', quantity: 1 }], m), null)
})
t('an unlocker from another event (not in map) unlocks nothing', () => {
  assert.notEqual(checkLinkedTickets([{ ticket_type_id: 'c', quantity: 1 }], { c: child }), null)
})
t('per ticket defaults and bounds', () => {
  assert.equal(perLinkedTicket({ per_linked_ticket: null }), 1)
  assert.equal(perLinkedTicket({ per_linked_ticket: 0 }), 1)
  assert.equal(perLinkedTicket({ per_linked_ticket: 50 }), 10)
})
t('listed price ignores linked tickets, keeps all when only linked exist', () => {
  assert.deepEqual(listingTicketTypes([gold, child]).map(x => x.id), ['g'])
  assert.deepEqual(listingTicketTypes([child]).map(x => x.id), ['c'])
  assert.deepEqual(listingTicketTypes([gold, junior]).map(x => x.id), ['g', 'j'])
})
t('unlocking names', () => {
  assert.equal(unlockingNames(child, all), 'Gold or Silver')
  assert.equal(unlockingNames({ ...child, requires_ticket_type_ids: ['g', 's', 'j'] }, all), 'Gold, Silver or Junior')
})
console.log(`${n} passed`)
