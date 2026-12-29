// Shared seeding for database tests: a location with a professional and a service, inserted as the app role
// inside the tenant (so RLS applies, as in production).
import type pg from 'pg'
import { schema, withTenant, type Db } from '../src/index.ts'

export interface Agenda {
  locationId: string
  professionalId: string
  serviceId: string
}

export interface AgendaOptions {
  timeZone?: string
  /** Weekly blocks of the location and the professional, applied to every weekday. */
  hours?: { start: string; end: string }[]
  durationMin?: number
  bufferBeforeMin?: number
  bufferAfterMin?: number
  userId?: string | null
}

/** Seeds one location, one professional and one service in `tenantId`. */
export async function seedAgenda(db: Db, tenantId: string, opts: AgendaOptions = {}): Promise<Agenda> {
  return withTenant(db, tenantId, async (tx) => {
    const [loc] = await tx
      .insert(schema.location)
      .values({ tenantId, name: 'Main', timeZone: opts.timeZone ?? 'America/Guayaquil' })
      .returning({ id: schema.location.id })
    const [pro] = await tx
      .insert(schema.professional)
      .values({ tenantId, locationId: loc!.id, name: 'Ana', userId: opts.userId ?? null })
      .returning({ id: schema.professional.id })
    const [svc] = await tx
      .insert(schema.service)
      .values({ tenantId, name: 'Cut', durationMin: opts.durationMin ?? 30, bufferBeforeMin: opts.bufferBeforeMin ?? 0, bufferAfterMin: opts.bufferAfterMin ?? 0 })
      .returning({ id: schema.service.id })
    const hours = opts.hours ?? []
    for (let weekday = 0; weekday < 7 && hours.length; weekday++) {
      await tx.insert(schema.scheduleRule).values(hours.map((h) => ({ tenantId, locationId: loc!.id, weekday, startTime: h.start, endTime: h.end })))
      await tx.insert(schema.professionalHours).values(hours.map((h) => ({ tenantId, professionalId: pro!.id, weekday, startTime: h.start, endTime: h.end })))
    }
    return { locationId: loc!.id, professionalId: pro!.id, serviceId: svc!.id }
  })
}

/**
 * Test cleanup only, as the owner: replica mode skips the append-only trigger of the status history
 * (superuser maintenance path). Deletes in foreign-key order.
 */
export async function cleanupTenants(owner: pg.Client, tenants: string[]): Promise<void> {
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  for (const table of ['appointment_status_change', 'appointment', 'professional_hours', 'professional', 'service', 'schedule_rule', 'location', 'business_profile']) {
    await owner.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1)`, [tenants])
  }
  await owner.query('COMMIT')
}
