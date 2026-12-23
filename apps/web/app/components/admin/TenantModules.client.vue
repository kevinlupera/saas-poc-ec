<script setup lang="ts">
import type { TenantModuleView } from '@saas/shared'
import { moduleSourceLabel, usePlatformAction } from '../../utils/platform'

// SA-14: which modules one business has on, and why. A superadmin (`canManage`) gives a beta to this business, turns
// a module on or off for it alone, or sends it back to what its plan says. The API enforces the same rule.
const props = defineProps<{ tenantId: string; canManage: boolean }>()
const { $api } = useNuxtApp()
const { pending, error, run } = usePlatformAction()
const modules = ref<TenantModuleView[]>([])
const loaded = ref(false)
const reason = ref('')
const notice = ref('')
const invalid = ref('')

async function load() {
  const list = await $api(`/api/platform/tenants/${props.tenantId}/modules`)
  modules.value = list
  loaded.value = true
}

async function set(m: TenantModuleView, enabled: boolean | null) {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  if (!reason.value.trim()) {
    invalid.value = 'Escribe el motivo del cambio de módulos.'
    return
  }
  await run(async () => {
    const list = await $api(`/api/platform/tenants/${props.tenantId}/modules/${m.key}`, { method: 'PUT', body: { enabled, reason: reason.value.trim() } })
    modules.value = list
    reason.value = ''
    const after = list.find((x) => x.key === m.key)
    notice.value = `${m.name}: ${after?.enabled ? 'activo' : 'inactivo'} para este negocio.`
  })
}

onMounted(() => run(load))
</script>

<template>
  <div class="space-y-3">
    <h4 class="font-medium">Módulos</h4>
    <p v-if="!loaded && pending" role="status" class="text-sm text-muted-foreground">Cargando módulos…</p>
    <div v-if="props.canManage && loaded" class="max-w-md">
      <AuthField id="tenant-modules-reason" v-model="reason" label="Motivo del cambio de módulos" maxlength="500" :disabled="pending" />
    </div>
    <ul v-if="loaded" class="divide-y divide-border rounded-lg border border-border text-sm">
      <li v-for="m in modules" :key="m.key" class="flex flex-wrap items-center justify-between gap-3 p-3" :data-module="m.key">
        <div>
          <p class="font-medium">{{ m.name }}: {{ m.enabled ? 'activo' : 'inactivo' }}</p>
          <p class="text-muted-foreground">{{ moduleSourceLabel(m) }}<template v-if="m.override">. {{ m.override.actor }}: {{ m.override.reason }}</template></p>
        </div>
        <div v-if="props.canManage" class="flex gap-2">
          <!-- A disabled module is off for everyone: only an old override can be cleared, so it does not come back later. -->
          <template v-if="m.stage !== 'disabled'">
            <Button v-if="!m.enabled" size="sm" variant="outline" :disabled="pending" @click="set(m, true)">{{ m.stage === 'beta' ? 'Dar acceso a la beta' : 'Activar' }}</Button>
            <Button v-if="m.enabled" size="sm" variant="outline" :disabled="pending" @click="set(m, false)">Desactivar</Button>
          </template>
          <Button v-if="m.override" size="sm" variant="outline" :disabled="pending" @click="set(m, null)">Volver a su plan</Button>
        </div>
      </li>
      <li v-if="!modules.length" class="p-3 text-muted-foreground">Aún no hay módulos.</li>
    </ul>
    <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <AuthMessage v-if="invalid" error>{{ invalid }}</AuthMessage>
  </div>
</template>
