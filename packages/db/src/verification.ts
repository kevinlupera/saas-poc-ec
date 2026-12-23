import { and, eq, like } from 'drizzle-orm'
import { verification } from './auth-schema.ts'
import type { Db } from './index.ts'

/**
 * Deletes a user's unused password links (Better Auth `reset-password:<token>` verification values, stored as Better
 * Auth stores them: the token in `identifier`, the user id in `value`). Used before a new owner invitation and after a
 * password is set, so an older email can never reset the password again.
 */
export async function revokePasswordResetTokens(db: Pick<Db, 'delete'>, userId: string): Promise<void> {
  await db.delete(verification).where(and(eq(verification.value, userId), like(verification.identifier, 'reset-password:%')))
}
