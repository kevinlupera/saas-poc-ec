<script setup lang="ts">
import type { ProviderView } from '@saas/shared'
import { LoaderCircle } from 'lucide-vue-next'
import { usePlatformAction } from '../../utils/platform'
import { CHANNEL_LABELS, PROVIDER_FORMS, type ProviderKindView } from '../../utils/providers'

// SA-17: the platform's email, WhatsApp, SMS and storage providers. Every staff member sees them (credentials only as
// hints); a superadmin (`canManage`) adds, changes, orders and tests them. The API enforces the same rule.
const props = defineProps<{ canManage: boolean }>()
const { $api } = useNuxtApp()
const { pending, error, run } = usePlatformAction('Este proveedor aún no tiene envío de prueba.', { showRefusal: true })
const providers = ref<ProviderView[]>([])
const loaded = ref(false)
const notice = ref('')
const invalid = ref('')
// One form at a time: a new provider (`kind` chosen) or a change to one (its id).
const editing = ref<{ id: string | null; kind?: ProviderKindView; settings?: Record<string, string>; hadSecrets?: boolean } | null>(null)
const form = reactive({ kind: 'smtp' as ProviderKindView, name: '', priority: '1', enabled: false, settings: {} as Record<string, string>, secrets: {} as Record<string, string>, replaceSecrets: true, noLogin: false })
const testing = ref<string | null>(null)
const testTo = ref('')
const channels = computed(() => [...new Set(providers.value.map((p) => p.channel))])
const dateTime = new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium', timeStyle: 'short' })

async function load() {
  const list = await $api('/api/platform/providers')
  providers.value = list
  loaded.value = true
}

function startNew() {
  Object.assign(form, { kind: 'smtp', name: '', priority: '1', enabled: false, settings: {}, secrets: {}, replaceSecrets: true, noLogin: false })
  notice.value = ''
  invalid.value = ''
  editing.value = { id: null }
}

function startEdit(p: ProviderView) {
  Object.assign(form, { kind: p.kind, name: p.name, priority: String(p.priority), enabled: p.enabled, settings: { ...p.settings }, secrets: {}, replaceSecrets: false, noLogin: false })
  notice.value = ''
  invalid.value = ''
  editing.value = { id: p.id, kind: p.kind, settings: { ...p.settings }, hadSecrets: Object.keys(p.secretHints).length > 0 }
}

async function save() {
  if (!editing.value) return
  notice.value = ''
  invalid.value = ''
  error.value = ''
  const spec = PROVIDER_FORMS[form.kind]
  const priority = Number(form.priority)
  if (!form.name.trim() || !Number.isInteger(priority) || priority < 1 || priority > 10) {
    invalid.value = 'Escribe un nombre y una prioridad de 1 a 10.'
    return
  }
  const settings = Object.fromEntries(spec.settings.map((f) => [f.key, (form.settings[f.key] ?? '').trim()]).filter(([, v]) => v))
  // "No login" (SMTP only) sends no credentials on purpose, which removes any stored ones.
  const noLogin = form.kind === 'smtp' && form.replaceSecrets && form.noLogin
  const secrets = noLogin ? {} : Object.fromEntries(spec.secrets.map((f) => [f.key, form.secrets[f.key] ?? '']).filter(([, v]) => v))
  const id = editing.value.id
  const before = editing.value
  // Another kind, or another server for the credentials (SMTP host or port, S3 endpoint): the API asks for them again,
  // so the stored ones never go to a server nobody entered them for.
  const moved = Boolean(id) && (form.kind !== before.kind || (spec.destination ?? []).some((k) => (settings[k] ?? '') !== (before.settings?.[k] ?? '')))
  const noLoginHint = form.kind === 'smtp' ? ' Si ese servidor no pide usuario ni contraseña, marca "Sin usuario ni contraseña".' : ''
  if (moved && !form.replaceSecrets) {
    invalid.value = `Cambiaste el tipo o el servidor del proveedor: marca "Reemplazar las credenciales guardadas" y escribe las del nuevo servidor.${noLoginHint}`
    return
  }
  // Empty fields there would erase the stored credentials, not keep them: with some stored, they are typed, or "no
  // login" is ticked on purpose.
  if (moved && before.hadSecrets && !noLogin && !Object.keys(secrets).length) {
    invalid.value = `Escribe las credenciales para el nuevo servidor: sin ellas se borrarían las guardadas.${noLoginHint}`
    return
  }
  // On a change, "replace" with every field empty keeps the stored credentials: removing them takes the explicit "no
  // login" box (SMTP), never empty fields. A move always sends them (an SMTP provider may have none), as the API asks.
  const sendSecrets = form.replaceSecrets && (!id || moved || noLogin || Object.keys(secrets).length > 0)
  const body = { kind: form.kind, name: form.name.trim(), settings, priority, enabled: form.enabled, ...(sendSecrets ? { secrets } : {}) }
  let done = false
  await run(async () => {
    if (id) await $api(`/api/platform/providers/${id}`, { method: 'PUT', body })
    else await $api('/api/platform/providers', { method: 'POST', body })
    done = true
  })
  if (!done) return
  // The credentials typed here go away with the form: they are never shown again.
  form.secrets = {}
  editing.value = null
  notice.value = id ? 'Proveedor actualizado.' : 'Proveedor agregado. Pruébalo antes de activarlo.'
  try {
    await load()
  } catch {
    invalid.value = 'El cambio se guardó, pero no pudimos recargar la lista. Recarga la página.'
  }
}

