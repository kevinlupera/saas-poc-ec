<script setup lang="ts">
import type { PlanView, TrialPolicyView } from '@saas/shared'
import { usePlatformAction } from '../../utils/platform'

// SA-08: how long a trial lasts and what happens when it ends. Every staff member sees it; a superadmin (`canManage`)
// changes it. The free plan must cost 0: only those plans are offered, and the API checks it again.
const props = defineProps<{ canManage: boolean; plans: PlanView[] }>()
const { $api } = useNuxtApp()
const { pending, error, run } = usePlatformAction('Ese plan ya no cuesta 0. Elige otro plan o crea uno gratis.')
const policy = ref<TrialPolicyView | null>(null)
const editing = ref(false)
const days = ref('')
const onExpiry = ref<'free' | 'block'>('free')
const freePlanId = ref('')
const notice = ref('')
const invalid = ref('')
const freePlans = computed(() => props.plans.filter((p) => p.current.priceCents === 0))
const dateTime = new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium', timeStyle: 'short' })

async function load() {
  const stored = await $api('/api/platform/trial-policy')
  policy.value = stored
}

function edit() {
  if (!policy.value) return
  days.value = String(policy.value.days)
  onExpiry.value = policy.value.onExpiry
  freePlanId.value = policy.value.freePlanId ?? ''
  notice.value = ''
  invalid.value = ''
  editing.value = true
}

async function save() {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  const n = Number(days.value)
  if (!Number.isInteger(n) || n < 1 || n > 90) {
    invalid.value = 'La prueba dura de 1 a 90 días.'
    return
  }
  if (onExpiry.value === 'free' && !freePlanId.value) {
    invalid.value = 'Elige el plan gratis al que pasan los negocios.'
    return
  }
  await run(async () => {
    const stored = await $api('/api/platform/trial-policy', {
      method: 'PUT',
      body: { days: n, onExpiry: onExpiry.value, freePlanId: onExpiry.value === 'free' ? freePlanId.value : null },
    })
    policy.value = stored
    editing.value = false
    notice.value = 'Política de prueba guardada. Las pruebas en curso conservan su fecha de fin.'
  })
}

onMounted(() => run(load))
</script>

<template>
  <section class="space-y-3 rounded-lg border border-border p-4" aria-labelledby="trial-policy-title">
    <h3 id="trial-policy-title" class="text-lg font-semibold">Prueba gratis</h3>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <template v-if="policy && !editing">
      <p class="text-sm">
        Cada prueba dura {{ policy.days }} {{ policy.days === 1 ? 'día' : 'días' }}. Al terminar sin un plan pagado, el negocio
        <template v-if="policy.onExpiry === 'free'">vuelve al plan gratis que tenía antes o pasa al plan {{ policy.freePlanName ?? 'gratis' }}.</template>
        <template v-else>queda en solo lectura hasta que el equipo decida.</template>
        El dueño recibe un aviso 7, 3 y 1 día antes.
      </p>
      <AuthMessage v-if="policy.onExpiry === 'free' && !policy.freePlanIsFree" error>
        El plan {{ policy.freePlanName ?? 'gratis' }} ya no cuesta 0: mientras siga así, las pruebas que terminen quedan en solo lectura.
      </AuthMessage>
      <p class="text-xs text-muted-foreground">Último cambio: {{ dateTime.format(new Date(policy.updatedAt)) }} ({{ policy.updatedBy }})</p>
      <Button v-if="props.canManage" variant="outline" size="sm" :disabled="pending" @click="edit">Cambiar política</Button>
    </template>
    <form v-if="editing" class="flex flex-wrap items-end gap-3" :aria-busy="pending" @submit.prevent="save">
      <div class="w-32"><AuthField id="trial-days" v-model="days" label="Días de prueba" type="number" min="1" max="90" :disabled="pending" /></div>
      <div class="space-y-2">
        <Label for="trial-expiry">Al terminar</Label>
        <select id="trial-expiry" v-model="onExpiry" class="h-10 rounded-md border border-input bg-background px-3 text-sm" :disabled="pending">
          <option value="free">Pasa al plan gratis</option>
          <option value="block">Queda en solo lectura</option>
        </select>
      </div>
      <div v-if="onExpiry === 'free'" class="space-y-2">
        <Label for="trial-free-plan">Plan gratis</Label>
        <select id="trial-free-plan" v-model="freePlanId" class="h-10 rounded-md border border-input bg-background px-3 text-sm" :disabled="pending">
          <option value="" disabled>Elige un plan de precio 0</option>
          <option v-for="p in freePlans" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
      </div>
      <Button type="submit" :disabled="pending">Guardar</Button>
      <Button type="button" variant="outline" :disabled="pending" @click="editing = false">Cancelar</Button>
    </form>
    <p v-if="editing && onExpiry === 'free' && !freePlans.length" class="text-sm text-muted-foreground">No hay planes de precio 0. Crea uno abajo o elige solo lectura.</p>
    <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
    <AuthMessage v-if="invalid" error>{{ invalid }}</AuthMessage>
  </section>
</template>
