import type { Template, TemplateContent } from '../../../domain/template.ts'

/** One published version, newest first in `TemplateDetail.versions`. */
export interface TemplateVersionSummary {
  id: string
  version: number
  createdAt: Date
  /** Who published it: the staff member's email, or their id if the user is gone. */
  actor: string
}

export interface TemplateDetail extends Template {
  versions: TemplateVersionSummary[]
}

/**
 * Driven port: vertical templates (SA-13) and their versions. Platform data: callers authorize first (the template
 * use cases do). Versions are immutable: a business keeps the version it was created from.
 */
export interface TemplateCatalog {
  list(): Promise<Template[]>
  get(templateId: string): Promise<TemplateDetail | 'not_found'>
  /** Creates a template with its first version, or `'key_taken'`. */
  create(input: { key: string; name: string; content: TemplateContent; actorId: string }): Promise<Template | 'key_taken'>
  /** Publishes the next version and makes it current. Businesses keep the version they were created from. */
  /** `stale` when the current version is no longer `baseVersionId`, the one the editor started from. */
  publishVersion(templateId: string, input: { name: string; content: TemplateContent; baseVersionId: string; actorId: string }): Promise<Template | 'not_found' | 'stale'>
}
