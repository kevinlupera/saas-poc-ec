import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker'
import {
  AlreadyMemberError,
  AlreadyOwnerError,
  BusinessSlugTakenError,
  ForbiddenError,
  InvalidBusinessError,
  InvalidInvitationError,
  InvalidScheduleError,
  InvalidServiceError,
  LastOwnerError,
  OutsideOpeningHoursError,
  PlanLimitReachedError,
  ProfessionalNotFoundError,
  ProfessionalsOutsideError,
  ServiceNotFoundError,
  TeamTargetNotFoundError,
  TemplateLockedError,
  TemplateNotFoundError,
  TenantNotFoundError,
  TenantSuspendedError,
  TooManyInvitationsError,
  UnauthenticatedError,
  type BookAppointment,
  type ModuleUseCases,
  type OnboardingUseCases,
  type Principal,
  type ScheduleUseCases,
  type ServiceUseCases,
  type TeamUseCases,
} from '@saas/core'
import { planLimitReached, scheduleConflict } from '../utils/endpoints.ts'
import * as apiStatus from './tools/api-status.ts'
import * as bookAppointment from './tools/book-appointment.ts'
import * as businessProfile from './tools/business-profile.ts'
import * as businessTypes from './tools/business-types.ts'
import * as changeBusinessTemplate from './tools/change-business-template.ts'
import * as createService from './tools/create-service.ts'
import * as listServices from './tools/list-services.ts'
import * as me from './tools/me.ts'
import * as registerBusiness from './tools/register-business.ts'
import * as tenantMe from './tools/tenant-me.ts'
import * as tenantModules from './tools/tenant-modules.ts'
import * as updateService from './tools/update-service.ts'
import * as acceptInvitation from './tools/accept-invitation.ts'
import * as cancelInvitation from './tools/cancel-invitation.ts'
import * as changeMemberRole from './tools/change-member-role.ts'
import * as getSchedule from './tools/get-schedule.ts'
import * as inviteMember from './tools/invite-member.ts'
import * as listTeam from './tools/list-team.ts'
import * as myInvitations from './tools/my-invitations.ts'
import * as removeMember from './tools/remove-member.ts'
import * as setOpeningHours from './tools/set-opening-hours.ts'
import * as setProfessionalHours from './tools/set-professional-hours.ts'

/** What a tool knows about the current MCP request. Built by routes/mcp.ts from the verified token. */
export interface ToolContext {
  /** The caller: an agent acting for the token subject, with their current role. Never the token itself. */
  principal: () => Promise<Principal>
  /** Tenant the user consented to (`tenant_id` claim), used when a tool gets no explicit tenant. */
  tokenTenantId?: string
  /** Records the tenant an action targets, for the request log (denied attempts included). */
  setTenant: (tenantId: string) => void
  /** Rule 2 booking use case from the composition root (a fake in tests). */
  bookAppointment: BookAppointment
  /** SA-14 module use cases from the composition root (a fake in tests). */
  modules: Pick<ModuleUseCases, 'enabledKeys'>
  /** NA-01 onboarding use cases from the composition root (a fake in tests). */
  onboarding: OnboardingUseCases
  /** NA-06 service catalog use cases from the composition root (a fake in tests). */
  services: ServiceUseCases
  /** NA-13 team use cases from the composition root (a fake in tests). */
  team: TeamUseCases
  /** NA-14 schedule use cases from the composition root (a fake in tests). */
  schedules: ScheduleUseCases
}

/** Successful result: the value as text and as structured content. */
export function ok(value: object): CallToolResult {
  const text = JSON.stringify(value)
  // Parsed back so structured content is exactly what goes on the wire (no `undefined` keys).
  return { content: [{ type: 'text', text }], structuredContent: JSON.parse(text) as Record<string, unknown> }
}

/**
 * Runs a tool body and turns core auth errors into one generic tool error each, like the HTTP 401/403:
 * wrong tenant, lost membership and missing permission all read `Forbidden`. Any other error is logged
 * and reads `Internal error`, like a 500: the SDK would send its message (hosts, table names) to the agent.
 */
