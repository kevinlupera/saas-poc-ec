<script setup lang="ts">
import type { ServiceListView, ServiceView } from '@saas/shared'
import { focusFirstError } from '../../utils/auth'
import { parseAmount, priceText } from '../../utils/services'
import { minutesText } from '../../utils/templates'

// NA-06: the services the business sells. Every member sees them; `canManage` (owner, admin) shows the write buttons.
// The API enforces the same rule and checks every field again.
const props = defineProps<{ tenantId: string; canManage: boolean }>()
const { $api } = useNuxtApp()
const base = computed(() => `/api/tenants/${encodeURIComponent(props.tenantId)}/services`)
const services = ref<ServiceView[]>([])
const status = ref<'loading' | 'failed' | 'ready'>('loading')
const showArchived = ref(false)
const pending = ref(false)
const error = ref('')
const notice = ref('')
const errors = ref<Record<string, string>>({})
const formElement = ref<HTMLFormElement | null>(null)
// The open form: a new service, or the one being edited as it was when opened.
const editing = ref<{ before: ServiceView | null } | null>(null)
const blank = { name: '', category: '', description: '', durationMin: '30', bufferBeforeMin: '0', bufferAfterMin: '0', priceKind: '' as '' | 'fixed' | 'from' | 'free', amount: '', hidden: false }
const form = reactive({ ...blank })
watch(form, () => (errors.value = {}))
const hasAmount = computed(() => form.priceKind === 'fixed' || form.priceKind === 'from')
const visible = computed(() => services.value.filter((s) => showArchived.value || !s.archivedAt))
const categories = computed(() => [...new Set(services.value.flatMap((s) => s.category ?? []))].sort())

async function load() {
  status.value = 'loading'
  try {
    services.value = (await $api<ServiceListView>(base.value, { query: { archived: 'true' } })).services
    status.value = 'ready'
  } catch {
    status.value = 'failed'
  }
}

function open(before: ServiceView | null) {
  Object.assign(form, blank, before && {
    name: before.name,
    category: before.category ?? '',
    description: before.description ?? '',
    durationMin: String(before.durationMin),
    bufferBeforeMin: String(before.bufferBeforeMin),
    bufferAfterMin: String(before.bufferAfterMin),
    priceKind: before.price?.kind ?? '',
    amount: before.price?.amountCents == null ? '' : (before.price.amountCents / 100).toFixed(2),
    hidden: before.hidden,
  })
  errors.value = {}
  error.value = ''
  notice.value = ''
  editing.value = { before }
}

/** Sends a write and puts the stored service in the list. */
async function send(url: string, method: 'POST' | 'PATCH', body: object, done: (s: ServiceView) => string) {
  if (pending.value) return
  pending.value = true
  error.value = ''
  notice.value = ''
  try {
    const saved = await $api<ServiceView>(url, { method, body })
    services.value = [...services.value.filter((s) => s.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name, 'es'))
    editing.value = null
    notice.value = done(saved)
  } catch (cause) {
    const code = (cause as { status?: number })?.status
    if (code === 423) error.value = 'Tu negocio está suspendido: solo puedes ver sus datos. Contáctanos para reactivarlo.'
    else if (code === 403) error.value = 'No tienes permiso para cambiar los servicios.'
    else if (code === 404) error.value = 'Ese servicio ya no existe. Recarga la página.'
    else error.value = 'No pudimos guardar el servicio. Comprueba tu conexión e inténtalo de nuevo.'
  } finally {
    pending.value = false
  }
}

const minutes = (text: string, min: number, max: number) => (/^\d+$/.test(text.trim()) && Number(text) >= min && Number(text) <= max ? '' : `Usa un número entero de ${min} a ${max}.`)

async function save() {
  errors.value = {
    name: form.name.trim() ? '' : 'Introduce el nombre del servicio.',
    durationMin: minutes(form.durationMin, 5, 1440),
    amount: hasAmount.value && Number.isNaN(parseAmount(form.amount)) ? 'Introduce un precio, por ejemplo 8.50.' : '',
    bufferBeforeMin: minutes(form.bufferBeforeMin, 0, 240),
    bufferAfterMin: minutes(form.bufferAfterMin, 0, 240),
  }
  if (Object.values(errors.value).some(Boolean)) {
    await nextTick()
    return focusFirstError(formElement.value)
  }
  const fields = {
    name: form.name.trim(),
    category: form.category.trim() || null,
    description: form.description.trim() || null,
    durationMin: Number(form.durationMin),
    bufferBeforeMin: Number(form.bufferBeforeMin),
    bufferAfterMin: Number(form.bufferAfterMin),
    price: form.priceKind ? { kind: form.priceKind, amountCents: hasAmount.value ? parseAmount(form.amount) : null } : null,
    hidden: form.hidden,
  }
  const before = editing.value?.before
  if (!before) return send(base.value, 'POST', fields, (s) => `Agregaste ${s.name}.`)
  // Only what this form changed, so it never undoes someone else's change.
  const change = Object.fromEntries(Object.entries(fields).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k as keyof typeof fields])))
  if (!Object.keys(change).length) {
    editing.value = null
    return
  }
  await send(`${base.value}/${before.id}`, 'PATCH', change, (s) => `Guardaste ${s.name}.`)
}

