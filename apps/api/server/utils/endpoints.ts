// What each endpoint does once the caller is authenticated. Shared by the HTTP route
// (server/api) and its MCP tool (server/mcp/tools), so both apply the same rules.
// Plain functions: no H3, no Nitro auto-imports. Core errors propagate; each adapter maps them.
import {
  authorizeAction,
  ForbiddenError,
  type BookAppointment,
  type DefaultMessageUseCases,
  type BusinessUseCases,
  type OnboardingUseCases,
  type Provider,
  type ProviderUseCases,
  type StoredTrialPolicy,
  type TrialRunResult,
  type TrialUseCases,
  type StoredDefaultMessage,
  type ModuleDisabledError,
  type ModuleUseCases,
  type TenantModule,
  type Template,
  type TemplateUseCases,
  type Plan,
  type PlanLimitReachedError,
  type TenantSuspendedError,
  type PlanTerms,
  type PlanUseCases,
  type PaymentUseCases,
  type PresentedPayment,
  type Principal,
  type OutsideOpeningHoursError,
  type ProfessionalsOutsideError,
  type Schedule,
  type ScheduleUseCases,
  type Service,
  type ServiceUseCases,
  type TeamUseCases,
  type TenantUseCases,
  type SlotTakenError,
  type SlotUnavailableError,
} from '@saas/core'
import type {
  AcceptedInvitationView,
  AcceptInvitationRequest,
  AssignPlanRequest,
  BusinessProfileView,
  BusinessTypeView,
  ChangeTemplateRequest,
  RegisterBusinessRequest,
  BookAppointmentRequest,
  BookedAppointment,
  BookingConflict,
  CancelledInvitationView,
  ChangeMemberRoleRequest,
  InvitedMemberView,
  InviteMemberRequest,
  MemberChangeView,
  ReceivedInvitationsView,
  ScheduleConflict,
  ScheduleView,
  SetScheduleRequest,
  TeamView,
  CreateModuleRequest,
  DefaultMessageChangeView,
  CreateBusinessRequest,
  ProviderChangeView,
  ProviderRequest,
  ProviderTestResultView,
  ProviderView,
  CreatedBusinessView,
  OwnerInvitationView,
  StartTrialRequest,
  StartedTrial,
  TrialPolicyView,
  TrialRunResultView,
  UpdateTrialPolicyRequest,
  DefaultMessageView,
  UpdateDefaultMessageRequest,
  CreateTemplateRequest,
  PublishTemplateVersionRequest,
  TemplateDetailView,
  TemplateView,
  EnabledModules,
  ModuleDisabled,
  ModuleView,
  SetTenantModuleRequest,
  TenantModuleView,
  UpdateModuleRequest,
  CreatePlanRequest,
  CreateServiceRequest,
  ServiceListView,
  ServiceView,
  UpdateServiceRequest,
  HealthResponse,
  PaymentListView,
  PaymentView,
  RecordPaymentRequest,
  PlanLimitReached,
  PlanTermsInput,
  PlanView,
  PublishPlanVersionRequest,
  TenantDetailView,
  TenantPageView,
  TenantSuspended,
} from '@saas/shared'

export const health = (): HealthResponse => ({ status: 'ok', service: 'saas-api' })

/** GET /api/me: the caller as the platform sees it, without the session's id. */
export const whoAmI = (principal: Principal): Omit<Principal, 'sessionId'> => {
  const caller = { ...principal }
  delete caller.sessionId
  return caller
}

/** GET /api/tenants/{tenantId}/me: the caller inside one tenant. Requires `agenda:own` there. */
export function tenantMe(principal: Principal, tenantId: string) {
  authorizeAction(principal, 'agenda:own', tenantId)
  return { tenantId, kind: principal.kind, role: principal.role, scopes: principal.scopes }
}

/**
 * POST /api/tenants/{tenantId}/appointments: books a professional for a service (rule 2). `agenda:all` books any
 * professional of the tenant; `agenda:own` only the professional linked to the caller's user (an API key has no
 * user, so never). Every denial is the same ForbiddenError.
 */
