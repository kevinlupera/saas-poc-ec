<script setup lang="ts">
import type { BusinessTypeView } from '@saas/shared'
import { minutesText, TERM_LABELS } from '../../utils/templates'

// What a business type preloads, or what a business has now (NA-01).
const props = defineProps<{
  title: string
  terminology: BusinessTypeView['terminology'] | null
  services: { name: string; durationMin: number; hidden?: boolean }[]
  fields: BusinessTypeView['fields']
  policies: BusinessTypeView['policies'] | null
}>()
const terms = computed(() => (props.terminology ? Object.entries(props.terminology).map(([k, t]) => ({ label: TERM_LABELS[k as keyof typeof TERM_LABELS], word: t.singular })) : []))
</script>

<template>
  <section class="space-y-3 rounded-lg border border-border p-4 text-sm" :aria-label="title">
    <h2 class="font-semibold">{{ title }}</h2>
    <dl class="space-y-3">
      <div v-if="terms.length">
        <dt class="text-muted-foreground">Palabras</dt>
        <dd v-for="t in terms" :key="t.label">{{ t.label }}: {{ t.word }}</dd>
      </div>
      <div>
        <dt class="text-muted-foreground">Servicios</dt>
        <dd v-for="(s, i) in services" :key="i">{{ s.name }} ({{ minutesText(s.durationMin) }}){{ s.hidden ? ' (oculto)' : '' }}</dd>
        <dd v-if="!services.length">Ninguno todavía</dd>
      </div>
      <div v-if="fields.length">
        <dt class="text-muted-foreground">Datos que pedirás</dt>
        <dd v-for="f in fields" :key="f.key">{{ f.label }}{{ f.required ? ' (obligatorio)' : '' }}</dd>
      </div>
      <div v-if="policies">
        <dt class="text-muted-foreground">Reglas de reserva</dt>
        <dd>Reservas con al menos {{ minutesText(policies.minNoticeMin) }} y hasta {{ policies.maxAdvanceDays }} días de anticipación</dd>
        <dd>Horarios cada {{ minutesText(policies.slotIntervalMin) }}</dd>
        <dd>Cancelación hasta {{ policies.cancellationNoticeHours }} h antes</dd>
      </div>
    </dl>
  </section>
</template>
