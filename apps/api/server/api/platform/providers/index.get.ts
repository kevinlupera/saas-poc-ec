defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'listProviders',
    summary: 'List the global providers',
    description:
      "Platform staff only (any staff role with a verified second factor). The platform's email, WhatsApp, SMS and storage providers (SA-17), by channel and order. Credentials never come back: only `secretHints` (the last characters of a long key or token, none of a password). Only email sends through them for now (WhatsApp, SMS and storage are stored but not used yet): the first enabled email provider is used and the next ones only when it fails clearly (a fallback; a message whose delivery is uncertain stays with its provider and is never sent twice).",
    security: [{ sessionCookie: [] }],
    responses: {
      200: { description: 'Providers by channel and order', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Provider' } } } } },
      401: { description: 'No valid session' },
      403: { description: 'Not platform staff, or staff without a verified second factor' },
    },
    $global: {
      components: {
        schemas: {
          Provider: {
            type: 'object',
            required: ['id', 'kind', 'channel', 'name', 'settings', 'secretHints', 'priority', 'enabled', 'updatedAt', 'updatedBy'],
            properties: {
              id: { type: 'string', format: 'uuid' },
              kind: { type: 'string', enum: ['resend', 'smtp', 'meta_cloud', 'twilio', 's3'] },
              channel: { type: 'string', enum: ['email', 'whatsapp', 'sms', 'storage'] },
              name: { type: 'string' },
              settings: { type: 'object', additionalProperties: { type: 'string' }, description: 'What is not secret: resend {from}; smtp {host, port, from}; meta_cloud {phoneNumberId}; twilio {accountSid, from}; s3 {bucket, region, endpoint?}' },
              secretHints: { type: 'object', additionalProperties: { type: 'string' }, description: 'For each stored credential, a hint: the last characters of a long key or token, none of a password' },
              priority: { type: 'integer', minimum: 1, maximum: 10, description: 'Order within the channel, 1 first' },
              enabled: { type: 'boolean' },
              updatedAt: { type: 'string', format: 'date-time' },
              updatedBy: { type: 'string' },
            },
          },
          ProviderRequest: {
            type: 'object',
            required: ['kind', 'name', 'settings', 'priority', 'enabled'],
            properties: {
              kind: { type: 'string', enum: ['resend', 'smtp', 'meta_cloud', 'twilio', 's3'] },
              name: { type: 'string' },
              settings: { type: 'object', additionalProperties: { type: 'string' } },
              secrets: {
                type: 'object',
                additionalProperties: { type: 'string' },
                description: 'resend {apiKey}; smtp {user, password} (both or none); meta_cloud {accessToken}; twilio {authToken}; s3 {accessKeyId, secretAccessKey}. Required to create, and on a change of kind or of where they are sent (smtp host or port, s3 endpoint); on any other change, leave it out to keep the stored ones.',
              },
              priority: { type: 'integer' },
              enabled: { type: 'boolean' },
            },
          },
        },
      },
    },
  },
})

import { getContainer } from '../../../utils/container'
import { listProviders } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => listProviders(getContainer(config).providers, principal))
})
