import { PlanLimitReachedError } from '../../domain/plan.ts'
import type { Principal } from '../../domain/principal.ts'
import { OutsideOpeningHoursError, ProfessionalNotFoundError, ProfessionalsOutsideError, validateWeek, type Schedule } from '../../domain/schedule.ts'
import { TenantSuspendedError } from '../../domain/tenant.ts'
import { ForbiddenError } from '../errors.ts'
import type { ScheduleStore } from '../ports/out/schedule-store.ts'
import { authorizeAction } from './authorize-action.ts'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** Whether the caller sees everyone's agenda or only their own; throws when neither. */
function seesAll(principal: Principal, tenantId: string): boolean {
  try {
    authorizeAction(principal, 'agenda:all', tenantId)
    return true
  } catch (e) {
    if (!(e instanceof ForbiddenError)) throw e
    authorizeAction(principal, 'agenda:own', tenantId)
    return false
  }
}

/** NA-14: whoever changes the business's settings sets the hours; whoever has an agenda reads them. */
export function makeScheduleUseCases(store: ScheduleStore) {
  return {
    /** With `agenda:all`, every professional's hours; with `agenda:own`, only the caller's. */
    async get(principal: Principal, tenantId: string): Promise<Schedule> {
      const all = seesAll(principal, tenantId)
      const schedule = await store.get(tenantId)
      return all ? schedule : { ...schedule, professionals: schedule.professionals.filter((p) => p.userId === principal.id) }
    },

    async setOpening(principal: Principal, tenantId: string, input: { blocks?: unknown }): Promise<Schedule> {
      authorizeAction(principal, 'business:settings', tenantId)
      const result = await store.setOpening(tenantId, validateWeek(input))
      if (result === 'suspended') throw new TenantSuspendedError()
      if ('planLimit' in result) throw new PlanLimitReachedError(result.planLimit)
      if ('outside' in result) throw new ProfessionalsOutsideError(result.outside)
      return result
    },

    async setProfessional(principal: Principal, tenantId: string, professionalId: string, input: { blocks?: unknown }): Promise<Schedule> {
      authorizeAction(principal, 'business:settings', tenantId)
      const blocks = validateWeek(input)
      const result = UUID.test(professionalId) ? await store.setProfessional(tenantId, professionalId, blocks) : 'not_found'
      if (result === 'not_found') throw new ProfessionalNotFoundError('Unknown professional')
      if (result === 'suspended') throw new TenantSuspendedError()
      if ('outsideWeekdays' in result) throw new OutsideOpeningHoursError(result.outsideWeekdays)
      return result
    },
  }
}

export type ScheduleUseCases = ReturnType<typeof makeScheduleUseCases>
