<script setup lang="ts">
import type { PlanTermsInput, PlanView } from '@saas/shared'
import { minorDigits } from '../../utils/platform'

// Creates a plan, or publishes a new version of one (`plan` given): tenants keep their version until migrated.
// `moduleKeys`: the catalog's keys (SA-14), to name unknown ones before the API refuses them; unset if not loaded.
const props = defineProps<{ plan?: PlanView; pending: boolean; moduleKeys?: string[] }>()
const emit = defineEmits<{ submit: [body: { code: string; name: string; terms: PlanTermsInput }]; cancel: [] }>()

const current = props.plan?.current
const optional = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v))
const form = reactive({
  code: props.plan?.code ?? '',
  name: props.plan?.name ?? '',
  price: current ? (current.priceCents / 10 ** minorDigits(current.currency)).toFixed(minorDigits(current.currency)) : '',
  currency: current?.currency ?? 'USD',
  maxProfessionals: optional(current?.maxProfessionals),
  maxLocations: optional(current?.maxLocations),
  maxBookingsPerMonth: optional(current?.maxBookingsPerMonth),
  whatsappCredits: String(current?.whatsappCredits ?? 0),
  smsCredits: String(current?.smsCredits ?? 0),
  modules: current?.modules.join(', ') ?? '',
})
const invalid = ref('')
// Without the catalog the keys cannot be checked here, and the API's refusal reads as a generic error: say so up front.
const modulesHint = computed(() =>
  props.moduleKeys
    ? 'Claves del catálogo de módulos, separadas por comas'
    : 'Claves del catálogo de módulos, separadas por comas. No pudimos cargar el catálogo: revisa en la pestaña Módulos que cada clave exista.',
)
const prefix = props.plan ? `plan-${props.plan.id}` : 'plan-new'

// Empty limit = unlimited. Counts are whole numbers; the API checks ranges again.
const whole = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : Number.NaN)
const limit = (v: string) => (v.trim() === '' ? null : whole(v))

function submit() {
  invalid.value = ''
  // The API stores the price in the currency's smallest unit (cents for USD, yen for JPY).
  const digits = minorDigits(form.currency.trim().toUpperCase())
  const price = form.price.trim().replace(',', '.')
  const pattern = digits ? new RegExp(`^\\d+(\\.\\d{1,${digits}})?$`) : /^\d+$/
  const priceCents = pattern.test(price) ? Math.round(Number(price) * 10 ** digits) : Number.NaN
  const terms = {
    priceCents,
    currency: form.currency.trim().toUpperCase(),
    maxProfessionals: limit(form.maxProfessionals),
    maxLocations: limit(form.maxLocations),
    maxBookingsPerMonth: limit(form.maxBookingsPerMonth),
    whatsappCredits: whole(form.whatsappCredits),
    smsCredits: whole(form.smsCredits),
    modules: form.modules.split(',').map((m) => m.trim().toLowerCase()).filter(Boolean),
  }
  // Same key shape as the API (MODULE_KEY in core), checked here so the message can name the field.
  if (!terms.modules.every((m) => /^[a-z0-9][a-z0-9-]{1,39}$/.test(m))) {
    invalid.value = 'Cada módulo es una clave de 2 a 40 letras minúsculas, números o guiones, sin espacios (p. ej. api-access).'
    return
  }
  const unknown = props.moduleKeys ? terms.modules.filter((m) => !props.moduleKeys!.includes(m)) : []
  if (unknown.length) {
    invalid.value = `Estos módulos no están en el catálogo: ${unknown.join(', ')}. Agrégalos en la pestaña Módulos o quítalos del plan.`
    return
  }
  const numbers = [terms.priceCents, terms.maxProfessionals, terms.maxLocations, terms.maxBookingsPerMonth, terms.whatsappCredits, terms.smsCredits]
  if (numbers.some((n) => Number.isNaN(n))) {
    invalid.value = 'Usa números enteros (el precio admite los decimales de su moneda). Deja un límite vacío para que sea ilimitado.'
    return
  }
  if (!form.name.trim() || (!props.plan && !form.code.trim())) {
    invalid.value = 'El código y el nombre son obligatorios.'
    return
  }
  // Same rules as the API (PLAN_CODE and ISO 4217 in core), checked here so the message names the field.
  if (!props.plan && !/^[a-z0-9][a-z0-9-]{1,39}$/.test(form.code.trim())) {
    invalid.value = 'El código va en minúsculas, números o guiones, de 2 a 40 caracteres y sin espacios (p. ej. pro-2027).'
    return
  }
  if (!/^[A-Z]{3}$/.test(terms.currency)) {
    invalid.value = 'La moneda es un código de 3 letras, p. ej. USD.'
    return
  }
  emit('submit', { code: form.code.trim(), name: form.name.trim(), terms })
}
</script>

<template>
  <form class="space-y-4 rounded-lg border border-border p-4" :aria-busy="pending" @submit.prevent="submit">
    <p v-if="plan" class="text-sm text-muted-foreground">
      Se publicará la versión {{ plan.current.version + 1 }}. Los negocios que ya tienen este plan conservan su versión hasta que los migres.
    </p>
    <div class="grid gap-3 sm:grid-cols-2">
      <AuthField v-if="!plan" :id="`${prefix}-code`" v-model="form.code" label="Código" hint="Minúsculas, números y guiones, p. ej. pro-2027" :disabled="pending" />
      <AuthField :id="`${prefix}-name`" v-model="form.name" label="Nombre" :disabled="pending" />
      <AuthField :id="`${prefix}-price`" v-model="form.price" label="Precio mensual" inputmode="decimal" :disabled="pending" />
      <AuthField :id="`${prefix}-currency`" v-model="form.currency" label="Moneda" hint="Código ISO, p. ej. USD" :disabled="pending" />
      <AuthField :id="`${prefix}-pros`" v-model="form.maxProfessionals" label="Profesionales" hint="Vacío = ilimitado" inputmode="numeric" :disabled="pending" />
      <AuthField :id="`${prefix}-locations`" v-model="form.maxLocations" label="Sedes" hint="Vacío = ilimitado" inputmode="numeric" :disabled="pending" />
      <AuthField :id="`${prefix}-bookings`" v-model="form.maxBookingsPerMonth" label="Reservas al mes" hint="Vacío = ilimitado" inputmode="numeric" :disabled="pending" />
      <AuthField :id="`${prefix}-whatsapp`" v-model="form.whatsappCredits" label="Créditos de WhatsApp al mes" inputmode="numeric" :disabled="pending" />
      <AuthField :id="`${prefix}-sms`" v-model="form.smsCredits" label="Créditos de SMS al mes" inputmode="numeric" :disabled="pending" />
      <AuthField :id="`${prefix}-modules`" v-model="form.modules" label="Módulos incluidos" :hint="modulesHint" :disabled="pending" />
    </div>
    <AuthMessage v-if="invalid" error>{{ invalid }}</AuthMessage>
    <div class="flex gap-2">
      <Button type="submit" :disabled="pending">{{ plan ? 'Publicar nueva versión' : 'Crear plan' }}</Button>
      <Button type="button" variant="outline" :disabled="pending" @click="emit('cancel')">Cancelar</Button>
    </div>
  </form>
</template>