export async function bookAppointment(book: BookAppointment, principal: Principal, tenantId: string, body: BookAppointmentRequest): Promise<BookedAppointment> {
  let onlyLinkedUserId: string | undefined
  try {
    authorizeAction(principal, 'agenda:all', tenantId)
  } catch (e) {
    if (!(e instanceof ForbiddenError)) throw e
    authorizeAction(principal, 'agenda:own', tenantId)
    onlyLinkedUserId = principal.id
  }
  const booked = await book({
    tenantId,
    professionalId: body.professionalId,
    serviceId: body.serviceId,
    startsAt: new Date(body.startsAt),
    actorId: principal.id,
    onlyLinkedUserId,
  })
  return { ...booked, startsAt: booked.startsAt.toISOString(), endsAt: booked.endsAt.toISOString() }
}

/** The 409 body (and the MCP tool error) for a time that is taken or not offered. */
export const bookingConflict = (e: SlotTakenError | SlotUnavailableError): BookingConflict => ({
  code: e.code,
  message: e.message,
  alternatives: e.alternatives.map((a) => ({ startsAt: a.startsAt.toISOString(), endsAt: a.endsAt.toISOString() })),
})

/** The 402 body (and the MCP tool error) when a write needs more than the tenant's plan allows (SA-07). */
export const planLimitReached = (e: PlanLimitReachedError): PlanLimitReached => ({ code: e.code, limit: e.limit, message: e.message })

// Explicit: the API's typecheck (Nitro's tsconfig) is not strict, so zod infers nullable limits as optional.
const termsOf = (t: PlanTermsInput): PlanTerms => ({
  priceCents: t.priceCents,
  currency: t.currency,
  maxProfessionals: t.maxProfessionals ?? null,
  maxLocations: t.maxLocations ?? null,
  maxBookingsPerMonth: t.maxBookingsPerMonth ?? null,
  whatsappCredits: t.whatsappCredits,
  smsCredits: t.smsCredits,
  modules: t.modules,
})

const planView = (p: Plan): PlanView => ({ ...p, current: { ...p.current, createdAt: p.current.createdAt.toISOString() } })

/** GET /api/platform/plans: every plan with its current terms and subscriber counts. Any staff member. */
export const listPlans = async (plans: PlanUseCases, principal: Principal): Promise<PlanView[]> => (await plans.list(principal)).map(planView)

/** POST /api/platform/plans: a new plan at version 1. Superadmin. */
export const createPlan = async (plans: PlanUseCases, principal: Principal, body: CreatePlanRequest): Promise<PlanView> =>
  planView(await plans.create(principal, { code: body.code, name: body.name, terms: termsOf(body.terms) }))

/** PUT /api/platform/plans/{planId}: publishes a new version; tenants keep theirs until migrated. Superadmin. */
export const publishPlanVersion = async (plans: PlanUseCases, principal: Principal, planId: string, body: PublishPlanVersionRequest): Promise<PlanView> =>
  planView(await plans.publishVersion(principal, planId, { name: body.name, terms: termsOf(body.terms) }))

/** POST /api/platform/plans/{planId}/migrations: moves tenants on older versions to the current one. Superadmin. */
export const migratePlanSubscribers = (plans: PlanUseCases, principal: Principal, planId: string, body: { reason: string }) =>
  plans.migrateSubscribers(principal, planId, body)

/** PUT /api/platform/tenants/{tenantId}/plan: puts a tenant on a plan's current version. Superadmin. */
export async function assignTenantPlan(plans: PlanUseCases, principal: Principal, tenantId: string, body: AssignPlanRequest) {
  await plans.assignPlan(principal, tenantId, body)
  return { tenantId, planId: body.planId }
}

/** GET /api/platform/tenants: one page of tenants with plan, status, vertical and owner (SA-01). Any staff member. */
export async function listTenants(tenants: TenantUseCases, principal: Principal, query: Record<string, unknown>): Promise<TenantPageView> {
  const page = await tenants.list(principal, query)
  return { ...page, items: page.items.map((t) => ({ ...t, createdAt: t.createdAt.toISOString() })) }
}

