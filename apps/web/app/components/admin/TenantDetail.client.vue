<script setup lang="ts">
import type { PlanView, TenantDetailView } from '@saas/shared'
import { LoaderCircle } from 'lucide-vue-next'
import { limitText, memberRoleLabel, ownerEmailUncertainAdvice, TENANT_STATUS_LABELS, usePlatformAction } from '../../utils/platform'

// SA-02: what support needs about one tenant. A superadmin (`canManage`) can also change its plan (SA-07 route) and
// suspend or reactivate it (SA-03), and start its one trial (SA-08); the API enforces the same rule.
const props = defineProps<{ tenantId: string; canManage: boolean; canManagePayments: boolean }>()
const emit = defineEmits<{ close: []; changed: []; invited: [] }>()
const { $api } = useNuxtApp()
const { pending, error, run } = usePlatformAction()
const detail = ref<TenantDetailView | null>(null)
const plans = ref<PlanView[]>([])
const planId = ref('')
const reason = ref('')
const notice = ref('')
const invalid = ref('')
const plansFailed = ref(false)
// Bumped after a plan change: the modules section loads again, since the plan decides which modules are on.
const modulesVersion = ref(0)
const statusReason = ref('')
// Its own request state: a 409 here means another staff member changed the status first.
const statusAction = usePlatformAction('Otra persona del equipo ya cambió el estado de este negocio. Te mostramos el estado actual.')
// SA-08: a 409 names why the business cannot start a trial now; each reason gets its own message.
const trialAction = usePlatformAction()
const TRIAL_REFUSALS: Record<string, string> = {
  trial_already_used: 'Este negocio ya tuvo su prueba. Te mostramos el estado actual.',
  paid_plan: 'Este negocio tiene un plan pagado: la prueba lo reemplazaría. Solo se ofrece sin plan o con un plan de precio 0.',
  tenant_suspended: 'Este negocio está suspendido: reactívalo antes de empezar una prueba.',
}
// A plan with a price, as far as the plan list shows it (the version it is on, when that is the current one): the API
// refuses a trial over it, so the form is not offered. An older version shows the form; the API still decides.
const onPaidPlan = computed(() => {
  const current = detail.value?.plan
  if (!current || current.outdated) return false
  return (plans.value.find((p) => p.id === current.id)?.current.priceCents ?? 0) > 0
})
const trialPlanId = ref('')
const trialReason = ref('')
// SA-05: the owner's email again (a link to set a password, or to sign in), for one that did not arrive.
const inviteAction = usePlatformAction('Este negocio no tiene dueño a quien escribir.')
async function resendInvitation() {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  statusAction.error.value = ''
  trialAction.error.value = ''
  await inviteAction.run(async () => {
    const sent = await $api(`/api/platform/tenants/${props.tenantId}/owner-invitation`, { method: 'POST' })
    // A note from the creation about the first email is outdated once this one has an answer. Without an answer (no
    // connection, an error page) the note stays, since what became of this email is unknown.
    emit('invited')
    if (sent.email === 'failed') return void (inviteAction.error.value = `No pudimos enviar el email a ${sent.ownerEmail}. Inténtalo de nuevo en un momento.`)
    if (sent.email === 'uncertain')
      return void (inviteAction.error.value = `El servicio de correo no confirmó el email a ${sent.ownerEmail}: puede llegar igual. ${ownerEmailUncertainAdvice(sent.ownerHasPassword)}`)
    notice.value = sent.ownerHasPassword
      ? `Enviamos a ${sent.ownerEmail} un email para iniciar sesión: ya tiene contraseña.`
      : `Enviamos a ${sent.ownerEmail} un nuevo enlace para crear su contraseña (vence en 7 días).`
  })
}
// One change at a time: the plan and status forms share `saving`, which keeps the detail open until the list is refreshed.
const busy = computed(() => pending.value || statusAction.pending.value || trialAction.pending.value || inviteAction.pending.value)
// Saving a plan change (not the first load): closing then would drop the list refresh that follows the change.
const saving = ref(false)
const dateTime = new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium', timeStyle: 'short' })
const date = new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium' })
// The month of the plan limit, named in its own time zone (the instant alone reads as the previous month east of UTC).
const monthName = (d: TenantDetailView) => {
  try {
    return new Intl.DateTimeFormat('es-EC', { month: 'long', year: 'numeric', timeZone: d.usage.timeZone }).format(new Date(d.usage.monthStart))
  } catch {
    return 'este mes'
  }
}

