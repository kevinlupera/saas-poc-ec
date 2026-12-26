import type { BusinessRegistration } from '../../../domain/business.ts'
import type { CustomField, SampleService, TemplatePolicies, Terminology } from '../../../domain/template.ts'

/** A business type an owner can pick, with what it preloads. */
export interface BusinessType {
  key: string
  name: string
  terminology: Terminology
  services: SampleService[]
  fields: CustomField[]
  policies: TemplatePolicies
}

/** A business's own configuration: copied from its template, then its own. */
export interface BusinessProfile {
  tenantId: string
  name: string
  slug: string
  /** Its business type (template key), or null when it never chose one: then the lists are empty. */
  templateKey: string | null
  terminology: Terminology | null
  fields: CustomField[]
  policies: TemplatePolicies | null
  services: { id: string; name: string; durationMin: number; hidden: boolean }[]
  /** Whether the type can still change: no appointment yet, cancelled ones included. */
  canChangeTemplate: boolean
}

/** Driven port: owners registering their own business and choosing its type (NA-01). Callers authorize first. */
export interface BusinessOnboarding {
  /** The current version of every vertical template. */
  types(): Promise<BusinessType[]>
  /**
   * One transaction: the organization with `userId` as its owner, its configuration copied from the template's current
   * version, and the free plan (no plan would mean no limits). It becomes the active business of the calling
   * session (`sessionId`) and of the user's sessions that have none, or one they no longer belong to. One per user, also
   * under simultaneous requests (`'already_owner'`: the business they own then goes to those sessions with none).
   */
  register(input: BusinessRegistration & { userId: string; sessionId?: string }): Promise<{ tenantId: string } | 'already_owner' | 'slug_taken' | 'template_not_found'>
  profile(tenantId: string): Promise<BusinessProfile | null>
  /**
   * Replaces the terminology, fields and policies with the template's current version, and the sample services still as
   * the earlier template left them; services the business added or edited stay. Never races a first booking.
   */
  changeTemplate(tenantId: string, templateKey: string): Promise<'ok' | 'tenant_not_found' | 'template_not_found' | 'has_appointments' | 'suspended'>
}
