import { and, eq } from 'drizzle-orm'
import type { Db } from './index.ts'
import { appointment, appointmentStatusChange, type AppointmentStatusValue } from './appointment-schema.ts'
import { withTenant } from './tenant.ts'

export interface AppointmentStatusChangeRow {
  tenantId: string
  appointmentId: string
  from: AppointmentStatusValue
  to: AppointmentStatusValue
  actorId: string
  reason: string
  changedAt: Date
}

/** Driven adapter for the core `AppointmentRepository` port (structurally typed: db does not import core). */
export function makeAppointmentRepository(db: Db) {
  return {
    async findStatus(tenantId: string, appointmentId: string): Promise<AppointmentStatusValue | undefined> {
      const [row] = await withTenant(db, tenantId, (tx) =>
        tx.select({ status: appointment.status }).from(appointment).where(eq(appointment.id, appointmentId)).limit(1),
      )
      return row?.status
    },

    /**
     * Conditional update on the current status + history insert in the same tenant transaction. Under READ
     * COMMITTED a concurrent request blocks on the row lock, then re-checks `status = from` against the
     * committed row and updates nothing, so two requests from the same state never both apply.
     */
    async applyTransition(change: AppointmentStatusChangeRow): Promise<boolean> {
      return withTenant(db, change.tenantId, async (tx) => {
        const moved = await tx
          .update(appointment)
          .set({ status: change.to })
          .where(and(eq(appointment.id, change.appointmentId), eq(appointment.status, change.from)))
          .returning({ id: appointment.id })
        if (moved.length === 0) return false
        await tx.insert(appointmentStatusChange).values({
          tenantId: change.tenantId,
          appointmentId: change.appointmentId,
          fromStatus: change.from,
          toStatus: change.to,
          actorId: change.actorId,
          reason: change.reason,
          changedAt: change.changedAt,
        })
        return true
      })
    },
  }
}

export type AppointmentRepositoryAdapter = ReturnType<typeof makeAppointmentRepository>
