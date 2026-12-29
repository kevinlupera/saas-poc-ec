<script setup lang="ts">
import type { BusinessProfileView, BusinessTypeView } from '@saas/shared'
import { focusFirstError } from '../../utils/auth'
import { SLUG_HINT, slugOf, validSlug } from '../../utils/slug'

// NA-01: an owner without a business registers one by choosing its type; with one, they see its configuration and can
// change the type until the first booking. The API checks everything again.
const { $api } = useNuxtApp()
const status = ref<'loading' | 'signed-out' | 'failed' | 'new' | 'ready'>('loading')
const types = ref<BusinessTypeView[]>([])
const profile = ref<BusinessProfileView | null>(null)
const me = ref<{ id: string; role?: string } | null>(null)
const canManage = computed(() => me.value?.role === 'owner' || me.value?.role === 'admin')
const changing = ref(false)
const section = ref<'services' | 'schedule' | 'team' | null>(null)
const pending = ref(false)
const error = ref('')
const notice = ref('')
const errors = ref<Record<string, string>>({})
const form = reactive({ name: '', slug: '', templateKey: '' })
// The slug follows the name until the owner edits it.
const slugEdited = ref(false)
watch(
  () => form.name,
  (name) => {
    if (!slugEdited.value) form.slug = slugOf(name)
  },
)
watch(form, () => (errors.value = {}))
const formElement = ref<HTMLFormElement | null>(null)
// The link of an invitation email (NA-13).
const route = useRoute()
const invited = computed(() => route.hash.startsWith('#invitacion='))
const typeName = computed(() => types.value.find((t) => t.key === profile.value?.templateKey)?.name ?? profile.value?.templateKey)

const MESSAGES: Record<string, string> = {
  already_owner: 'Ya tienes un negocio. Cierra sesión y vuelve a entrar para verlo.',
  slug_taken: 'Esa dirección ya está en uso. Elige otra.',
  has_appointments: 'Tu negocio ya tiene una reserva, así que su tipo ya no se puede cambiar.',
  tenant_suspended: 'Tu negocio está suspendido: solo puedes ver sus datos. Contáctanos para reactivarlo.',
}
type Failure = { status?: number; data?: { code?: string; data?: { code?: string } } }
const codeOf = (cause: unknown) => (cause as Failure)?.data?.data?.code ?? (cause as Failure)?.data?.code ?? ''

async function load() {
  status.value = 'loading'
  try {
    const caller = await $api('/api/me')
    me.value = caller
    types.value = (await $api<{ types: BusinessTypeView[] }>('/api/business-types')).types
    profile.value = caller.tenantId ? await $api<BusinessProfileView>(`/api/tenants/${encodeURIComponent(caller.tenantId)}/profile`) : null
    status.value = profile.value ? 'ready' : 'new'
  } catch (cause) {
    status.value = (cause as Failure)?.status === 401 ? 'signed-out' : 'failed'
  }
}

async function run(action: () => Promise<void>) {
  if (pending.value) return
  pending.value = true
  error.value = ''
  notice.value = ''
  try {
    await action()
  } catch (cause) {
    const code = codeOf(cause)
    // Registered in another tab, or a first answer that got lost: show the business.
    if (code === 'already_owner') await load()
    if (code === 'has_appointments' && profile.value) profile.value.canChangeTemplate = false
    if (code !== 'already_owner' || status.value === 'new') error.value = MESSAGES[code] ?? 'No pudimos completar la solicitud. Comprueba tu conexión e inténtalo de nuevo.'
  } finally {
    pending.value = false
  }
}

async function register() {
  errors.value = {
    name: form.name.trim() ? '' : 'Introduce el nombre de tu negocio.',
    slug: validSlug(form.slug) ? '' : `Usa ${SLUG_HINT}`,
    type: form.templateKey ? '' : 'Elige un tipo de negocio.',
  }
  if (Object.values(errors.value).some(Boolean)) {
    await nextTick()
    return focusFirstError(formElement.value)
  }
  await run(async () => {
    await $api('/api/tenants', { method: 'POST', body: { ...form } })
    await load()
  })
}

function startChange() {
  form.templateKey = profile.value?.templateKey ?? ''
  error.value = ''
  notice.value = ''
  changing.value = true
}

async function change() {
  errors.value = { type: form.templateKey ? '' : 'Elige un tipo de negocio.' }
  if (errors.value.type || !profile.value) return
  const { tenantId } = profile.value
  await run(async () => {
    profile.value = await $api<BusinessProfileView>(`/api/tenants/${encodeURIComponent(tenantId)}/template`, { method: 'PUT', body: { templateKey: form.templateKey } })
    changing.value = false
    notice.value = 'Cambiaste el tipo de tu negocio.'
  })
}

/** Back from the services (NA-06): the summary lists them, so it is read again. */
async function closeSection() {
  section.value = null
  await load()
}

