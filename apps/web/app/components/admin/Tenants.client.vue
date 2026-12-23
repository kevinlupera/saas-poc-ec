<script setup lang="ts">
import type { PlanView, TenantPageView, TenantStatusView } from '@saas/shared'
import { LoaderCircle } from 'lucide-vue-next'
import { TENANT_STATUS_LABELS, usePlatformAction } from '../../utils/platform'

// SA-01: every staff member lists tenants. Filters combine; the search covers name, slug and owner email.
// SA-02: a tenant's name opens its detail; a superadmin (`canManage`) can change its plan there.
// SA-05: a superadmin also creates a business here; the new business's detail opens once it exists.
const props = defineProps<{ canManage: boolean; canManagePayments: boolean }>()
const selected = ref<string | null>(null)
const creating = ref(false)
const createdNotice = ref('')
// The creation's note reports a failure when the owner's email did not surely go.
const createdNoticeIsError = ref(false)

async function created(tenantId: string, notice: string, emailFailed: boolean) {
  creating.value = false
  createdNotice.value = notice
  createdNoticeIsError.value = emailFailed
  selected.value = tenantId
  // The list behind the detail shows the new business too.
  await run(() => load(applied.value, 1))
}

// Back from the detail: focus returns to the tenant that was opened, or to the search field when a refresh after a
// change dropped it from the filtered list.
async function close() {
  const id = selected.value
  selected.value = null
  await nextTick()
  const row = document.querySelector<HTMLButtonElement>(`[data-tenant-id="${CSS.escape(id ?? '')}"]`)
  ;(row ?? document.getElementById('tenants-query'))?.focus()
}
const { $api } = useNuxtApp()
const { pending, error, run } = usePlatformAction()
const page = ref<TenantPageView | null>(null)
const plans = ref<PlanView[]>([])
const filters = reactive({ status: '' as '' | TenantStatusView, plan: '', vertical: '', query: '' })
const current = ref(1)
// The filters of the page on screen: paging keeps them, even if the form was changed without searching again.
const applied = ref<Record<string, string>>({})
const pages = computed(() => (page.value ? Math.max(1, Math.ceil(page.value.total / page.value.pageSize)) : 1))
const dateFormat = new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium' })

const fetchPage = (chosen: Record<string, string>, to: number) => $api('/api/platform/tenants', { query: { ...chosen, page: String(to) } })

async function load(chosen: Record<string, string>, to: number) {
  const first = await fetchPage(chosen, to)
  // The total shrank under us (a tenant left): show the new last page instead of an empty one past the end.
  const last = Math.max(1, Math.ceil(first.total / first.pageSize))
  if (!first.items.length && to > last) to = last
  const result = to === first.page ? first : await fetchPage(chosen, to)
  page.value = result
  applied.value = chosen
  current.value = to
}

// Only filled filters go to the API: an empty one would read as a filter for empty text.
const filled = () => Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '')) as Record<string, string>
const search = () => run(() => load(filled(), 1))
const goTo = (to: number) => run(() => load(applied.value, to))

function clear() {
  Object.assign(filters, { status: '', plan: '', vertical: '', query: '' })
  return search()
}

onMounted(() =>
  run(async () => {
    // The plan filter lists every plan; the tenant list does not depend on it loading.
    const list = await $api('/api/platform/plans').catch(() => [])
    plans.value = list
    await load({}, 1)
  }),
)
</script>