async function load() {
  const result = await $api(`/api/platform/tenants/${props.tenantId}`)
  detail.value = result
}

async function changePlan() {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  statusAction.error.value = ''
  trialAction.error.value = ''
  inviteAction.error.value = ''
  if (!planId.value || !reason.value.trim()) {
    invalid.value = 'Elige un plan y escribe el motivo del cambio.'
    return
  }
  let done = false
  saving.value = true
  try {
    await run(async () => {
      await $api(`/api/platform/tenants/${props.tenantId}/plan`, { method: 'PUT', body: { planId: planId.value, reason: reason.value.trim() } })
      done = true
    })
  } finally {
    saving.value = false
  }
  if (!done) return
  notice.value = 'Plan actualizado. Los límites aplican desde ya.'
  reason.value = ''
  modulesVersion.value++
  emit('changed')
  try {
    await load()
  } catch {
    invalid.value = 'El cambio se guardó, pero no pudimos recargar el detalle.'
  }
}

// SA-03: a suspended tenant is read-only (its data is kept); the reason goes to the audit.
async function changeStatus(action: 'suspension' | 'reactivation') {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  statusAction.error.value = ''
  trialAction.error.value = ''
  inviteAction.error.value = ''
  if (!statusReason.value.trim()) {
    invalid.value = action === 'suspension' ? 'Escribe el motivo de la suspensión.' : 'Escribe el motivo de la reactivación.'
    return
  }
  let done = false
  saving.value = true
  try {
    await statusAction.run(async () => {
      await $api(`/api/platform/tenants/${props.tenantId}/${action}`, { method: 'POST', body: { reason: statusReason.value.trim() } })
      done = true
    })
  } finally {
    saving.value = false
  }
  if (!done) {
    // Show the status as it is now, so the button offers what is still possible. When someone else already changed
    // it (409), the reason was written for the action that failed: clear it rather than send it with the opposite
    // one, and refresh the list. Any other failure keeps the reason for a retry.
    const before = detail.value?.status
    await load().catch(() => {})
    if (detail.value && detail.value.status !== before) {
      statusReason.value = ''
      emit('changed')
    }
    return
  }
  notice.value =
    action === 'suspension'
      ? 'Negocio suspendido: queda en solo lectura y sus datos se conservan.'
      : 'Negocio reactivado: puede volver a trabajar con normalidad.'
  statusReason.value = ''
  emit('changed')
  try {
    await load()
  } catch {
    invalid.value = 'El cambio se guardó, pero no pudimos recargar el detalle.'
  }
}

// SA-08: the business uses the plan until the trial ends; then the trial policy decides. One trial per business.
async function startTrial() {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  statusAction.error.value = ''
  trialAction.error.value = ''
  inviteAction.error.value = ''
  if (!trialPlanId.value || !trialReason.value.trim()) {
    invalid.value = 'Elige el plan de la prueba y escribe el motivo.'
    return
  }
  let endsAt = ''
  saving.value = true
  try {
    await trialAction.run(async () => {
      try {
        const started = await $api(`/api/platform/tenants/${props.tenantId}/trial`, { method: 'POST', body: { planId: trialPlanId.value, reason: trialReason.value.trim() } })
        endsAt = started.endsAt
      } catch (cause) {
        const code = (cause as { data?: { data?: { code?: string } } })?.data?.data?.code
        if (code && TRIAL_REFUSALS[code]) trialAction.error.value = TRIAL_REFUSALS[code]
        else throw cause
      }
    })
  } finally {
    saving.value = false
  }
  if (!endsAt) {
    // Someone else may have started it: show the detail as it is now, so the form goes away if the trial is used, and
    // refresh the list behind it when the business changed.
    const before = JSON.stringify([detail.value?.status, detail.value?.trial])
    await load().catch(() => {})
    if (detail.value && JSON.stringify([detail.value.status, detail.value.trial]) !== before) emit('changed')
    return
  }
  notice.value = `Prueba iniciada hasta el ${date.format(new Date(endsAt))}.`
  trialReason.value = ''
  modulesVersion.value++
  emit('changed')
  try {
    await load()
  } catch {
    invalid.value = 'El cambio se guardó, pero no pudimos recargar el detalle.'
  }
}