/** GET /api/platform/tenants/{tenantId}: usage against the plan, staff, last access and plan history (SA-02). Any staff member. */
export async function tenantDetail(tenants: TenantUseCases, principal: Principal, tenantId: string): Promise<TenantDetailView> {
  const d = await tenants.detail(principal, tenantId)
  return {
    ...d,
    createdAt: d.createdAt.toISOString(),
    usage: { ...d.usage, monthStart: d.usage.monthStart.toISOString() },
    staff: d.staff.map((m) => ({ ...m, joinedAt: m.joinedAt.toISOString() })),
    lastAccessAt: d.lastAccessAt?.toISOString() ?? null,
    trial: { endsAt: d.trial.endsAt?.toISOString() ?? null, used: d.trial.used },
    statusHistory: d.statusHistory.map((h) => ({ ...h, at: h.at.toISOString() })),
    subscriptionHistory: d.subscriptionHistory.map((h) => ({ ...h, at: h.at.toISOString() })),
  }
}

/** The 423 body (and the MCP tool error) when a suspended tenant tries to write (SA-03). */
export const tenantSuspended = (e: TenantSuspendedError): TenantSuspended => ({ code: e.code, message: e.message })

/** POST /api/platform/tenants/{tenantId}/suspension: the tenant turns read-only; nothing is deleted (SA-03). Superadmin. */
export async function suspendTenant(tenants: TenantUseCases, principal: Principal, tenantId: string, body: { reason: string }) {
  await tenants.suspend(principal, tenantId, body)
  return { tenantId, status: 'suspended' as const }
}

/** POST /api/platform/tenants/{tenantId}/reactivation: lifts a suspension (SA-03). Superadmin. */
export async function reactivateTenant(tenants: TenantUseCases, principal: Principal, tenantId: string, body: { reason: string }) {
  await tenants.reactivate(principal, tenantId, body)
  return { tenantId, status: 'reactivated' as const }
}

const paymentView = (p: PresentedPayment): PaymentView => ({
  ...p,
  recordedAt: p.recordedAt.toISOString(),
  voided: p.voided && { ...p.voided, at: p.voided.at.toISOString() },
})

/** GET /api/platform/tenants/{tenantId}/payments: what the tenant paid the platform (SA-18). Any staff member; soporte masked by the core. */
export async function listPayments(payments: PaymentUseCases, principal: Principal, tenantId: string): Promise<PaymentListView> {
  const { visibility, items } = await payments.list(principal, tenantId)
  return { visibility, items: items.map(paymentView) }
}

/** POST /api/platform/tenants/{tenantId}/payments: records a payment received outside the platform. Finanzas and superadmin. */
export const recordPayment = async (payments: PaymentUseCases, principal: Principal, tenantId: string, body: RecordPaymentRequest): Promise<PaymentView> =>
  paymentView(await payments.record(principal, tenantId, body))

/** POST /api/platform/tenants/{tenantId}/payments/{paymentId}/void: marks one recorded by mistake. Finanzas and superadmin. */
export const voidPayment = async (payments: PaymentUseCases, principal: Principal, tenantId: string, paymentId: string, body: { reason: string }): Promise<PaymentView> =>
  paymentView(await payments.void(principal, tenantId, paymentId, body))

/** GET /api/platform/modules: the module catalog (SA-14). Any staff member. */
export const listModules = (modules: ModuleUseCases, principal: Principal): Promise<ModuleView[]> => modules.list(principal)

/** POST /api/platform/modules: adds a module to the catalog. Superadmin. */
export const createModule = (modules: ModuleUseCases, principal: Principal, body: CreateModuleRequest): Promise<ModuleView> =>
  modules.create(principal, { key: body.key, name: body.name, description: body.description, stage: body.stage })

/** PUT /api/platform/modules/{key}: renames a module or moves it between general, beta and disabled. Superadmin. */
export const updateModule = (modules: ModuleUseCases, principal: Principal, key: string, body: UpdateModuleRequest): Promise<ModuleView> =>
  modules.update(principal, key, { name: body.name, ...(body.description === undefined ? {} : { description: body.description }), stage: body.stage })