async function sendTest(p: ProviderView) {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  if (!testTo.value.trim()) {
    invalid.value = 'Escribe a quién enviar la prueba.'
    return
  }
  await run(async () => {
    const result = await $api(`/api/platform/providers/${p.id}/test`, { method: 'POST', body: { to: testTo.value.trim() } })
    // Meta accepts a free text and only delivers it to a number that wrote to the business in the last 24 hours.
    const whatsappNote = p.kind === 'meta_cloud' ? ' WhatsApp solo entrega esta prueba si ese número escribió al negocio en las últimas 24 horas.' : ''
    if (result.ok) notice.value = `${p.name} aceptó la prueba. Revisa que haya llegado a ${testTo.value.trim()}.${whatsappNote}`
    else invalid.value = `${p.name} no aceptó la prueba: ${result.error ?? 'sin detalle'}.`
  })
}

watch(testing, () => {
  testTo.value = ''
})

onMounted(() => run(load))
</script>

<template>
  <div class="space-y-6">
    <p class="text-sm text-muted-foreground">
      Por ahora solo el email usa estos proveedores: los de WhatsApp, SMS y almacenamiento se guardan, pero aún no se usan para enviar. En email se
      usa primero el proveedor activo con el número de prioridad más bajo (1 va primero). Si falla con claridad, se intenta el siguiente activo. Si no se sabe si un envío por SMTP llegó,
      el mensaje no se reenvía y queda como no confirmado, para no mandarlo dos veces. Las credenciales se guardan cifradas y no se vuelven a mostrar.
    </p>
    <div v-if="props.canManage && !editing"><Button :disabled="pending" @click="startNew">Agregar proveedor</Button></div>
    <form v-if="editing" class="space-y-4 rounded-lg border border-border p-4" :aria-busy="pending" novalidate @submit.prevent="save">
      <h3 class="text-lg font-semibold">{{ editing.id ? 'Cambiar proveedor' : 'Nuevo proveedor' }}</h3>
      <div class="grid gap-3 sm:grid-cols-2">
        <div class="space-y-2">
          <Label for="provider-kind">Tipo</Label>
          <select id="provider-kind" v-model="form.kind" class="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" :disabled="pending" @change="form.settings = {}; form.secrets = {}; form.replaceSecrets = true">
            <option v-for="(spec, kind) in PROVIDER_FORMS" :key="kind" :value="kind">{{ spec.label }}</option>
          </select>
        </div>
        <AuthField id="provider-name" v-model="form.name" label="Nombre" maxlength="80" :disabled="pending" />
        <AuthField v-for="f in PROVIDER_FORMS[form.kind].settings" :id="`provider-setting-${f.key}`" :key="f.key" v-model="form.settings[f.key]" :label="f.label" :disabled="pending" />
        <AuthField id="provider-priority" v-model="form.priority" label="Prioridad (1 se usa primero)" type="number" min="1" max="10" :disabled="pending" />
      </div>
      <label v-if="editing.id" class="flex items-center gap-2 text-sm">
        <input v-model="form.replaceSecrets" type="checkbox" class="h-4 w-4" :disabled="pending" /> Reemplazar las credenciales guardadas
      </label>
      <label v-if="form.replaceSecrets && form.kind === 'smtp'" class="flex items-center gap-2 text-sm">
        <input v-model="form.noLogin" type="checkbox" class="h-4 w-4" :disabled="pending" /> Sin usuario ni contraseña (el servidor no pide login)
      </label>
      <div v-if="form.replaceSecrets && !(form.kind === 'smtp' && form.noLogin)" class="grid gap-3 sm:grid-cols-2">
        <AuthField
          v-for="f in PROVIDER_FORMS[form.kind].secrets"
          :id="`provider-secret-${f.key}`"
          :key="f.key"
          v-model="form.secrets[f.key]"
          :label="f.optional ? `${f.label} (opcional)` : f.label"
          type="password"
          autocomplete="off"
          :disabled="pending"
        />
      </div>
      <label class="flex items-center gap-2 text-sm"><input v-model="form.enabled" type="checkbox" class="h-4 w-4" :disabled="pending" /> Activo</label>
      <div class="flex gap-2">
        <Button type="submit" :disabled="pending">Guardar</Button>
        <Button type="button" variant="outline" :disabled="pending" @click="editing = null; form.secrets = {}">Cancelar</Button>
      </div>
    </form>
    <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <AuthMessage v-if="invalid" error>{{ invalid }}</AuthMessage>
    <div v-if="pending && !loaded" role="status" class="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle class="h-4 w-4 animate-spin" aria-hidden="true" /> Cargando proveedores…
    </div>
    <p v-else-if="loaded && !providers.length" class="text-sm text-muted-foreground">Aún no hay proveedores: se usa el email configurado en el servidor.</p>
    <section v-for="channel in channels" :key="channel" class="space-y-3">
      <h3 class="text-lg font-semibold">{{ CHANNEL_LABELS[channel] ?? channel }}</h3>
      <article v-for="p in providers.filter((x) => x.channel === channel)" :key="p.id" class="space-y-2 rounded-lg border border-border p-4">
        <header class="flex flex-wrap items-baseline justify-between gap-2">
          <h4 class="font-medium">{{ p.name }} <span class="text-sm font-normal text-muted-foreground">{{ PROVIDER_FORMS[p.kind].label }} · prioridad {{ p.priority }}</span></h4>
          <span class="text-sm" :class="p.enabled ? '' : 'text-muted-foreground'">{{ p.enabled ? 'Activo' : 'Inactivo' }}</span>
        </header>
        <dl class="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
          <template v-for="(value, key) in p.settings" :key="key"><dt class="text-muted-foreground">{{ key }}</dt><dd class="break-all">{{ value }}</dd></template>
          <template v-for="(hint, key) in p.secretHints" :key="`s-${key}`"><dt class="text-muted-foreground">{{ key }}</dt><dd>guardado {{ hint }}</dd></template>
        </dl>
        <p class="text-xs text-muted-foreground">Último cambio: {{ dateTime.format(new Date(p.updatedAt)) }} ({{ p.updatedBy }})</p>
        <div v-if="props.canManage" class="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" :disabled="pending" @click="startEdit(p)">Cambiar</Button>
          <Button v-if="PROVIDER_FORMS[p.kind].testable && testing !== p.id" variant="outline" size="sm" :disabled="pending" @click="testing = p.id">Enviar prueba</Button>
        </div>
        <form v-if="testing === p.id" class="flex flex-wrap items-end gap-3" @submit.prevent="sendTest(p)">
          <div class="min-w-56 flex-1"><AuthField :id="`provider-test-${p.id}`" v-model="testTo" :label="PROVIDER_FORMS[p.kind].testHint" :disabled="pending" /></div>
          <Button type="submit" :disabled="pending">Enviar</Button>
          <Button type="button" variant="outline" :disabled="pending" @click="testing = null">Cancelar</Button>
        </form>
      </article>
    </section>
  </div>
</template>
