<script setup lang="ts">
import type { ScheduleBlockView, ScheduleConflict, ScheduleView } from '@saas/shared'
import { focusFirstError } from '../../utils/auth'
import { dayError, dayText, endFromInput, endToInput, WEEKDAY_NAMES, WEEKDAYS, weekdaysText } from '../../utils/schedule'

// NA-14: when the business opens and when each professional works. Everyone reads (a professional, only their own);
// `canManage` (owner, admin) shows the write buttons. The API enforces the same rules and checks every block again.
const props = defineProps<{ tenantId: string; canManage: boolean }>()
const { $api } = useNuxtApp()
const base = computed(() => `/api/tenants/${encodeURIComponent(props.tenantId)}`)
const schedule = ref<ScheduleView | null>(null)
const failed = ref(false)
const pending = ref(false)
const error = ref('')
const notice = ref('')
/** Whose week is open: the business's (null) or a professional's. */
const editing = ref<{ professional: ScheduleView['professionals'][number] | null } | null>(null)
/** Blocks per weekday (0 = Sunday) as the inputs hold them; `key` keeps each row's inputs when another is removed. */
const days = ref<{ key: number; start: string; end: string }[][]>([])
const errors = ref<Record<number, string>>({})
const formElement = ref<HTMLFormElement | null>(null)
let nextKey = 0
watch(days, () => (errors.value = {}), { deep: true })

const weeks = computed(() => (schedule.value ? [{ professional: null, name: 'Tu negocio', blocks: schedule.value.blocks }, ...schedule.value.professionals.map((p) => ({ professional: p, name: p.name, blocks: p.blocks }))] : []))
const editingName = computed(() => editing.value?.professional?.name ?? 'tu negocio')

const dayOff = (professional: unknown) => (professional ? 'No trabaja' : 'Cerrado')

async function load() {
  failed.value = false
  try {
    schedule.value = await $api<ScheduleView>(`${base.value}/schedule`)
  } catch {
    failed.value = true
  }
}

const fill = (blocks: ScheduleBlockView[]) => {
  days.value = WEEKDAY_NAMES.map((_, d) => blocks.filter((b) => b.weekday === d).map((b) => ({ key: nextKey++, start: b.start, end: endToInput(b.end) })))
}

function open(professional: ScheduleView['professionals'][number] | null, blocks: ScheduleBlockView[]) {
  fill(blocks)
  errors.value = {}
  error.value = ''
  notice.value = ''
  editing.value = { professional }
}

const copyMonday = () => {
  for (const d of [2, 3, 4, 5]) days.value[d] = days.value[1]!.map((b) => ({ ...b, key: nextKey++ }))
}

function failureText(cause: unknown) {
  const { status, data } = cause as { status?: number; data?: { code?: string; data?: Partial<ScheduleConflict> } }
  const conflict = data?.data
  if (conflict?.code === 'outside_opening_hours') return `El horario se sale del de tu negocio: ${weekdaysText(conflict.weekdays ?? [])}.`
  if (conflict?.code === 'professionals_outside')
    return `Hay profesionales que trabajan fuera de ese horario: ${(conflict.professionals ?? []).map((p) => `${p.name} (${weekdaysText(p.weekdays)})`).join(', ')}. Cambia primero su horario.`
  if (data?.code === 'plan_limit_reached') return 'Tu plan no incluye una sede, así que no puedes definir un horario.'
  if (status === 423) return 'Tu negocio está suspendido: solo puedes ver sus datos. Contáctanos para reactivarlo.'
  if (status === 403) return 'No tienes permiso para cambiar los horarios.'
  if (status === 404) return 'Ese profesional ya no está en tu equipo. Recarga la página.'
  return 'No pudimos guardar el horario. Comprueba tu conexión e inténtalo de nuevo.'
}

async function save() {
  if (pending.value || !editing.value) return
  errors.value = Object.fromEntries(days.value.map((blocks, d) => [d, dayError(blocks)]))
  if (Object.values(errors.value).some(Boolean)) {
    await nextTick()
    return focusFirstError(formElement.value)
  }
  const { professional } = editing.value
  pending.value = true
  error.value = ''
  try {
    const blocks = days.value.flatMap((list, weekday) => list.map((b) => ({ weekday, start: b.start, end: endFromInput(b.end) })))
    const url = professional ? `${base.value}/professionals/${professional.id}/schedule` : `${base.value}/schedule`
    schedule.value = await $api<ScheduleView>(url, { method: 'PUT', body: { blocks } })
    notice.value = `Guardaste el horario de ${editingName.value}.`
    editing.value = null
  } catch (cause) {
    error.value = failureText(cause)
  } finally {
    pending.value = false
  }
}

onMounted(load)
</script>

