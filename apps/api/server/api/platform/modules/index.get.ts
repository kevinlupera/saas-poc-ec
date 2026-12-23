defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'listModules',
    summary: 'List the module catalog',
    description:
      'Platform staff only (any staff role with a verified second factor). Every module by key. `general`: on for businesses whose plan lists it (and for those without a plan yet). `beta`: on only for businesses given access. `disabled`: off for everyone.',
    security: [{ sessionCookie: [] }],
    responses: {
      200: { description: 'Modules by key', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Module' } } } } },
      401: { description: 'No valid session' },
      403: { description: 'Not platform staff, or staff without a verified second factor' },
    },
    $global: {
      components: {
        schemas: {
          Module: {
            type: 'object',
            required: ['key', 'name', 'description', 'stage'],
            properties: {
              key: { type: 'string', description: '2 to 40 lower case letters, digits or dashes; plans list modules by key' },
              name: { type: 'string' },
              description: { type: 'string' },
              stage: { type: 'string', enum: ['general', 'beta', 'disabled'] },
            },
          },
          TenantModule: {
            type: 'object',
            description: 'A module as it stands for one business',
            required: ['key', 'name', 'description', 'stage', 'enabled', 'source', 'override'],
            properties: {
              key: { type: 'string' },
              name: { type: 'string' },
              description: { type: 'string' },
              stage: { type: 'string', enum: ['general', 'beta', 'disabled'] },
              enabled: { type: 'boolean' },
              source: {
                type: 'string',
                enum: ['plan', 'no_plan', 'not_in_plan', 'beta', 'override', 'disabled'],
                description: 'Why: its plan lists it, it has no plan yet, its plan does not list it, a beta without access, staff set it for this business, or disabled for everyone',
              },
              override: {
                type: 'object',
                nullable: true,
                required: ['enabled', 'reason', 'actor', 'at'],
                properties: { enabled: { type: 'boolean' }, reason: { type: 'string' }, actor: { type: 'string' }, at: { type: 'string', format: 'date-time' } },
              },
            },
          },
        },
      },
    },
  },
})

import { getContainer } from '../../../utils/container'
import { listModules } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => listModules(getContainer(config).modules, principal))
})
