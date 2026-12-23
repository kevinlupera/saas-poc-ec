<script setup lang="ts">
import type { ModuleView, TemplateContentView, TemplateView } from '@saas/shared'
import { fieldsToText, MESSAGE_KIND_LABELS, parseFields, parseHours, parseServices, servicesToText, TERM_LABELS } from '../../utils/templates'

// SA-13 basic editor: creates a template, or publishes a new version of one (`template` given). The preview shows
// the booking page a new business would get. The API checks everything again and names the field it refuses.
const props = defineProps<{ template?: TemplateView; modules: ModuleView[]; modulesFailed?: boolean; pending: boolean }>()
const emit = defineEmits<{ submit: [body: { key: string; name: string; content: TemplateContentView }]; cancel: [] }>()

const empty: TemplateContentView = {
  terminology: {
    professional: { singular: 'Profesional', plural: 'Profesionales' },
    client: { singular: 'Cliente', plural: 'Clientes' },
    appointment: { singular: 'Cita', plural: 'Citas' },
    service: { singular: 'Servicio', plural: 'Servicios' },
  },
  services: [],
  fields: [],
  policies: { minNoticeMin: 60, maxAdvanceDays: 30, slotIntervalMin: 15, manualApproval: false, cancellationNoticeHours: 24, noShowAfterMin: 15, reminderHoursBefore: [24] },
  modules: [],
  messages: {},
}
const start = props.template?.current.content ?? empty
const prefix = props.template ? `template-${props.template.id}` : 'template-new'
const policyFields = [
  { key: 'minNoticeMin', label: 'Anticipación mínima (minutos)' },
  { key: 'maxAdvanceDays', label: 'Reservas hasta (días)' },
  { key: 'slotIntervalMin', label: 'Intervalo de horarios (minutos)' },
  { key: 'cancellationNoticeHours', label: 'Cancelación hasta (horas antes)' },
  { key: 'noShowAfterMin', label: 'No asistió tras (minutos)' },
] as const
type PolicyNumber = (typeof policyFields)[number]['key']
const terms = Object.keys(TERM_LABELS) as (keyof typeof TERM_LABELS)[]
const kinds = Object.keys(MESSAGE_KIND_LABELS) as (keyof typeof MESSAGE_KIND_LABELS)[]
const form = reactive({
  key: props.template?.key ?? '',
  name: props.template?.name ?? '',
  terminology: structuredClone(toRaw(start.terminology)),
  services: servicesToText(start.services),
  fields: fieldsToText(start.fields),
  // Typed as text and read as numbers when parsed, so an emptied box stays empty while staff type.
  policies: Object.fromEntries(policyFields.map((f) => [f.key, String(start.policies[f.key])])) as Record<PolicyNumber, string>,
  manualApproval: start.policies.manualApproval,
  reminders: start.policies.reminderHoursBefore.join(', '),
  modules: [...start.modules],
  messages: Object.fromEntries(kinds.map((k) => [k, start.messages[k] ?? ''])) as Record<(typeof kinds)[number], string>,
})
const invalid = ref('')
// Keys the template has that the loaded catalog does not list (or the catalog failed): still shown, so they can be removed.
const moduleChoices = computed(() => [
  ...props.modules.map((m) => ({ key: m.key, name: m.name })),
  ...form.modules.filter((k) => !props.modules.some((m) => m.key === k)).map((k) => ({ key: k, name: k })),
])

const parsed = computed(() => {
  const services = parseServices(form.services)
  const fields = parseFields(form.fields)
  const reminders = parseHours(form.reminders)
  const numbers = Object.fromEntries(policyFields.map((f) => [f.key, /^\d+$/.test(form.policies[f.key].trim()) ? Number(form.policies[f.key].trim()) : Number.NaN])) as Record<PolicyNumber, number>
  const content: TemplateContentView = {
    terminology: form.terminology,
    services: services.services,
    fields: fields.fields,
    policies: { ...numbers, manualApproval: form.manualApproval, reminderHoursBefore: reminders.filter((h) => !Number.isNaN(h)) },
    modules: form.modules,
    messages: Object.fromEntries(kinds.filter((k) => form.messages[k].trim()).map((k) => [k, form.messages[k].trim()])),
  }
  return {
    content,
    serviceErrors: services.errors,
    fieldErrors: fields.errors,
    badReminders: reminders.some((h) => Number.isNaN(h)),
    badPolicies: policyFields.filter((f) => Number.isNaN(numbers[f.key])).map((f) => f.label),
  }
})

function submit() {
  invalid.value = ''
  const p = parsed.value
  if (!props.template && !/^[a-z0-9][a-z0-9-]{1,39}$/.test(form.key)) {
    invalid.value = 'La clave es el tipo de negocio: de 2 a 40 letras minúsculas, números o guiones (p. ej. barberia).'
    return
  }
  if (!form.name.trim()) {
    invalid.value = 'Escribe el nombre de la plantilla.'
    return
  }
  if (p.serviceErrors.length) {
    invalid.value = `Revisa los servicios (${p.serviceErrors.join(', ')}): nombre | minutos | precio opcional.`
    return
  }
  if (p.fieldErrors.length) {
    invalid.value = `Revisa los campos (${p.fieldErrors.join(', ')}): clave | etiqueta | cliente, servicio o cita | tipo | sí o no | opciones de una lista.`
    return
  }
  if (p.badPolicies.length) {
    invalid.value = `Escribe un número entero en: ${p.badPolicies.join(', ')}.`
    return
  }
  if (p.badReminders) {
    invalid.value = 'Los recordatorios son horas enteras separadas por comas, p. ej. 24, 2.'
    return
  }
  emit('submit', { key: form.key, name: form.name.trim(), content: p.content })
}