export async function guarded(run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await run()
  } catch (e) {
    if (e instanceof UnauthenticatedError) return { isError: true, content: [{ type: 'text', text: 'Unauthorized' }] }
    if (e instanceof ForbiddenError) return { isError: true, content: [{ type: 'text', text: 'Forbidden' }] }
    console.error(JSON.stringify({ level: 'error', msg: 'mcp tool error', error: e instanceof Error ? (e.stack ?? e.message) : String(e) }))
    return { isError: true, content: [{ type: 'text', text: 'Internal error' }] }
  }
}

/** The onboarding refusals (NA-01) an agent can act on, as the HTTP body would say them; anything else goes on to `guarded`. */
export function onboardingRefusal(e: unknown): CallToolResult {
  const refusal = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] })
  if (e instanceof InvalidBusinessError) return refusal(e.message)
  if (e instanceof TemplateNotFoundError || e instanceof TenantNotFoundError) return refusal('Not found')
  if (e instanceof BusinessSlugTakenError || e instanceof AlreadyOwnerError || e instanceof TemplateLockedError || e instanceof TenantSuspendedError) return refusal(JSON.stringify({ code: e.code, message: e.message }))
  throw e
}

/** The service catalog refusals (NA-06) an agent can act on, as the HTTP body would say them; anything else goes on to `guarded`. */
export function serviceRefusal(e: unknown): CallToolResult {
  const refusal = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] })
  if (e instanceof InvalidServiceError) return refusal(e.message)
  if (e instanceof ServiceNotFoundError) return refusal('Not found')
  if (e instanceof TenantSuspendedError) return refusal(JSON.stringify({ code: e.code, message: e.message }))
  throw e
}

/** The team refusals (NA-13) an agent can act on, as the HTTP body would say them; anything else goes on to `guarded`. */
export function teamRefusal(e: unknown): CallToolResult {
  const refusal = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] })
  if (e instanceof InvalidInvitationError) return refusal(e.message)
  if (e instanceof TeamTargetNotFoundError) return refusal('Not found')
  if (e instanceof PlanLimitReachedError) return refusal(JSON.stringify(planLimitReached(e)))
  if (e instanceof AlreadyMemberError || e instanceof LastOwnerError || e instanceof TooManyInvitationsError || e instanceof TenantSuspendedError) return refusal(JSON.stringify({ code: e.code, message: e.message }))
  throw e
}

/** The schedule refusals (NA-14) an agent can act on, as the HTTP body would say them; anything else goes on to `guarded`. */
export function scheduleRefusal(e: unknown): CallToolResult {
  const refusal = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] })
  if (e instanceof InvalidScheduleError) return refusal(e.message)
  if (e instanceof ProfessionalNotFoundError) return refusal('Not found')
  if (e instanceof OutsideOpeningHoursError || e instanceof ProfessionalsOutsideError) return refusal(JSON.stringify(scheduleConflict(e)))
  if (e instanceof PlanLimitReachedError) return refusal(JSON.stringify(planLimitReached(e)))
  if (e instanceof TenantSuspendedError) return refusal(JSON.stringify({ code: e.code, message: e.message }))
  throw e
}

/** One MCP server per request (stateless transport). Every tool in ./tools is registered here. */
export function createMcpServer(ctx: ToolContext) {
  // Portable, `eval`-free JSON Schema validator.
  const server = new McpServer({ name: 'saas-api', version: '0.1.0' }, { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() })
  apiStatus.register(server)
  me.register(server, ctx)
  tenantMe.register(server, ctx)
  tenantModules.register(server, ctx)
  bookAppointment.register(server, ctx)
  businessTypes.register(server, ctx)
  registerBusiness.register(server, ctx)
  businessProfile.register(server, ctx)
  changeBusinessTemplate.register(server, ctx)
  listServices.register(server, ctx)
  createService.register(server, ctx)
  updateService.register(server, ctx)
  listTeam.register(server, ctx)
  inviteMember.register(server, ctx)
  cancelInvitation.register(server, ctx)
  changeMemberRole.register(server, ctx)
  removeMember.register(server, ctx)
  myInvitations.register(server, ctx)
  acceptInvitation.register(server, ctx)
  getSchedule.register(server, ctx)
  setOpeningHours.register(server, ctx)
  setProfessionalHours.register(server, ctx)
  return server
}