<template>
  <AdminTenantDetail
    v-if="selected"
    :tenant-id="selected"
    :can-manage="props.canManage"
    :can-manage-payments="props.canManagePayments"
    @close="createdNotice = ''; close()"
    @changed="goTo(current)"
    @invited="createdNotice = ''"
  />
  <AuthMessage v-if="selected && createdNotice" :error="createdNoticeIsError">{{ createdNotice }}</AuthMessage>
  <div v-show="!selected" class="space-y-6">
    <div v-if="props.canManage && !creating"><Button :disabled="pending" @click="creating = true; createdNotice = ''">Nuevo negocio</Button></div>
    <AdminNewBusiness v-if="creating" :plans="plans" @created="created" @cancel="creating = false" />
    <form class="flex flex-wrap items-end gap-3" :aria-busy="pending" @submit.prevent="search()">
      <div class="min-w-56 flex-1"><AuthField id="tenants-query" v-model="filters.query" label="Buscar por nombre, slug o email del dueño" maxlength="100" :disabled="pending" /></div>
      <div class="space-y-2">
        <Label for="tenants-status">Estado</Label>
        <select id="tenants-status" v-model="filters.status" class="h-10 rounded-md border border-input bg-background px-3 text-sm" :disabled="pending">
          <option value="">Todos</option>
          <option v-for="(label, status) in TENANT_STATUS_LABELS" :key="status" :value="status">{{ label }}</option>
        </select>
      </div>
      <div class="space-y-2">
        <Label for="tenants-plan">Plan</Label>
        <select id="tenants-plan" v-model="filters.plan" class="h-10 rounded-md border border-input bg-background px-3 text-sm" :disabled="pending">
          <option value="">Todos</option>
          <option value="none">Sin plan</option>
          <option v-for="p in plans" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
      </div>
      <div class="space-y-2">
        <Label for="tenants-vertical">Tipo de negocio</Label>
        <select id="tenants-vertical" v-model="filters.vertical" class="h-10 rounded-md border border-input bg-background px-3 text-sm" :disabled="pending">
          <option value="">Todos</option>
          <option v-for="v in page?.verticals ?? []" :key="v" :value="v">{{ v }}</option>
        </select>
      </div>
      <Button type="submit" :disabled="pending">Buscar</Button>
      <Button type="button" variant="outline" :disabled="pending" @click="clear">Limpiar</Button>
    </form>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <div v-if="pending && !page" role="status" class="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle class="h-4 w-4 animate-spin" aria-hidden="true" /> Cargando negocios…
    </div>
    <template v-if="page">
      <p class="text-sm text-muted-foreground" aria-live="polite">{{ page.total }} {{ page.total === 1 ? 'negocio' : 'negocios' }}</p>
      <div class="overflow-x-auto">
        <table class="w-full text-left text-sm">
          <caption class="sr-only">Negocios de la plataforma</caption>
          <thead class="border-b border-border text-muted-foreground">
            <tr><th class="py-2">Negocio</th><th>Estado</th><th>Plan</th><th>Tipo</th><th>Alta</th><th>Dueño</th></tr>
          </thead>
          <tbody>
            <tr v-for="t in page.items" :key="t.id" class="border-b border-border align-top">
              <td class="py-2">
                <button type="button" class="text-left font-medium text-primary hover:underline" :data-tenant-id="t.id" :aria-label="`Ver detalle de ${t.name}`" @click="selected = t.id">{{ t.name }}</button>
                <div class="text-muted-foreground">{{ t.slug }}</div>
              </td>
              <td>{{ TENANT_STATUS_LABELS[t.status] }}</td>
              <td>
                <template v-if="t.plan">{{ t.plan.name }} v{{ t.plan.version }}<div v-if="t.plan.outdated" class="text-xs text-muted-foreground">Versión anterior</div></template>
                <span v-else class="text-muted-foreground">Sin plan</span>
              </td>
              <td>{{ t.vertical ?? '—' }}</td>
              <td>{{ dateFormat.format(new Date(t.createdAt)) }}</td>
              <td class="break-all">{{ t.ownerEmail ?? '—' }}</td>
            </tr>
            <tr v-if="!page.items.length"><td colspan="6" class="py-4 text-muted-foreground">Ningún negocio coincide con la búsqueda.</td></tr>
          </tbody>
        </table>
      </div>
      <nav v-if="pages > 1" class="flex items-center gap-3" aria-label="Páginas">
        <Button variant="outline" size="sm" :disabled="pending || current <= 1" @click="goTo(current - 1)">Anterior</Button>
        <span class="text-sm">Página {{ current }} de {{ pages }}</span>
        <Button variant="outline" size="sm" :disabled="pending || current >= pages" @click="goTo(current + 1)">Siguiente</Button>
      </nav>
    </template>
  </div>
</template>
