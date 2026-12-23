// Bootstraps the first platform superadmin (later ones are managed from /admin). Run with the OWNER
// connection (DATABASE_URL): `pnpm --filter @saas/db db:superadmin <email>`. The account must exist and
// have its email verified; it gets platform access only after enrolling 2FA.
import pg from 'pg'

const email = process.argv[2]
if (!email) {
  console.error('usage: pnpm --filter @saas/db db:superadmin <email>')
  process.exit(1)
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas' })
await client.connect()
try {
  const { rowCount } = await client.query(`UPDATE "user" SET role = 'superadmin' WHERE email = $1 AND email_verified`, [email.toLowerCase()])
  if (!rowCount) throw new Error('No verified account with that email')
  // A role change applies from the next sign-in, like `/admin/set-role`, which also forgets the devices the user
  // trusted: one trusted before the promotion would skip TOTP for 30 days (Better Auth's `trust-device-*` rows).
  await client.query(`DELETE FROM session WHERE user_id = (SELECT id FROM "user" WHERE email = $1)`, [email.toLowerCase()])
  await client.query(`DELETE FROM verification WHERE value = (SELECT id FROM "user" WHERE email = $1) AND identifier LIKE 'trust-device-%'`, [email.toLowerCase()])
  console.log('superadmin set; sign in again and enroll 2FA')
} finally {
  await client.end()
}