const setArchived = (s: ServiceView, archived: boolean) => send(`${base.value}/${s.id}`, 'PATCH', { archived }, () => (archived ? `Archivaste ${s.name}: ya no se puede reservar.` : `Restauraste ${s.name}.`))

const buffersText = (s: ServiceView) =>
  [s.bufferBeforeMin && `${minutesText(s.bufferBeforeMin)} antes`, s.bufferAfterMin && `${minutesText(s.bufferAfterMin)} después`].filter(Boolean).join(' y ')

onMounted(load)
</script>

<template>
  <section class="space-y-4" aria-label="Servicios">
    <h2 class="text-lg font-semibold">Servicios</h2>
    <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <p v-if="status === 'loading'" role="status" class="text-sm text-muted-foreground">Cargando servicios…</p>
    <template v-else-if="status === 'failed'">
      <AuthMessage error>No pudimos cargar los servicios. Comprueba tu conexión e inténtalo de nuevo.</AuthMessage>
      <Button class="w-full" @click="load">Reintentar</Button>
    </template>

    <form v-else-if="editing" ref="formElement" class="space-y-4" novalidate :aria-label="editing.before ? 'Editar servicio' : 'Nuevo servicio'" :aria-busy="pending" @submit.prevent="save">
      <AuthField id="service-name" v-model="form.name" label="Nombre" maxlength="100" :error="errors.name" :disabled="pending" />
      <AuthField id="service-category" v-model="form.category" label="Categoría (opcional)" maxlength="50" list="service-categories" :disabled="pending" />
      <datalist id="service-categories"><option v-for="c in categories" :key="c" :value="c" /></datalist>
      <div class="space-y-2">
        <Label for="service-description">Descripción (opcional)</Label>
        <textarea id="service-description" v-model="form.description" rows="3" maxlength="1000" class="w-full rounded-md border border-input bg-background p-2 text-sm" :disabled="pending" />
      </div>
      <AuthField id="service-duration" v-model="form.durationMin" label="Duración en minutos" inputmode="numeric" :error="errors.durationMin" :disabled="pending" />
      <div class="space-y-2">
        <Label for="service-price-kind">Precio</Label>
        <select id="service-price-kind" v-model="form.priceKind" class="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" :disabled="pending">
          <option value="">Sin definir</option>
          <option value="fixed">Precio fijo</option>
          <option value="from">Desde</option>
          <option value="free">Gratis</option>
        </select>
      </div>
      <AuthField v-if="hasAmount" id="service-amount" v-model="form.amount" label="Monto en dólares" inputmode="decimal" :error="errors.amount" :disabled="pending" />
      <AuthField id="service-buffer-before" v-model="form.bufferBeforeMin" label="Minutos libres antes" inputmode="numeric" :error="errors.bufferBeforeMin" :disabled="pending" />
      <AuthField id="service-buffer-after" v-model="form.bufferAfterMin" label="Minutos libres después" hint="Ocupan la agenda, pero tus clientes no los ven." inputmode="numeric" :error="errors.bufferAfterMin" :disabled="pending" />
      <label class="flex items-center gap-2 text-sm"><input v-model="form.hidden" type="checkbox" class="h-4 w-4" :disabled="pending"> Oculto: solo tu equipo puede reservarlo</label>
      <div class="flex gap-2">
        <Button type="submit" :disabled="pending">{{ pending ? 'Guardando…' : editing.before ? 'Guardar' : 'Agregar servicio' }}</Button>
        <Button type="button" variant="outline" :disabled="pending" @click="editing = null">Cancelar</Button>
      </div>
    </form>

    <template v-else>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <Button v-if="canManage" :disabled="pending" @click="open(null)">Nuevo servicio</Button>
        <label class="flex items-center gap-2 text-sm"><input v-model="showArchived" type="checkbox" class="h-4 w-4"> Mostrar archivados</label>
      </div>
      <ul class="divide-y divide-border rounded-lg border border-border text-sm">
        <li v-for="s in visible" :key="s.id" class="space-y-2 p-4">
          <p class="font-medium break-words">
            {{ s.name }}
            <span v-if="s.hidden" class="font-normal text-muted-foreground">(oculto)</span>
            <span v-if="s.archivedAt" class="font-normal text-muted-foreground">(archivado)</span>
          </p>
          <p v-if="s.category" class="text-muted-foreground">{{ s.category }}</p>
          <p>{{ minutesText(s.durationMin) }} · {{ priceText(s.price) }}</p>
          <p v-if="buffersText(s)" class="text-muted-foreground">Agenda ocupada {{ buffersText(s) }}</p>
          <div v-if="canManage" class="flex gap-2">
            <Button size="sm" variant="outline" :disabled="pending" :aria-label="`Editar ${s.name}`" @click="open(s)">Editar</Button>
            <Button size="sm" variant="outline" :disabled="pending" :aria-label="`${s.archivedAt ? 'Restaurar' : 'Archivar'} ${s.name}`" @click="setArchived(s, !s.archivedAt)">{{ s.archivedAt ? 'Restaurar' : 'Archivar' }}</Button>
          </div>
        </li>
        <li v-if="!visible.length" class="p-4 text-muted-foreground">Aún no hay servicios.</li>
      </ul>
    </template>
  </section>
</template>