// Focus moves into the detail when it opens, so keyboard and screen-reader users keep their place.
const title = ref<HTMLElement | null>(null)

onMounted(async () => {
  title.value?.focus()
  await run(load)
  if (!props.canManage) return
  // The plan choices only serve the change form: their failure is reported there, never over the detail.
  try {
    const list = await $api('/api/platform/plans')
    plans.value = list
  } catch {
    plansFailed.value = true
  }
})
</script>

<template>
  <section class="space-y-6 rounded-lg border border-border p-4" aria-labelledby="tenant-detail-title">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <h3 id="tenant-detail-title" ref="title" tabindex="-1" class="text-lg font-semibold focus:outline-none">{{ detail?.name ?? 'Negocio' }}</h3>
      <Button variant="outline" size="sm" :disabled="saving" @click="emit('close')">Volver a la lista</Button>
    </div>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <div v-if="pending && !detail" role="status" class="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle class="h-4 w-4 animate-spin" aria-hidden="true" /> Cargando negocio…
    </div>
    <template v-if="detail">
      <dl class="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        <dt class="text-muted-foreground">Slug</dt><dd>{{ detail.slug }}</dd>
        <dt class="text-muted-foreground">Estado</dt><dd>{{ TENANT_STATUS_LABELS[detail.status] }}</dd>
        <dt class="text-muted-foreground">Plan</dt>
        <dd>{{ detail.plan ? `${detail.plan.name} v${detail.plan.version}${detail.plan.outdated ? ' (versión anterior)' : ''}` : 'Sin plan' }}</dd>
        <dt class="text-muted-foreground">Prueba</dt>
        <dd>{{ detail.trial.endsAt ? `Hasta el ${date.format(new Date(detail.trial.endsAt))}` : detail.trial.used ? 'Ya la usó' : 'No la ha usado' }}</dd>
        <dt class="text-muted-foreground">Tipo</dt><dd>{{ detail.vertical ?? '—' }}</dd>
        <dt class="text-muted-foreground">Alta</dt><dd>{{ date.format(new Date(detail.createdAt)) }}</dd>
        <dt class="text-muted-foreground">Último acceso del equipo</dt><dd>{{ detail.lastAccessAt ? date.format(new Date(detail.lastAccessAt)) : 'Sin datos' }}</dd>
      </dl>

      <div class="space-y-2">
        <h4 class="font-medium">Uso frente a los límites del plan</h4>
        <ul class="grid gap-2 text-sm sm:grid-cols-3">
          <li>Profesionales: {{ detail.usage.professionals.used }} de {{ limitText(detail.usage.professionals.limit) }}</li>
          <li>Sedes: {{ detail.usage.locations.used }} de {{ limitText(detail.usage.locations.limit) }}</li>
          <li>Reservas de {{ monthName(detail) }}: {{ detail.usage.bookingsThisMonth.used }} de {{ limitText(detail.usage.bookingsThisMonth.limit) }}</li>
        </ul>
      </div>

      <div class="space-y-2">
        <h4 class="font-medium">Equipo del negocio</h4>
        <ul class="space-y-1 text-sm">
          <li v-for="m in detail.staff" :key="m.userId"><span class="font-medium">{{ m.name }}</span> · <span class="break-all">{{ m.email }}</span> · {{ memberRoleLabel(m.role) }}</li>
          <li v-if="!detail.staff.length" class="text-muted-foreground">Sin miembros.</li>
        </ul>
        <Button v-if="props.canManage && detail.staff.some((m) => m.role === 'owner')" variant="outline" size="sm" :disabled="busy" @click="resendInvitation">
          Enviar de nuevo el email al dueño
        </Button>
        <AuthMessage v-if="inviteAction.error.value" error>{{ inviteAction.error.value }}</AuthMessage>
      </div>

      <div class="space-y-2">
        <h4 class="font-medium">Suspensiones</h4>
        <ul class="space-y-1 text-sm">
          <li v-for="(h, i) in detail.statusHistory" :key="i">
            {{ dateTime.format(new Date(h.at)) }}: {{ h.kind === 'suspended' ? 'suspendido' : 'reactivado' }} ({{ h.actor }}): {{ h.reason }}
          </li>
          <li v-if="!detail.statusHistory.length" class="text-muted-foreground">Nunca se suspendió.</li>
        </ul>
      </div>

      <AdminTenantModules :key="modulesVersion" :tenant-id="props.tenantId" :can-manage="props.canManage" />

      <AdminTenantPayments :tenant-id="props.tenantId" :can-manage="props.canManagePayments" />

      <div class="space-y-2">
        <h4 class="font-medium">Historial de suscripción</h4>
        <ul class="space-y-1 text-sm">
          <li v-for="(h, i) in detail.subscriptionHistory" :key="i">
            {{ dateTime.format(new Date(h.at)) }}: {{ h.from ? `${h.from.planCode} v${h.from.version}` : 'sin plan' }} → {{ h.to.planCode }} v{{ h.to.version }}
            ({{ h.kind === 'migrated' ? 'migración' : 'cambio de plan' }}, {{ h.actor }}): {{ h.reason }}
          </li>
          <li v-if="!detail.subscriptionHistory.length" class="text-muted-foreground">Sin cambios de plan.</li>
        </ul>
      </div>

      <form v-if="props.canManage" class="flex flex-wrap items-end gap-3" :aria-busy="busy" @submit.prevent="changePlan">
        <div class="space-y-2">
          <Label for="tenant-plan">Cambiar plan</Label>
          <select id="tenant-plan" v-model="planId" class="h-10 rounded-md border border-input bg-background px-3 text-sm" :disabled="busy">
            <option value="" disabled>Elige un plan</option>
            <option v-for="p in plans" :key="p.id" :value="p.id">{{ p.name }} (v{{ p.current.version }})</option>
          </select>
        </div>
        <div class="min-w-56 flex-1"><AuthField id="tenant-plan-reason" v-model="reason" label="Motivo del cambio" maxlength="500" :disabled="busy" /></div>
        <Button type="submit" :disabled="busy">Cambiar plan</Button>
      </form>
      <form v-if="props.canManage" class="flex flex-wrap items-end gap-3" :aria-busy="busy" @submit.prevent="changeStatus(detail.status === 'suspended' ? 'reactivation' : 'suspension')">
        <div class="min-w-56 flex-1">
          <AuthField id="tenant-status-reason" v-model="statusReason" :label="detail.status === 'suspended' ? 'Motivo de la reactivación' : 'Motivo de la suspensión'" maxlength="500" :disabled="busy" />
        </div>
        <Button type="submit" :variant="detail.status === 'suspended' ? 'default' : 'destructive'" :disabled="busy">
          {{ detail.status === 'suspended' ? 'Reactivar negocio' : 'Suspender negocio' }}
        </Button>
      </form>
      <form v-if="props.canManage && !detail.trial.used && detail.status !== 'suspended' && !onPaidPlan" class="flex flex-wrap items-end gap-3" :aria-busy="busy" @submit.prevent="startTrial">
        <p class="w-full text-xs text-muted-foreground">Una prueba por negocio, solo sin plan o con un plan de precio 0. Al terminar, decide la política de prueba.</p>
        <div class="space-y-2">
          <Label for="tenant-trial-plan">Empezar prueba con el plan</Label>
          <select id="tenant-trial-plan" v-model="trialPlanId" class="h-10 rounded-md border border-input bg-background px-3 text-sm" :disabled="busy">
            <option value="" disabled>Elige un plan</option>
            <option v-for="p in plans" :key="p.id" :value="p.id">{{ p.name }} (v{{ p.current.version }})</option>
          </select>
        </div>
        <div class="min-w-56 flex-1"><AuthField id="tenant-trial-reason" v-model="trialReason" label="Motivo de la prueba" maxlength="450" :disabled="busy" /></div>
        <Button type="submit" :disabled="busy">Empezar prueba</Button>
      </form>
      <AuthMessage v-if="trialAction.error.value" error>{{ trialAction.error.value }}</AuthMessage>
      <AuthMessage v-if="statusAction.error.value" error>{{ statusAction.error.value }}</AuthMessage>
      <AuthMessage v-if="props.canManage && plansFailed" error>No pudimos cargar los planes para cambiarlo. Recarga la página.</AuthMessage>
      <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
      <AuthMessage v-if="invalid" error>{{ invalid }}</AuthMessage>
    </template>
  </section>
</template>