<template>
  <section class="space-y-4" aria-label="Horarios">
    <h2 class="text-lg font-semibold">Horarios</h2>
    <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <template v-if="failed">
      <AuthMessage error>No pudimos cargar los horarios. Comprueba tu conexión e inténtalo de nuevo.</AuthMessage>
      <Button class="w-full" @click="load">Reintentar</Button>
    </template>
    <p v-else-if="!schedule" role="status" class="text-sm text-muted-foreground">Cargando horarios…</p>

    <form v-else-if="editing" ref="formElement" class="space-y-4" novalidate :aria-label="`Horario de ${editingName}`" :aria-busy="pending" @submit.prevent="save">
      <p class="text-sm text-muted-foreground">Horario de {{ editingName }}. Agrega varios bloques en un día para un turno partido; un día sin bloques queda libre. Las citas ya reservadas se conservan.</p>
      <div class="flex flex-wrap gap-2">
        <Button v-if="editing.professional" type="button" size="sm" variant="outline" :disabled="pending" @click="fill(schedule.blocks)">Usar el horario del negocio</Button>
        <Button type="button" size="sm" variant="outline" :disabled="pending" @click="copyMonday">Copiar el lunes hasta el viernes</Button>
      </div>
      <fieldset v-for="d in WEEKDAYS" :key="d" class="min-w-0 space-y-2 rounded-lg border border-border p-3" :disabled="pending">
        <legend class="px-1 text-sm font-medium">{{ WEEKDAY_NAMES[d] }}</legend>
        <p v-if="!days[d]?.length" class="text-sm text-muted-foreground">{{ dayOff(editing.professional) }}</p>
        <div v-for="(b, i) in days[d]" :key="b.key" class="flex flex-wrap items-center gap-2">
          <Input v-model="b.start" type="time" class="w-auto" :aria-label="`${WEEKDAY_NAMES[d]}, bloque ${i + 1}: desde`" :aria-invalid="!!errors[d]" :aria-describedby="errors[d] ? `schedule-error-${d}` : undefined" />
          <span aria-hidden="true">–</span>
          <Input v-model="b.end" type="time" class="w-auto" :aria-label="`${WEEKDAY_NAMES[d]}, bloque ${i + 1}: hasta`" :aria-invalid="!!errors[d]" :aria-describedby="errors[d] ? `schedule-error-${d}` : undefined" />
          <Button type="button" size="sm" variant="outline" :aria-label="`Quitar bloque ${i + 1} del ${WEEKDAY_NAMES[d].toLowerCase()}`" @click="days[d]!.splice(i, 1)">Quitar</Button>
        </div>
        <p v-if="errors[d]" :id="`schedule-error-${d}`" class="text-sm text-destructive" aria-live="polite">{{ errors[d] }}</p>
        <Button v-if="(days[d]?.length ?? 0) < 10" type="button" size="sm" variant="outline" :aria-label="`Agregar bloque el ${WEEKDAY_NAMES[d].toLowerCase()}`" @click="days[d]!.push({ key: nextKey++, start: '', end: '' })">Agregar bloque</Button>
      </fieldset>
      <div class="flex gap-2">
        <Button type="submit" :disabled="pending">{{ pending ? 'Guardando…' : 'Guardar horario' }}</Button>
        <Button type="button" variant="outline" :disabled="pending" @click="editing = null; error = ''">Cancelar</Button>
      </div>
    </form>

    <template v-else>
      <p v-if="schedule.timeZone" class="text-sm text-muted-foreground">Hora local de {{ schedule.timeZone }}.</p>
      <ul class="divide-y divide-border rounded-lg border border-border text-sm">
        <li v-for="w in weeks" :key="w.professional?.id ?? 'business'" class="space-y-2 p-4">
          <p class="font-medium break-words">{{ w.name }}</p>
          <dl v-if="w.blocks.length" class="space-y-1">
            <div v-for="d in WEEKDAYS" :key="d" class="flex justify-between gap-3">
              <dt class="text-muted-foreground">{{ WEEKDAY_NAMES[d] }}</dt>
              <dd class="text-right">{{ dayText(w.blocks, d) || dayOff(w.professional) }}</dd>
            </div>
          </dl>
          <p v-else class="text-muted-foreground">Sin horario: no se puede reservar.</p>
          <Button v-if="canManage" size="sm" variant="outline" :aria-label="`Editar horario de ${w.professional ? w.name : 'tu negocio'}`" @click="open(w.professional, w.blocks)">Editar</Button>
        </li>
      </ul>
      <p v-if="canManage && !schedule.professionals.length" class="text-sm text-muted-foreground">Cuando invites a un profesional a tu equipo, aquí podrás definir su horario.</p>
    </template>
  </section>
</template>