const tenantModuleView = (m: TenantModule): TenantModuleView => ({ ...m, override: m.override ? { ...m.override, at: m.override.at.toISOString() } : null })

/** GET /api/platform/tenants/{tenantId}/modules: every module, whether it is on for the business and why. Any staff member. */
export const tenantModules = async (modules: ModuleUseCases, principal: Principal, tenantId: string): Promise<TenantModuleView[]> =>
  (await modules.forTenant(principal, tenantId)).map(tenantModuleView)

/** PUT /api/platform/tenants/{tenantId}/modules/{key}: turns a module on (beta access) or off for one business, or back to its plan. Superadmin. */
export const setTenantModule = async (modules: ModuleUseCases, principal: Principal, tenantId: string, key: string, body: SetTenantModuleRequest): Promise<TenantModuleView[]> =>
  (await modules.setForTenant(principal, tenantId, key, { enabled: body.enabled ?? null, reason: body.reason })).map(tenantModuleView)

/** GET /api/tenants/{tenantId}/modules: the business's enabled modules, so its panel hides the rest. Any member. */
export const enabledModules = async (modules: Pick<ModuleUseCases, 'enabledKeys'>, principal: Principal, tenantId: string): Promise<EnabledModules> => ({
  tenantId,
  modules: await modules.enabledKeys(principal, tenantId),
})

/** The 403 body when a request needs a module the business does not have on (SA-14). */
export const moduleDisabled = (e: ModuleDisabledError): ModuleDisabled => ({ code: e.code, module: e.module, message: e.message })

const templateView = (t: Template): TemplateView => ({ ...t, current: { ...t.current, createdAt: t.current.createdAt.toISOString() } })

/** GET /api/platform/templates: every vertical template with its current version (SA-13). Any staff member. */
export const listTemplates = async (templates: TemplateUseCases, principal: Principal): Promise<TemplateView[]> => (await templates.list(principal)).map(templateView)

/** GET /api/platform/templates/{templateId}: one template and its versions. Any staff member. */
export async function templateDetail(templates: TemplateUseCases, principal: Principal, templateId: string): Promise<TemplateDetailView> {
  const t = await templates.get(principal, templateId)
  return { ...templateView(t), versions: t.versions.map((v) => ({ ...v, createdAt: v.createdAt.toISOString() })) }
}

/** POST /api/platform/templates: a new template at version 1. Superadmin. */
export const createTemplate = async (templates: TemplateUseCases, principal: Principal, body: CreateTemplateRequest): Promise<TemplateView> =>
  templateView(await templates.create(principal, { key: body.key, name: body.name, content: body.content }))

/** PUT /api/platform/templates/{templateId}: publishes the next version; businesses keep theirs. Superadmin. */
export const publishTemplateVersion = async (templates: TemplateUseCases, principal: Principal, templateId: string, body: PublishTemplateVersionRequest): Promise<TemplateView> =>
  templateView(await templates.publishVersion(principal, templateId, { name: body.name, content: body.content, baseVersionId: body.baseVersionId }))

const defaultMessageView = (m: StoredDefaultMessage): DefaultMessageView => ({ ...m, updatedAt: m.updatedAt.toISOString() })

/** GET /api/platform/messages: every default message, Spanish and English (SA-15). Any staff member. */
export const listDefaultMessages = async (messages: DefaultMessageUseCases, principal: Principal): Promise<DefaultMessageView[]> =>
  (await messages.list(principal)).map(defaultMessageView)

/** PUT /api/platform/messages/{kind}/{locale}: replaces one default message, audited. Superadmin. */
export const updateDefaultMessage = async (messages: DefaultMessageUseCases, principal: Principal, kind: string, locale: string, body: UpdateDefaultMessageRequest): Promise<DefaultMessageView> =>
  defaultMessageView(await messages.update(principal, { kind, locale, subject: body.subject, body: body.body }))

