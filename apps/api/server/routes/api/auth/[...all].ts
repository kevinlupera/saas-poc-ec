import { BUILT_IN_MODULES, ModuleDisabledError } from '@saas/core'
import { getContainer } from '../../../utils/container'

export default defineEventHandler(async (event) => {
  const container = getContainer(useRuntimeConfig(event))
  const request = toWebRequest(event)
  // Kept to explain a refused key below; the original body goes to Better Auth.
  const creatingKey = request.method === 'POST' && new URL(request.url).pathname.endsWith('/api-key/create') ? request.clone() : undefined
  const response = await container.auth.handler(request)
  if (!creatingKey || response.status !== 500) return response
  // Postgres refused the key after the hook's checks passed: the business was suspended (SA-03), or lost the
  // `api-access` module (SA-14), in between. Answer as the hook would, with the same fields.
  const body = (await creatingKey.json().catch(() => ({}))) as { organizationId?: unknown }
  const organizationId = body.organizationId === undefined || body.organizationId === null ? '' : String(body.organizationId)
  if (!organizationId) return response
  if (await container.tenantSuspended(organizationId)) {
    return Response.json({ code: 'tenant_suspended', message: 'The business is suspended: its data is read-only' }, { status: 423 })
  }
  try {
    await container.modules.requireEnabled(organizationId, BUILT_IN_MODULES.apiAccess)
  } catch (e) {
    if (e instanceof ModuleDisabledError) return Response.json({ code: e.code, module: e.module, message: e.message }, { status: 403 })
    throw e
  }
  return response
})