/** Joined another business (NA-13): this session is in it now. */
async function joined(businessName?: string) {
  section.value = null
  changing.value = false
  await load()
  notice.value = businessName ? `Ya eres parte del equipo de ${businessName}.` : 'Ya eres parte del equipo.'
}

onMounted(load)
</script>

<template>
  <div class="space-y-5">
    <BusinessInvitations v-if="status === 'new' || status === 'ready'" @joined="joined" />
    <p v-if="status === 'loading'" role="status" class="text-sm text-muted-foreground">Cargando tu negocio…</p>
    <template v-else-if="status === 'signed-out'">
      <AuthMessage v-if="invited">Te invitaron a un equipo. Inicia sesión con el email que recibió la invitación, o crea tu cuenta con él, y vuelve a abrir el enlace del correo.</AuthMessage>
      <AuthMessage v-else error>No hay una sesión activa.</AuthMessage>
      <Button as-child class="w-full"><NuxtLink to="/login">Ir a iniciar sesión</NuxtLink></Button>
      <Button v-if="invited" as-child class="w-full" variant="outline"><NuxtLink to="/registro">Crear mi cuenta</NuxtLink></Button>
    </template>
    <template v-else-if="status === 'failed'">
      <AuthMessage error>No pudimos cargar tu negocio. Comprueba tu conexión e inténtalo de nuevo.</AuthMessage>
      <Button class="w-full" @click="load">Reintentar</Button>
    </template>

    <form v-else-if="status === 'new'" ref="formElement" class="space-y-4" novalidate aria-label="Registrar negocio" :aria-busy="pending" @submit.prevent="register">
      <AuthField id="business-name" v-model="form.name" label="Nombre del negocio" maxlength="100" autocomplete="organization" :error="errors.name" :disabled="pending" />
      <AuthField id="business-slug" v-model="form.slug" label="Dirección de tu negocio" maxlength="50" hint="Identifica a tu negocio, por ejemplo barberia-ana." :error="errors.slug" :disabled="pending" @input="slugEdited = true" />
      <BusinessTypePicker v-model="form.templateKey" :types="types" :error="errors.type" :disabled="pending" />
      <p class="text-sm text-muted-foreground">Podrás cambiar el tipo de negocio hasta que recibas tu primera reserva.</p>
      <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
      <Button type="submit" class="w-full" :disabled="pending">{{ pending ? 'Creando…' : 'Crear mi negocio' }}</Button>
    </form>

    <template v-else-if="profile">
      <div>
        <p class="text-lg font-semibold">{{ profile.name }}</p>
        <p class="text-sm text-muted-foreground">{{ typeName ?? 'Sin tipo de negocio' }}</p>
      </div>
      <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
      <form v-if="changing" class="space-y-4" aria-label="Cambiar tipo de negocio" :aria-busy="pending" @submit.prevent="change">
        <BusinessTypePicker v-model="form.templateKey" :types="types" :error="errors.type" :disabled="pending" />
        <p class="text-sm text-muted-foreground">Reemplaza las palabras, los datos que pides, las reglas y los servicios de ejemplo. Los servicios que agregaste o editaste se conservan.</p>
        <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
        <div class="flex gap-2">
          <Button type="submit" :disabled="pending">{{ pending ? 'Cambiando…' : 'Cambiar tipo' }}</Button>
          <Button type="button" variant="outline" :disabled="pending" @click="changing = false">Cancelar</Button>
        </div>
      </form>
      <template v-else-if="section">
        <BusinessServices v-if="section === 'services'" :tenant-id="profile.tenantId" :can-manage="canManage" />
        <BusinessSchedule v-else-if="section === 'schedule'" :tenant-id="profile.tenantId" :can-manage="canManage" />
        <BusinessTeam v-else-if="me" :tenant-id="profile.tenantId" :user-id="me.id" :is-owner="me.role === 'owner'" />
        <Button class="w-full" variant="outline" @click="closeSection">Volver a tu negocio</Button>
      </template>
      <template v-else>
        <Button class="w-full" @click="section = 'services'; notice = ''">Servicios</Button>
        <Button class="w-full" @click="section = 'schedule'; notice = ''">Horarios</Button>
        <Button v-if="canManage" class="w-full" @click="section = 'team'; notice = ''">Equipo</Button>
        <!-- Reception and professionals do not see the settings (NA-13). -->
        <BusinessConfig v-if="canManage" title="Tu configuración" :terminology="profile.terminology" :services="profile.services" :fields="profile.fields" :policies="profile.policies" />
        <template v-if="canManage">
          <Button v-if="profile.canChangeTemplate" class="w-full" variant="outline" @click="startChange">Cambiar tipo de negocio</Button>
          <p v-else class="text-sm text-muted-foreground">El tipo de negocio ya no se puede cambiar: tu negocio ya tiene reservas.</p>
        </template>
      </template>
    </template>
  </div>
</template>
