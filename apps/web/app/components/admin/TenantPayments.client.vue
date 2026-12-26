<script setup lang="ts">
import type { PaymentListView, PaymentView } from '@saas/shared'
import { formatMoney, parseMoney, PAYMENT_METHOD_LABELS, usePlatformAction } from '../../utils/platform'

// SA-18: what one business paid the platform, recorded by hand. Finanzas and superadmin (`canManage`) record and void;
// soporte gets the payments masked by the API, so there is nothing hidden here that the browser received.
const props = defineProps<{ tenantId: string; canManage: boolean }>()
const { $api } = useNuxtApp()
const { pending, error, run } = usePlatformAction('Este pago ya está registrado o ya fue anulado. Recarga la página para ver el estado actual.')
const list = ref<PaymentListView | null>(null)
const notice = ref('')
const invalid = ref('')
const voiding = ref('')
const voidReason = ref('')
// The staff member's own calendar date (en-CA writes it as YYYY-MM-DD).
const today = () => new Date().toLocaleDateString('en-CA')
const empty = () => ({ amount: '', currency: 'USD', method: 'transfer' as PaymentView['method'], paidOn: today(), reference: '', payerName: '', note: '' })
const form = reactive(empty())
// A calendar date, not an instant: read and shown in UTC so it never moves a day.
const day = new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium', timeZone: 'UTC' })

const reference = (p: PaymentView) => p.reference ?? (p.referenceLast4 ? `termina en ${p.referenceLast4}` : '')
const details = (p: PaymentView) => [PAYMENT_METHOD_LABELS[p.method], reference(p), p.payerName, p.note].filter(Boolean).join(' · ')

async function load() {
  const result = await $api(`/api/platform/tenants/${props.tenantId}/payments`)
  list.value = result
}

function clearMessages() {
  notice.value = ''
  invalid.value = ''
  error.value = ''
}

async function record() {
  clearMessages()
  const currency = form.currency.trim().toUpperCase()
  const amountCents = parseMoney(form.amount, currency)
  if (!(amountCents > 0) || !/^[A-Z]{3}$/.test(currency) || !form.paidOn) {
    invalid.value = 'Escribe un monto mayor a 0, la moneda y la fecha del pago.'
    return
  }
  if (form.method !== 'cash' && !form.reference.trim()) {
    invalid.value = 'Escribe la referencia del pago. Solo el efectivo puede ir sin ella.'
    return
  }
  await run(async () => {
    await $api(`/api/platform/tenants/${props.tenantId}/payments`, {
      method: 'POST',
      body: { amountCents, currency, method: form.method, paidOn: form.paidOn, reference: form.reference.trim() || null, payerName: form.payerName.trim() || null, note: form.note.trim() || null },
    })
    // Cleared before the reload: if that fails, sending the form again must not record the payment twice.
    Object.assign(form, empty())
    notice.value = 'Pago registrado.'
    await load()
  })
}

function startVoid(id: string) {
  clearMessages()
  voiding.value = id
  voidReason.value = ''
}

async function confirmVoid() {
  clearMessages()
  if (!voidReason.value.trim()) {
    invalid.value = 'Escribe el motivo de la anulación.'
    return
  }
  await run(async () => {
    await $api(`/api/platform/tenants/${props.tenantId}/payments/${voiding.value}/void`, { method: 'POST', body: { reason: voidReason.value.trim() } })
    voiding.value = ''
    notice.value = 'Pago anulado.'
    await load()
  })
}

onMounted(() => run(load))
</script>

<template>
  <div class="space-y-3">
    <h4 class="font-medium">Pagos de la suscripción</h4>
    <p v-if="!list && pending" role="status" class="text-sm text-muted-foreground">Cargando pagos…</p>
    <template v-if="list">
      <p v-if="list.visibility === 'masked'" class="text-xs text-muted-foreground">Tu rol no ve la referencia completa, quién pagó ni las notas.</p>
      <ul class="divide-y divide-border rounded-lg border border-border text-sm">
        <li v-for="p in list.items" :key="p.id" class="space-y-3 p-3" :data-payment="p.id">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p class="font-medium">
                <span :class="p.voided ? 'line-through' : ''">{{ formatMoney(p.amountCents, p.currency) }}</span> · {{ day.format(new Date(p.paidOn)) }}<template v-if="p.voided"> · Anulado</template>
              </p>
              <p class="break-words text-muted-foreground">{{ details(p) }}</p>
              <p class="text-xs text-muted-foreground">
                Registrado por {{ p.recordedBy }}<template v-if="p.voided">. Anulado por {{ p.voided.by }}<template v-if="p.voided.reason">: {{ p.voided.reason }}</template></template>
              </p>
            </div>
            <Button v-if="props.canManage && !p.voided && voiding !== p.id" size="sm" variant="outline" :disabled="pending" @click="startVoid(p.id)">Anular</Button>
          </div>
          <form v-if="voiding === p.id" class="flex flex-wrap items-end gap-3" @submit.prevent="confirmVoid">
            <div class="min-w-56 flex-1"><AuthField id="payment-void-reason" v-model="voidReason" label="Motivo de la anulación" hint="No se puede deshacer." maxlength="500" :disabled="pending" /></div>
            <Button type="submit" size="sm" variant="destructive" :disabled="pending">Anular pago</Button>
            <Button type="button" size="sm" variant="outline" :disabled="pending" @click="voiding = ''">Cancelar</Button>
          </form>
        </li>
        <li v-if="!list.items.length" class="p-3 text-muted-foreground">Sin pagos registrados.</li>
      </ul>
    </template>
    <form v-if="props.canManage && list" class="space-y-3" :aria-busy="pending" @submit.prevent="record">
      <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <AuthField id="payment-amount" v-model="form.amount" label="Monto" inputmode="decimal" :disabled="pending" />
        <AuthField id="payment-currency" v-model="form.currency" label="Moneda" maxlength="3" :disabled="pending" />
        <div class="space-y-2">
          <Label for="payment-method">Método</Label>
          <select id="payment-method" v-model="form.method" class="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" :disabled="pending">
            <option v-for="(label, method) in PAYMENT_METHOD_LABELS" :key="method" :value="method">{{ label }}</option>
          </select>
        </div>
        <AuthField id="payment-date" v-model="form.paidOn" label="Fecha del pago" type="date" min="2020-01-01" :max="today()" :disabled="pending" />
        <AuthField id="payment-reference" v-model="form.reference" label="Referencia" hint="Nunca el número de una tarjeta." maxlength="100" autocomplete="off" :disabled="pending" />
        <AuthField id="payment-payer" v-model="form.payerName" label="Quién pagó (opcional)" maxlength="200" autocomplete="off" :disabled="pending" />
        <div class="sm:col-span-2"><AuthField id="payment-note" v-model="form.note" label="Nota (opcional)" maxlength="500" autocomplete="off" :disabled="pending" /></div>
      </div>
      <Button type="submit" :disabled="pending">Registrar pago</Button>
    </form>
    <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <AuthMessage v-if="invalid" error>{{ invalid }}</AuthMessage>
  </div>
</template>
