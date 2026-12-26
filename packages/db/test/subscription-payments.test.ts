// Integration test (SA-18): payments businesses made to the platform. Needs the local Postgres (`docker compose up -d`,
// `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db db:app-role`). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { createDb, makeSubscriptionPayments, type NewPaymentRow } from '../src/index.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

const owner = new pg.Client({ connectionString: OWNER_URL })
// Two clients: `createDb` pools one connection each, and the race below needs two.
const app = createDb(APP_URL)
const other = createDb(APP_URL)
const payments = makeSubscriptionPayments(app)
const orgs: string[] = []
const fin = `u-${randomUUID()}`

async function org() {
  const id = `org-${randomUUID()}`
  await owner.query('INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $1, $1, now())', [id])
  orgs.push(id)
  return id
}
const payment = (over: Partial<NewPaymentRow> = {}): NewPaymentRow => ({
  amountCents: 1900,
  currency: 'USD',
  method: 'transfer',
  paidOn: '2026-12-20',
  reference: 'TRX00987654',
  payerName: 'Ana',
  note: null,
  actorId: fin,
  ...over,
})
async function recorded(tenantId: string, over: Partial<NewPaymentRow> = {}) {
  const row = await payments.record(tenantId, payment(over))
  if (typeof row === 'string') throw new Error(row)
  return row
}

before(async () => {
  await owner.connect()
  await owner.query('INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ($1, $1, $2, true, now(), now())', [fin, `${fin}@example.test`])
})

after(async () => {
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  await owner.query('DELETE FROM subscription_payment WHERE organization_id = ANY($1)', [orgs])
  await owner.query('DELETE FROM organization WHERE id = ANY($1)', [orgs])
  await owner.query('DELETE FROM "user" WHERE id = $1', [fin])
  await owner.query('COMMIT')
  await owner.end()
  await app.$client.end()
  await other.$client.end()
})

test('records and lists newest first, per tenant, with the staff email', async () => {
  const [a, b] = [await org(), await org()]
  await recorded(a, { paidOn: '2026-11-20', reference: 'NOV' })
  await recorded(a, { paidOn: '2026-12-20', reference: 'DEC' })
  await recorded(b, { reference: 'DEC' })
  const list = await payments.list(a)
  if (list === 'not_found') throw new Error('expected the tenant')
  assert.deepEqual(list.map((p) => [p.paidOn, p.reference, p.recordedBy, p.voided]), [
    ['2026-12-20', 'DEC', `${fin}@example.test`, null],
    ['2026-11-20', 'NOV', `${fin}@example.test`, null],
  ])
  assert.equal(await payments.list('nope'), 'not_found')
  assert.equal(await payments.record('nope', payment()), 'not_found')
})

test('one transfer recorded twice at once is stored once; cash without a reference repeats', async () => {
  const t = await org()
  const results = await Promise.all([payments.record(t, payment()), makeSubscriptionPayments(other).record(t, payment())])
  assert.equal(results.filter((r) => r === 'reference_taken').length, 1)
  await recorded(t, { method: 'cash', reference: null })
  await recorded(t, { method: 'cash', reference: null })
  assert.equal((await payments.list(t)).length, 3)
})

test('void: once, only through its own tenant, and the reference can be recorded again', async () => {
  const [t, stranger] = [await org(), await org()]
  const wrong = await recorded(t, { amountCents: 190 })
  const input = { actorId: fin, reason: 'typo' }
  assert.equal(await payments.void(stranger, wrong.id, input), 'not_found')
  assert.equal(await payments.void(t, 'not-a-uuid', input), 'not_found')
  assert.equal(await payments.void(t, randomUUID(), input), 'not_found')
  const voided = await payments.void(t, wrong.id, input)
  if (typeof voided === 'string') throw new Error(voided)
  assert.deepEqual([voided.voided?.by, voided.voided?.reason], [`${fin}@example.test`, 'typo'])
  assert.equal(await payments.void(t, wrong.id, input), 'already_voided')
  assert.equal((await recorded(t)).amountCents, 1900)
})

test('Postgres keeps the record: no rewrite, no delete, no undoing a void', async () => {
  const t = await org()
  const { id } = await recorded(t)
  const rejected = (sql: string) => assert.rejects(owner.query(sql, [id]), /append-only/, sql)
  await rejected('UPDATE subscription_payment SET amount_cents = 1 WHERE id = $1')
  // A void cannot carry another change with it.
  await rejected("UPDATE subscription_payment SET voided_at = now(), voided_by = 'x', void_reason = 'x', amount_cents = 1 WHERE id = $1")
  await rejected('DELETE FROM subscription_payment WHERE id = $1')
  await assert.rejects(owner.query('TRUNCATE subscription_payment'), /append-only/)
  await payments.void(t, id, { actorId: fin, reason: 'typo' })
  await rejected('UPDATE subscription_payment SET voided_at = NULL, voided_by = NULL, void_reason = NULL WHERE id = $1')
  await rejected("UPDATE subscription_payment SET void_reason = 'other' WHERE id = $1")
})

test('Postgres requires a reference unless the payment is in cash', async () => {
  const t = await org()
  await assert.rejects(payments.record(t, payment({ reference: null })))
  await assert.rejects(payments.record(t, payment({ method: 'cash', reference: ' ' })))
})

test('Postgres stores references in one spelling, so the duplicate check cannot be typed around', async () => {
  const t = await org()
  await recorded(t)
  for (const reference of ['trx00987654', 'TRX 00987654', 'TRX-00987654']) {
    await assert.rejects(
      owner.query("INSERT INTO subscription_payment (organization_id, amount_cents, currency, method, paid_on, reference, recorded_by) VALUES ($1, 1900, 'USD', 'transfer', '2026-12-20', $2, 'x')", [t, reference]),
      { constraint: 'subscription_payment_reference_normalized_check' },
      reference,
    )
  }
})