/** GET /api/platform/messages/{kind}/{locale}/history: every text one default message has had, newest first. Any staff member. */
export const defaultMessageHistory = async (messages: DefaultMessageUseCases, principal: Principal, kind: string, locale: string): Promise<DefaultMessageChangeView[]> =>
  (await messages.history(principal, { kind, locale })).map((h) => ({ ...h, at: h.at.toISOString() }))

// SA-08: free plan and trial.
const trialPolicyView = (p: StoredTrialPolicy): TrialPolicyView => ({ ...p, updatedAt: p.updatedAt.toISOString() })

export const trialPolicy = async (trials: TrialUseCases, principal: Principal): Promise<TrialPolicyView> => trialPolicyView(await trials.policy(principal))

export const updateTrialPolicy = async (trials: TrialUseCases, principal: Principal, body: UpdateTrialPolicyRequest): Promise<TrialPolicyView> =>
  trialPolicyView(await trials.setPolicy(principal, body))

export async function startTrial(trials: TrialUseCases, principal: Principal, tenantId: string, body: StartTrialRequest): Promise<StartedTrial> {
  const { endsAt } = await trials.startTrial(principal, tenantId, body)
  return { tenantId, endsAt: endsAt.toISOString() }
}

export const runTrials = (trials: TrialUseCases, principal: Principal): Promise<TrialRunResultView> => trials.run(principal) satisfies Promise<TrialRunResult>

// SA-05: assisted business creation.
export const createBusiness = (businesses: BusinessUseCases, principal: Principal, body: CreateBusinessRequest): Promise<CreatedBusinessView> => businesses.create(principal, body)

export const resendOwnerInvitation = (businesses: BusinessUseCases, principal: Principal, tenantId: string): Promise<OwnerInvitationView> =>
  businesses.resendInvitation(principal, tenantId)

// NA-01: owners register their business and choose its type.
export const businessTypes = async (onboarding: Pick<OnboardingUseCases, 'types'>, principal: Principal): Promise<{ types: BusinessTypeView[] }> => ({ types: await onboarding.types(principal) })

export const registerBusiness = (onboarding: Pick<OnboardingUseCases, 'register'>, principal: Principal, body: RegisterBusinessRequest): Promise<{ tenantId: string }> => onboarding.register(principal, body)

export const businessProfile = (onboarding: Pick<OnboardingUseCases, 'profile'>, principal: Principal, tenantId: string): Promise<BusinessProfileView> => onboarding.profile(principal, tenantId)

export const changeBusinessTemplate = (onboarding: Pick<OnboardingUseCases, 'changeTemplate'>, principal: Principal, tenantId: string, body: ChangeTemplateRequest): Promise<BusinessProfileView> =>
  onboarding.changeTemplate(principal, tenantId, body)

// NA-06: the business's service catalog, for the business itself (clients only ever get core's `clientServices`).
const serviceView = (s: Service): ServiceView => ({ ...s, archivedAt: s.archivedAt?.toISOString() ?? null })

export const listServices = async (services: Pick<ServiceUseCases, 'list'>, principal: Principal, tenantId: string, includeArchived: boolean): Promise<ServiceListView> => ({
  services: (await services.list(principal, tenantId, { includeArchived })).map(serviceView),
})

export const createService = async (services: Pick<ServiceUseCases, 'create'>, principal: Principal, tenantId: string, body: CreateServiceRequest): Promise<ServiceView> =>
  serviceView(await services.create(principal, tenantId, body))

export const updateService = async (services: Pick<ServiceUseCases, 'update'>, principal: Principal, tenantId: string, serviceId: string, body: UpdateServiceRequest): Promise<ServiceView> =>
  serviceView(await services.update(principal, tenantId, serviceId, body))

// NA-13: the team of a business.
export async function listTeam(team: Pick<TeamUseCases, 'team'>, principal: Principal, tenantId: string): Promise<TeamView> {
  const t = await team.team(principal, tenantId)
  return {
    ...t,
    members: t.members.map((m) => ({ ...m, joinedAt: m.joinedAt.toISOString() })),
    invitations: t.invitations.map((i) => ({ ...i, expiresAt: i.expiresAt.toISOString() })),
  }
}