</script>

<template>
  <div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
    <form class="space-y-5 rounded-lg border border-border p-4" :aria-busy="pending" @submit.prevent="submit">
      <div class="grid gap-3 sm:grid-cols-2">
        <AuthField v-if="!template" :id="`${prefix}-key`" v-model="form.key" label="Clave (tipo de negocio)" maxlength="40" :disabled="pending" />
        <AuthField :id="`${prefix}-name`" v-model="form.name" label="Nombre" maxlength="100" :disabled="pending" />
      </div>

      <fieldset class="space-y-2">
        <legend class="font-medium">Terminología</legend>
        <div v-for="term in terms" :key="term" class="grid gap-3 sm:grid-cols-2">
          <AuthField :id="`${prefix}-${term}-singular`" v-model="form.terminology[term].singular" :label="`${TERM_LABELS[term]} (singular)`" maxlength="40" :disabled="pending" />
          <AuthField :id="`${prefix}-${term}-plural`" v-model="form.terminology[term].plural" :label="`${TERM_LABELS[term]} (plural)`" maxlength="40" :disabled="pending" />
        </div>
      </fieldset>

      <div class="space-y-2">
        <Label :for="`${prefix}-services`">Servicios de ejemplo</Label>
        <p :id="`${prefix}-services-hint`" class="text-sm text-muted-foreground">Uno por línea: nombre | minutos | precio en dólares (opcional). Para escribir una barra en un nombre, usa \|, y una barra invertida antes de ella, \\.</p>
        <textarea :id="`${prefix}-services`" v-model="form.services" rows="4" :aria-describedby="`${prefix}-services-hint`" class="w-full rounded-md border border-input bg-background p-2 font-mono text-sm" :disabled="pending" />
      </div>

      <div class="space-y-2">
        <Label :for="`${prefix}-fields`">Campos personalizados</Label>
        <p :id="`${prefix}-fields-hint`" class="text-sm text-muted-foreground">
          Uno por línea: clave | etiqueta | cliente, servicio o cita | texto, número, fecha, lista, archivo o consentimiento | obligatorio (sí o no) | opciones de una lista, separadas por comas. Para escribir una barra dentro de un texto, usa \|; una coma dentro de una opción, \,; y una barra invertida antes de ellas, \\.
        </p>
        <textarea :id="`${prefix}-fields`" v-model="form.fields" rows="4" :aria-describedby="`${prefix}-fields-hint`" class="w-full rounded-md border border-input bg-background p-2 font-mono text-sm" :disabled="pending" />
      </div>

      <fieldset class="space-y-2">
        <legend class="font-medium">Políticas</legend>
        <div class="grid gap-3 sm:grid-cols-2">
          <AuthField v-for="f in policyFields" :id="`${prefix}-${f.key}`" :key="f.key" v-model="form.policies[f.key]" :label="f.label" inputmode="numeric" :disabled="pending" />
          <AuthField :id="`${prefix}-reminders`" v-model="form.reminders" label="Recordatorios (horas antes, separadas por comas)" :disabled="pending" />
        </div>
        <label class="flex items-center gap-2 text-sm"><input v-model="form.manualApproval" type="checkbox" :disabled="pending" /> El negocio aprueba cada reserva</label>
      </fieldset>

      <fieldset class="space-y-2">
        <legend class="font-medium">Módulos con los que empieza</legend>
        <p class="text-sm text-muted-foreground">Dentro de lo que permita el plan del negocio.</p>
        <AuthMessage v-if="modulesFailed" error>No pudimos cargar el catálogo de módulos. Recarga la página para elegirlos; los que ya tiene la plantilla siguen abajo.</AuthMessage>
        <label v-for="m in moduleChoices" :key="m.key" class="flex items-center gap-2 text-sm">
          <input v-model="form.modules" type="checkbox" :value="m.key" :disabled="pending" /> {{ m.name }} <span class="text-muted-foreground">{{ m.key }}</span>
        </label>
        <p v-if="!moduleChoices.length && !modulesFailed" class="text-sm text-muted-foreground">El catálogo de módulos está vacío.</p>
      </fieldset>

      <fieldset class="space-y-2">
        <legend class="font-medium">Textos de mensajes</legend>
        <p class="text-sm text-muted-foreground">Vacío usa el texto de la plataforma. Variables: {cliente}, {servicio}, {fecha}, {hora}, {profesional}, {link_gestion}.</p>
        <div v-for="k in kinds" :key="k" class="space-y-1">
          <Label :for="`${prefix}-message-${k}`">{{ MESSAGE_KIND_LABELS[k] }}</Label>
          <textarea :id="`${prefix}-message-${k}`" v-model="form.messages[k]" rows="2" maxlength="1000" class="w-full rounded-md border border-input bg-background p-2 text-sm" :disabled="pending" />
        </div>
      </fieldset>

      <AuthMessage v-if="invalid" error>{{ invalid }}</AuthMessage>
      <div class="flex gap-2">
        <Button type="submit" :disabled="pending">{{ template ? `Publicar versión ${template.current.version + 1}` : 'Crear plantilla' }}</Button>
        <Button type="button" variant="outline" :disabled="pending" @click="emit('cancel')">Cancelar</Button>
      </div>
    </form>
    <AdminBookingPreview :content="parsed.content" :business-name="form.name.trim() || 'Tu negocio'" />
  </div>
</template>
