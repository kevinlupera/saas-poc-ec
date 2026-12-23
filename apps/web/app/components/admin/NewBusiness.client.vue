<script setup lang="ts">
import type { PlanView, TemplateView } from '@saas/shared'
import { ownerEmailUncertainAdvice as uncertainAdvice, usePlatformAction } from '../../utils/platform'

// SA-05: a superadmin creates a business for a customer they sold to: its template (business type), its plan (or that
// plan as its trial) and its owner, who gets an email to set a password. The API checks every field again.
const props = defineProps<{ plans: PlanView[] }>()
const emit = defineEmits<{ created: [tenantId: string, notice: string, emailFailed: boolean]; cancel: [] }>()
const { $api } = useNuxtApp()
const { pending, error, run } = usePlatformAction('', { showRefusal: true })
const CONFLICTS: Record<string, string> = {
  slug_taken: 'Ya existe un negocio con ese slug. Elige otro.',
  owner_unverified:
    'Ese email tiene una cuenta que nunca se verificó, así que no la hacemos dueña. Pide al cliente que inicie sesión para verificarla (si no conoce esa contraseña, puede pedir una nueva en "¿Olvidaste tu contraseña?"), o usa otro email.',
}
const templates = ref<TemplateView[]>([])
const templatesFailed = ref(false)
const form = reactive({ name: '', slug: '', ownerName: '', ownerEmail: '', templateKey: '', planId: '', trial: false, reason: '' })
// The slug follows the name until staff edit it.
const slugEdited = ref(false)
const invalid = ref('')

const slugOf = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '')
watch(
  () => form.name,
  (name) => {
    if (!slugEdited.value) form.slug = slugOf(name)
  },
)

async function submit() {
  invalid.value = ''
  error.value = ''
  if (!form.name.trim() || !form.ownerName.trim() || !form.ownerEmail.trim() || !form.templateKey || !form.planId || !form.reason.trim()) {
    invalid.value = 'Completa todos los campos: nombre, slug, dueño, email, tipo de negocio, plan y motivo.'
    return
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{1,48})[a-z0-9]$/.test(form.slug)) {
    invalid.value = 'El slug lleva de 3 a 50 letras minúsculas, números o guiones, sin guion al inicio ni al final.'
    return
  }
  await run(async () => {
    let created
    try {
      created = await $api('/api/platform/tenants', { method: 'POST', body: { ...form, reason: form.reason.trim() } })
    } catch (cause) {
      const code = (cause as { data?: { data?: { code?: string } } })?.data?.data?.code
      if (code && CONFLICTS[code]) return void (error.value = CONFLICTS[code])
      throw cause
    }
    const name = form.name.trim()
    const notice =
      created.email === 'failed'
        ? `Creaste ${name}, pero no pudimos enviar el email a ${created.ownerEmail}. Envíalo de nuevo con "Enviar de nuevo el email al dueño".`
        : created.email === 'uncertain'
          ? `Creaste ${name}, pero el servicio de correo no confirmó el email a ${created.ownerEmail}: puede llegar igual. ${uncertainAdvice(created.ownerHasPassword)}`
          : created.ownerHasPassword
            ? `Creaste ${name}. ${created.ownerEmail} ya tenía cuenta: le enviamos un email para que inicie sesión.`
            : `Creaste ${name}. Enviamos a ${created.ownerEmail} un enlace para crear su contraseña (vence en 7 días).`
    emit('created', created.tenantId, notice, created.email !== 'sent')
  })
}

onMounted(async () => {
  try {
    const list = await $api('/api/platform/templates')
    templates.value = list
  } catch {
    templatesFailed.value = true
  }
})
</script>

<template>
  <form class="space-y-4 rounded-lg border border-border p-4" aria-labelledby="new-business-title" :aria-busy="pending" @submit.prevent="submit">
    <h3 id="new-business-title" class="text-lg font-semibold">Nuevo negocio</h3>
    <div class="grid gap-3 sm:grid-cols-2">
      <AuthField id="business-name" v-model="form.name" label="Nombre del negocio" maxlength="100" :disabled="pending" />
      <AuthField id="business-slug" v-model="form.slug" label="Slug (dirección del negocio)" maxlength="50" :disabled="pending" @input="slugEdited = true" />
      <AuthField id="business-owner-name" v-model="form.ownerName" label="Nombre del dueño" maxlength="100" :disabled="pending" />
      <AuthField id="business-owner-email" v-model="form.ownerEmail" label="Email del dueño" type="email" maxlength="254" :disabled="pending" />
      <div class="space-y-2">
        <Label for="business-template">Tipo de negocio (plantilla)</Label>
        <select id="business-template" v-model="form.templateKey" class="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" :disabled="pending">
          <option value="" disabled>Elige una plantilla</option>
          <option v-for="t in templates" :key="t.id" :value="t.key">{{ t.name }} (v{{ t.current.version }})</option>
        </select>
      </div>
      <div class="space-y-2">
        <Label for="business-plan">Plan</Label>
        <select id="business-plan" v-model="form.planId" class="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" :disabled="pending">
          <option value="" disabled>Elige un plan</option>
          <option v-for="p in props.plans" :key="p.id" :value="p.id">{{ p.name }} (v{{ p.current.version }})</option>
        </select>
      </div>
    </div>
    <label class="flex items-center gap-2 text-sm">
      <input v-model="form.trial" type="checkbox" class="h-4 w-4" :disabled="pending" />
      Empezar con este plan como prueba gratis (la política de prueba fija los días)
    </label>
    <AuthField id="business-reason" v-model="form.reason" label="Motivo (queda en el historial)" maxlength="450" :disabled="pending" />
    <AuthMessage v-if="!props.plans.length" error>No hay planes para elegir, o no pudimos cargarlos. Crea un plan en la pestaña Planes o recarga la página.</AuthMessage>
    <AuthMessage v-if="templatesFailed" error>No pudimos cargar las plantillas. Recarga la página.</AuthMessage>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <AuthMessage v-if="invalid" error>{{ invalid }}</AuthMessage>
    <div class="flex gap-2">
      <Button type="submit" :disabled="pending">Crear negocio</Button>
      <Button type="button" variant="outline" :disabled="pending" @click="emit('cancel')">Cancelar</Button>
    </div>
  </form>
</template>