export async function inviteMember(team: Pick<TeamUseCases, 'invite'>, principal: Principal, tenantId: string, body: InviteMemberRequest): Promise<InvitedMemberView> {
  const invited = await team.invite(principal, tenantId, body)
  return { ...invited, expiresAt: invited.expiresAt.toISOString() }
}

export async function cancelInvitation(team: Pick<TeamUseCases, 'cancel'>, principal: Principal, tenantId: string, invitationId: string): Promise<CancelledInvitationView> {
  await team.cancel(principal, tenantId, invitationId)
  return { id: invitationId, status: 'cancelled' }
}

export const changeMemberRole = (team: Pick<TeamUseCases, 'changeRole'>, principal: Principal, tenantId: string, memberId: string, body: ChangeMemberRoleRequest): Promise<MemberChangeView> =>
  team.changeRole(principal, tenantId, memberId, body)

export const removeMember = (team: Pick<TeamUseCases, 'remove'>, principal: Principal, tenantId: string, memberId: string): Promise<MemberChangeView> => team.remove(principal, tenantId, memberId)

export const receivedInvitations = async (team: Pick<TeamUseCases, 'received'>, principal: Principal): Promise<ReceivedInvitationsView> => ({
  invitations: (await team.received(principal)).map((i) => ({ ...i, expiresAt: i.expiresAt.toISOString() })),
})

export const acceptInvitation = (team: Pick<TeamUseCases, 'accept'>, principal: Principal, body: AcceptInvitationRequest): Promise<AcceptedInvitationView> => team.accept(principal, body.invitationId)

// NA-14: weekly hours of the business and its professionals.
const scheduleView = (s: Schedule): ScheduleView => ({ ...s, professionals: s.professionals.map(({ id, name, blocks }) => ({ id, name, blocks })) })

export const getSchedule = async (schedules: Pick<ScheduleUseCases, 'get'>, principal: Principal, tenantId: string): Promise<ScheduleView> => scheduleView(await schedules.get(principal, tenantId))

export const setOpeningHours = async (schedules: Pick<ScheduleUseCases, 'setOpening'>, principal: Principal, tenantId: string, body: SetScheduleRequest): Promise<ScheduleView> =>
  scheduleView(await schedules.setOpening(principal, tenantId, body))

export const setProfessionalHours = async (schedules: Pick<ScheduleUseCases, 'setProfessional'>, principal: Principal, tenantId: string, professionalId: string, body: SetScheduleRequest): Promise<ScheduleView> =>
  scheduleView(await schedules.setProfessional(principal, tenantId, professionalId, body))

/** The 409 body (and the MCP tool error) for hours outside the opening hours. */
export const scheduleConflict = (e: OutsideOpeningHoursError | ProfessionalsOutsideError): ScheduleConflict => ({
  code: e.code,
  message: e.message,
  weekdays: e.code === 'outside_opening_hours' ? e.weekdays : [],
  professionals: e.code === 'professionals_outside' ? e.professionals : [],
})

// SA-17: global providers. Never a secret: hints only.
const providerView = (p: Provider): ProviderView => ({ ...p, updatedAt: p.updatedAt.toISOString() })

export const listProviders = async (providers: ProviderUseCases, principal: Principal): Promise<ProviderView[]> => (await providers.list(principal)).map(providerView)

export const createProvider = async (providers: ProviderUseCases, principal: Principal, body: ProviderRequest): Promise<ProviderView> =>
  providerView(await providers.create(principal, body))

export const updateProvider = async (providers: ProviderUseCases, principal: Principal, id: string, body: ProviderRequest): Promise<ProviderView> =>
  providerView(await providers.update(principal, id, body))

export const providerHistory = async (providers: ProviderUseCases, principal: Principal, id: string): Promise<ProviderChangeView[]> =>
  (await providers.history(principal, id)).map((c) => ({ ...c, at: c.at.toISOString() }))

export const testProvider = (providers: ProviderUseCases, principal: Principal, id: string, body: { to: string }): Promise<ProviderTestResultView> => providers.test(principal, id, body)
