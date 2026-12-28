import {
  BUILT_IN_MODULES,
  BookingTargetNotFoundError,
  ForbiddenError,
  InvalidBookingRequestError,
  InvalidMessageError,
  InvalidModuleError,
  InvalidTemplateError,
  TemplateKeyTakenError,
  TemplateVersionConflictError,
  TemplateNotFoundError,
  ModuleDisabledError,
  ModuleKeyTakenError,
  ModuleNotFoundError,
  InvalidPlanError,
  InvalidTenantChangeError,
  InvalidTenantFilterError,
  PlanCodeTakenError,
  PlanNotFoundError,
  TenantNotFoundError,
  TenantStatusConflictError,
  InvalidTrialPolicyError,
  PlanNotFreeError,
  TrialNotAllowedError,
  InvalidBusinessError,
  BusinessSlugTakenError,
  OwnerNotFoundError,
  OwnerUnverifiedError,
  AlreadyOwnerError,
  TemplateLockedError,
  InvalidProviderError,
  InvalidServiceError,
  InvalidScheduleError,
  OutsideOpeningHoursError,
  ProfessionalNotFoundError,
  ProfessionalsOutsideError,
  AlreadyMemberError,
  InvalidInvitationError,
  LastOwnerError,
  PlanLimitReachedError,
  TeamTargetNotFoundError,
  TenantSuspendedError,
  TooManyInvitationsError,
  ServiceNotFoundError,
  ProviderNotFoundError,
  ProviderNotTestableError,
  InvalidPaymentError,
  PaymentNotFoundError,
  PaymentReferenceTakenError,
  PaymentAlreadyVoidedError,
  UnauthenticatedError,
  type Action,
  type Principal,
} from '@saas/core'
import { createError, setResponseStatus, type H3Event } from 'h3'
import { getContainer } from './container'
import { moduleDisabled, planLimitReached, scheduleConflict, tenantSuspended } from './endpoints'

/** Maps core errors to HTTP. Anything else is a real failure and keeps bubbling up. */
function toHttp(e: unknown): never {
  if (e instanceof UnauthenticatedError) throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  if (e instanceof ForbiddenError) throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
  // One message for a missing professional or service: the tenant is the caller's own, so nothing leaks.
  if (e instanceof BookingTargetNotFoundError) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  if (e instanceof InvalidBookingRequestError) throw createError({ statusCode: 400, statusMessage: 'Bad request' })
  // Platform (staff) errors: only staff reach them, after authorization, so naming the problem leaks nothing.
  if (e instanceof InvalidPlanError || e instanceof InvalidTenantFilterError || e instanceof InvalidTenantChangeError || e instanceof InvalidModuleError || e instanceof InvalidTemplateError || e instanceof InvalidMessageError || e instanceof InvalidTrialPolicyError || e instanceof InvalidBusinessError || e instanceof InvalidProviderError || e instanceof InvalidPaymentError || e instanceof InvalidServiceError || e instanceof InvalidInvitationError || e instanceof InvalidScheduleError)
    throw createError({ statusCode: 400, statusMessage: 'Bad request', message: e.message })
  if (e instanceof PlanNotFoundError || e instanceof TenantNotFoundError || e instanceof ModuleNotFoundError || e instanceof TemplateNotFoundError || e instanceof ProviderNotFoundError || e instanceof PaymentNotFoundError || e instanceof ServiceNotFoundError || e instanceof TeamTargetNotFoundError || e instanceof ProfessionalNotFoundError) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  if (e instanceof PlanCodeTakenError) throw createError({ statusCode: 409, statusMessage: 'Conflict', data: { code: 'plan_code_taken' } })
  if (e instanceof TemplateKeyTakenError) throw createError({ statusCode: 409, statusMessage: 'Conflict', data: { code: 'template_key_taken' } })
  if (e instanceof TemplateVersionConflictError) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: e.message, data: { code: e.code } })
  if (e instanceof ModuleKeyTakenError) throw createError({ statusCode: 409, statusMessage: 'Conflict', data: { code: 'module_key_taken' } })
  // A module that is off for the business (SA-14): which one, so a client can tell it from a missing permission.
  if (e instanceof ModuleDisabledError) throw createError({ statusCode: 403, statusMessage: 'Forbidden', data: moduleDisabled(e) })
  if (e instanceof TenantStatusConflictError) throw createError({ statusCode: 409, statusMessage: 'Conflict', data: { code: e.code } })
  if (e instanceof PlanNotFreeError) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: e.message, data: { code: 'plan_not_free' } })
  if (e instanceof ProviderNotTestableError) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: e.message, data: { code: e.code } })
  if (e instanceof PaymentReferenceTakenError || e instanceof PaymentAlreadyVoidedError) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: e.message, data: { code: e.code } })
  if (e instanceof OwnerUnverifiedError) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: e.message, data: { code: e.code } })
  if (e instanceof BusinessSlugTakenError || e instanceof AlreadyOwnerError || e instanceof TemplateLockedError) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: e.message, data: { code: e.code } })
  if (e instanceof AlreadyMemberError || e instanceof LastOwnerError) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: e.message, data: { code: e.code } })
  if (e instanceof OutsideOpeningHoursError || e instanceof ProfessionalsOutsideError) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: e.message, data: scheduleConflict(e) })
  if (e instanceof TooManyInvitationsError) throw createError({ statusCode: 429, statusMessage: 'Too many requests', message: e.message, data: { code: e.code } })
  if (e instanceof OwnerNotFoundError) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: e.message, data: { code: 'no_owner' } })
  // A suspended business is 409 here, not 423: staff are not the tenant writing, the trial is refused for its state.
  if (e instanceof TrialNotAllowedError) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: e.message, data: { code: e.code } })
  throw e
}

