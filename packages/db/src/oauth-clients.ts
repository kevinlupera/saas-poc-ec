import { sql } from 'drizzle-orm'
import type { Db } from './index.ts'

/** `metadata.registration` value set on clients created by open dynamic registration. */
const DYNAMIC = 'dynamic'

/**
 * Marks a client as created by open dynamic registration (`POST /oauth2/register` without a session),
 * so `deleteUnusedDynamicClients` can tell it apart from clients created server-side. Keeps any
 * other metadata.
 */
export async function markDynamicClient(db: Db, clientId: string): Promise<void> {
  await db.execute(sql`
    UPDATE oauth_client SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('registration', ${DYNAMIC}::text)
    WHERE client_id = ${clientId}`)
}

/**
 * Deletes OAuth clients marked as dynamically registered (`markDynamicClient`; still no owner user,
 * no reference, not a CIMD document, no `skip_consent`) before `createdBefore` that never got a
 * token. JWT access tokens are not stored, but every token needs a consent first (DCR clients cannot
 * skip it), so "no consent and no stored token" means the client never got one. Clients created
 * server-side are never marked, so they are never deleted, used or not. Returns the deleted client ids.
 */
export async function deleteUnusedDynamicClients(db: Db, createdBefore: Date): Promise<string[]> {
  const { rows } = await db.execute<{ client_id: string }>(sql`
    DELETE FROM oauth_client c
    WHERE c.user_id IS NULL AND c.reference_id IS NULL AND c.client_discovery_id IS NULL
      AND c.skip_consent IS NOT TRUE
      AND c.metadata->>'registration' = ${DYNAMIC}
      AND c.created_at < ${createdBefore.toISOString()}
      AND NOT EXISTS (SELECT 1 FROM oauth_consent x WHERE x.client_id = c.client_id)
      AND NOT EXISTS (SELECT 1 FROM oauth_refresh_token x WHERE x.client_id = c.client_id)
      AND NOT EXISTS (SELECT 1 FROM oauth_access_token x WHERE x.client_id = c.client_id)
    RETURNING c.client_id`)
  return rows.map((r) => r.client_id)
}
