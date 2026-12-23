import type { DefaultMessage, MessageKind, MessageLocale } from '../../../domain/message.ts'

export interface StoredDefaultMessage extends DefaultMessage {
  updatedAt: Date
  /** Who last changed it: the staff member's email, their id if the user is gone, or `migration` for the seed. */
  updatedBy: string
}

/**
 * Driven port: the platform's default messages (SA-15), one per kind and language, and the audit of each change.
 * Platform data: callers authorize first (the use cases do).
 */
export interface DefaultMessages {
  /** Every default message, by kind then language. */
  list(): Promise<StoredDefaultMessage[]>
  /** Replaces one message and records the change (who, when, the new text). */
  update(message: DefaultMessage & { actorId: string }): Promise<StoredDefaultMessage>
  /** Earlier texts of one message, newest first. */
  history(kind: MessageKind, locale: MessageLocale): Promise<{ subject: string; body: string; actor: string; at: Date }[]>
}