/** Resolve the caller (session cookie or tenant API key) or answer 401. */
export async function requirePrincipal(event: H3Event, rawConfig: unknown) {
  try {
    const container = getContainer(rawConfig)
    const principal = await container.authenticate(event.headers)
    event.context.principalId = principal.id
    event.context.principalKind = principal.kind
    // An API key works only while its business has the `api-access` module (SA-14): turning it off, by plan, by
    // override or for everyone, stops existing keys too, not only new ones.
    if (principal.kind === 'apiKey' && principal.tenantId) await container.modules.requireEnabled(principal.tenantId, BUILT_IN_MODULES.apiAccess)
    return principal
  } catch (e) {
    return toHttp(e)
  }
}

/** Runs endpoint logic and maps core errors to HTTP (401/403). */
export function asHttp<T>(run: () => T): T {
  try {
    return run()
  } catch (e) {
    return toHttp(e)
  }
}

/** Async `asHttp`: awaits the endpoint logic and maps core errors to HTTP (400/401/403/404). */
export async function asHttpAsync<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (e) {
    return toHttp(e)
  }
}

/** `asHttpAsync` for a tenant's write: a suspended tenant (423, SA-03) and a plan limit (402, SA-07) answer with their body. */
export async function asTenantWrite<T>(event: H3Event, run: () => Promise<T>) {
  try {
    return await asHttpAsync(run)
  } catch (e) {
    if (e instanceof TenantSuspendedError) {
      setResponseStatus(event, 423)
      return tenantSuspended(e)
    }
    if (e instanceof PlanLimitReachedError) {
      setResponseStatus(event, 402)
      return planLimitReached(e)
    }
    throw e
  }
}

/** Authorize an already authenticated principal for `action` inside `tenantId`, or answer 403. */
export function assertAllowed(rawConfig: unknown, principal: Principal, action: Action, tenantId: string) {
  try {
    getContainer(rawConfig).authorize(principal, action, tenantId)
  } catch (e) {
    toHttp(e)
  }
}

/** Authenticate and authorize `action` inside `tenantId`: 401 without identity, 403 otherwise. */
export async function requireAccess(event: H3Event, rawConfig: unknown, action: Action, tenantId: string) {
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const principal = await requirePrincipal(event, rawConfig)
  assertAllowed(rawConfig, principal, action, tenantId)
  return principal
}
