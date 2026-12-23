import type { Principal } from '../../domain/principal.ts'
import {
  InvalidTemplateError,
  TemplateKeyTakenError,
  TemplateNotFoundError,
  TemplateVersionConflictError,
  validateTemplateContent,
  validateTemplateIdentity,
  type Template,
  type TemplateContent,
} from '../../domain/template.ts'
import type { ModuleCatalog } from '../ports/out/module-catalog.ts'
import type { TemplateCatalog, TemplateDetail } from '../ports/out/template-catalog.ts'
import { authorizePlatformAction } from './authorize-platform-action.ts'

/**
 * SA-13: vertical templates. Every staff member reads them; only `platform:templates:manage` creates them or
 * publishes a version. A version never changes once published, so businesses created from it keep their setup.
 */
export function makeTemplateUseCases(catalog: TemplateCatalog, modules: Pick<ModuleCatalog, 'list'>) {
  // Like plans: a template's modules must exist, or businesses created from it would quietly get nothing.
  const checked = async (input: unknown): Promise<TemplateContent> => {
    const content = validateTemplateContent(input)
    const known = new Set((await modules.list()).map((m) => m.key))
    const unknown = content.modules.filter((m) => !known.has(m))
    if (unknown.length) throw new InvalidTemplateError(`modules not in the catalog: ${unknown.join(', ')}`)
    return content
  }

  return {
    async list(principal: Principal): Promise<Template[]> {
      authorizePlatformAction(principal, 'platform:tenants:read')
      return catalog.list()
    },

    async get(principal: Principal, templateId: string): Promise<TemplateDetail> {
      authorizePlatformAction(principal, 'platform:tenants:read')
      const template = await catalog.get(templateId)
      if (template === 'not_found') throw new TemplateNotFoundError('Unknown template')
      return template
    },

    async create(principal: Principal, input: { key: unknown; name: unknown; content: unknown }): Promise<Template> {
      authorizePlatformAction(principal, 'platform:templates:manage')
      const identity = validateTemplateIdentity(input)
      const created = await catalog.create({ ...identity, content: await checked(input.content), actorId: principal.id })
      if (created === 'key_taken') throw new TemplateKeyTakenError(`A template for ${identity.key} exists`)
      return created
    },

    /** Publishes from `baseVersionId`, the version the editor opened: if another was published since, it refuses. */
    async publishVersion(principal: Principal, templateId: string, input: { name: unknown; content: unknown; baseVersionId: unknown }): Promise<Template> {
      authorizePlatformAction(principal, 'platform:templates:manage')
      const { name } = validateTemplateIdentity({ key: 'unchanged', name: input.name })
      if (typeof input.baseVersionId !== 'string' || !input.baseVersionId) throw new InvalidTemplateError('baseVersionId is required: the version the change starts from')
      const published = await catalog.publishVersion(templateId, { name, content: await checked(input.content), baseVersionId: input.baseVersionId, actorId: principal.id })
      if (published === 'not_found') throw new TemplateNotFoundError('Unknown template')
      if (published === 'stale') throw new TemplateVersionConflictError()
      return published
    },
  }
}

export type TemplateUseCases = ReturnType<typeof makeTemplateUseCases>
