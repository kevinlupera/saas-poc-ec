<script setup lang="ts">
import type { TemplateContentView } from '@saas/shared'
import { minutesText } from '../../utils/templates'

// SA-13: what a new business's booking page looks like with this template, before anyone publishes it. Sample data
// only: the real page (CL-01) shows the business's own services and professionals.
const props = defineProps<{ content: TemplateContentView; businessName: string }>()
const t = computed(() => props.content.terminology)
const money = new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' })
const askedFields = computed(() => props.content.fields.filter((f) => f.entity !== 'service'))
const reminders = computed(() => props.content.policies.reminderHoursBefore.map((h) => minutesText(h * 60)).join(' y '))
</script>

<template>
  <section aria-label="Vista previa de la página de reservas" class="space-y-4 rounded-lg border border-border bg-background p-4 text-sm">
    <header>
      <p class="text-xs uppercase tracking-wide text-muted-foreground">Vista previa</p>
      <h4 class="text-lg font-semibold">{{ businessName }}</h4>
      <p class="text-muted-foreground">Reserva tu {{ t.appointment.singular.toLowerCase() }} en línea</p>
    </header>
    <div class="space-y-2">
      <p class="font-medium">1. Elige un {{ t.service.singular.toLowerCase() }}</p>
      <ul class="divide-y divide-border rounded-md border border-border">
        <li v-for="(s, i) in content.services" :key="i" class="flex justify-between gap-3 p-2">
          <span>{{ s.name }} <span class="text-muted-foreground">· {{ minutesText(s.durationMin) }}</span></span>
          <span v-if="s.priceCents !== null">{{ money.format(s.priceCents / 100) }}</span>
        </li>
        <li v-if="!content.services.length" class="p-2 text-muted-foreground">Sin {{ t.service.plural.toLowerCase() }} de ejemplo.</li>
      </ul>
    </div>
    <p class="font-medium">2. Elige {{ t.professional.singular.toLowerCase() }} y horario</p>
    <div class="space-y-2">
      <p class="font-medium">3. Tus datos</p>
      <ul class="space-y-1">
        <li>Nombre y teléfono</li>
        <li v-for="f in askedFields" :key="f.key">
          {{ f.label }}<template v-if="f.required"> (obligatorio)</template><template v-if="f.options?.length">: {{ f.options.join(' / ') }}</template>
        </li>
      </ul>
    </div>
    <ul class="space-y-1 text-muted-foreground">
      <li v-if="Number.isFinite(content.policies.minNoticeMin) && content.policies.minNoticeMin">Reserva con al menos {{ minutesText(content.policies.minNoticeMin) }} de anticipación.</li>
      <li v-if="Number.isFinite(content.policies.cancellationNoticeHours)">Puedes cancelar hasta {{ content.policies.cancellationNoticeHours }} {{ content.policies.cancellationNoticeHours === 1 ? 'hora' : 'horas' }} antes.</li>
      <li v-if="content.policies.manualApproval">El negocio confirma cada {{ t.appointment.singular.toLowerCase() }} antes de que quede reservada.</li>
      <li v-if="reminders">Te recordamos tu {{ t.appointment.singular.toLowerCase() }} {{ reminders }} antes.</li>
    </ul>
    <Button type="button" disabled class="w-full">Reservar {{ t.appointment.singular.toLowerCase() }}</Button>
  </section>
</template>
