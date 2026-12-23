<script setup lang="ts">
import type { PlanTermsInput, PlanView } from '@saas/shared'
import { LoaderCircle } from 'lucide-vue-next'
import { formatMoney, limitText, usePlatformAction } from '../../utils/platform'

// SA-07. Every staff member sees the plans; only a superadmin (`canManage`) creates them or publishes versions.
// The API enforces the same rule: hiding the buttons is only for clarity.
const props = defineProps<{ canManage: boolean }>()
const { $api } = useNuxtApp()
const { pending, error, run } = usePlatformAction('Ya existe un plan con ese código.')
// Mistakes caught before any request, shown as errors (alert), apart from success notices.
const invalid = ref('')
const plans = ref<PlanView[]>([])
const loaded = ref(false)
const editing = ref<string | 'new' | null>(null)
const migrating = ref<string | null>(null)
const reason = ref('')
// One reason field at a time: opening or closing a plan's migration form starts it empty.
watch(migrating, () => {
  reason.value = ''
})
const notice = ref('')

// The module catalog's keys, so the plan form names unknown ones (SA-14). Best effort: the API checks them anyway.
const moduleKeys = ref<string[] | undefined>()

async function load() {
  const list = await $api('/api/platform/plans')
  plans.value = list
  loaded.value = true
  try {
    const modules = await $api('/api/platform/modules')
    moduleKeys.value = modules.map((m) => m.key)
  } catch {
    moduleKeys.value = undefined
  }
}

// The change and the reload are separate: a failed reload after a successful change must not read as a failed change.
async function reload() {
  try {
    await load()
  } catch {
    invalid.value = 'El cambio se guardó, pero no pudimos recargar la lista. Recarga la página para verla al día.'
  }
}

async function save(planId: string | undefined, body: { code: string; name: string; terms: PlanTermsInput }) {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  let done = false
  await run(async () => {
    if (planId) {
      const plan = await $api(`/api/platform/plans/${planId}`, { method: 'PUT', body: { name: body.name, terms: body.terms } })
      notice.value = `Publicaste la versión ${plan.current.version} de ${plan.name}.`
    } else {
      const plan = await $api('/api/platform/plans', { method: 'POST', body })
      notice.value = `Creaste el plan ${plan.name}.`
    }
    editing.value = null
    done = true
  })
  if (done) await reload()
}

async function migrate(plan: PlanView) {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  if (!reason.value.trim()) {
    invalid.value = 'Escribe el motivo de la migración.'
    return
  }
  let done = false
  await run(async () => {
    // The server names the version it moved them to: another superadmin may have published a newer one meanwhile.
    const { migrated, version } = await $api(`/api/platform/plans/${plan.id}/migrations`, { method: 'POST', body: { reason: reason.value.trim() } })
    notice.value = `Migraste ${migrated} ${migrated === 1 ? 'negocio' : 'negocios'} a la versión ${version} de ${plan.name}.`
    migrating.value = null
    reason.value = ''
    done = true
  })
  if (done) await reload()
}

onMounted(() => run(load))
</script>

<template>
  <div class="space-y-6">
    <AdminTrialPolicy v-if="loaded" :can-manage="props.canManage" :plans="plans" />
    <div v-if="props.canManage && editing !== 'new'"><Button :disabled="pending" @click="editing = 'new'">Nuevo plan</Button></div>
    <AdminPlanForm v-if="editing === 'new'" :module-keys="moduleKeys" :pending="pending" @submit="save(undefined, $event)" @cancel="editing = null" />
    <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <AuthMessage v-if="invalid" error>{{ invalid }}</AuthMessage>
    <div v-if="pending && !loaded" role="status" class="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle class="h-4 w-4 animate-spin" aria-hidden="true" /> Cargando planes…
    </div>
    <p v-else-if="loaded && !plans.length" class="text-sm text-muted-foreground">Aún no hay planes.</p>
    <article v-for="plan in plans" :key="plan.id" class="space-y-3 rounded-lg border border-border p-4">
      <header class="flex flex-wrap items-baseline justify-between gap-2">
        <h3 class="text-lg font-semibold">{{ plan.name }} <span class="text-sm font-normal text-muted-foreground">{{ plan.code }} · versión {{ plan.current.version }}</span></h3>
        <p class="font-medium">{{ formatMoney(plan.current.priceCents, plan.current.currency) }} al mes</p>
      </header>
      <dl class="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        <dt class="text-muted-foreground">Profesionales</dt><dd>{{ limitText(plan.current.maxProfessionals) }}</dd>
        <dt class="text-muted-foreground">Sedes</dt><dd>{{ limitText(plan.current.maxLocations) }}</dd>
        <dt class="text-muted-foreground">Reservas al mes</dt><dd>{{ limitText(plan.current.maxBookingsPerMonth) }}</dd>
        <dt class="text-muted-foreground">WhatsApp / SMS</dt><dd>{{ plan.current.whatsappCredits }} / {{ plan.current.smsCredits }}</dd>
        <dt class="text-muted-foreground">Módulos</dt><dd class="col-span-3">{{ plan.current.modules.join(', ') || 'Ninguno' }}</dd>
        <dt class="text-muted-foreground">Negocios</dt>
        <dd class="col-span-3">{{ plan.subscribers.current }} en esta versión<template v-if="plan.subscribers.outdated">, {{ plan.subscribers.outdated }} en versiones anteriores</template></dd>
      </dl>
      <div v-if="props.canManage" class="flex flex-wrap gap-2">
        <Button v-if="editing !== plan.id" variant="outline" size="sm" :disabled="pending" @click="editing = plan.id">Editar (nueva versión)</Button>
        <Button v-if="plan.subscribers.outdated && migrating !== plan.id" variant="outline" size="sm" :disabled="pending" @click="migrating = plan.id">
          Migrar a la versión {{ plan.current.version }}
        </Button>
      </div>
      <AdminPlanForm v-if="editing === plan.id" :plan="plan" :module-keys="moduleKeys" :pending="pending" @submit="save(plan.id, $event)" @cancel="editing = null" />
      <form v-if="migrating === plan.id" class="flex flex-wrap items-end gap-3" @submit.prevent="migrate(plan)">
        <div class="min-w-56 flex-1"><AuthField :id="`migrate-${plan.id}`" v-model="reason" label="Motivo de la migración" :disabled="pending" /></div>
        <Button type="submit" :disabled="pending">Migrar {{ plan.subscribers.outdated }} {{ plan.subscribers.outdated === 1 ? 'negocio' : 'negocios' }}</Button>
        <Button type="button" variant="outline" :disabled="pending" @click="migrating = null">Cancelar</Button>
      </form>
    </article>
  </div>
</template>
