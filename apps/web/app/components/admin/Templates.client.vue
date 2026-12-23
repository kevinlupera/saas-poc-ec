<script setup lang="ts">
import type { ModuleView, TemplateContentView, TemplateDetailView, TemplateView } from '@saas/shared'
import { LoaderCircle } from 'lucide-vue-next'
import { usePlatformAction } from '../../utils/platform'

// SA-13. Every staff member sees the vertical templates and their preview; only a superadmin (`canManage`) creates
// them or publishes a version. Businesses already created keep their version. The API enforces the same rules.
const props = defineProps<{ canManage: boolean }>()
const { $api } = useNuxtApp()
// The API names the field it refuses: shown as is, since the editor has many fields.
const { pending, error, run } = usePlatformAction('Ya existe una plantilla para ese tipo de negocio.', { showRefusal: true })
const templates = ref<TemplateView[]>([])
const modules = ref<ModuleView[]>([])
// The catalog failed to load: the editor says so, and still shows the template's own module keys.
const modulesFailed = ref(false)
const loaded = ref(false)
const notice = ref('')
const invalid = ref('')
// The template open below the list, with its versions.
const open = ref<TemplateDetailView | null>(null)
const editing = ref<'new' | 'open' | null>(null)
const date = new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium', timeStyle: 'short' })

async function load() {
  const list = await $api('/api/platform/templates')
  templates.value = list
  loaded.value = true
  try {
    const catalog = await $api('/api/platform/modules')
    modules.value = catalog
    modulesFailed.value = false
  } catch {
    modules.value = []
    modulesFailed.value = true
  }
}

async function show(id: string) {
  notice.value = ''
  editing.value = null
  await run(async () => {
    const detail = await $api(`/api/platform/templates/${id}`)
    open.value = detail
  })
}

async function save(body: { key: string; name: string; content: TemplateContentView }) {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  await run(async () => {
    let id: string
    if (editing.value === 'open' && open.value) {
      const baseVersionId = open.value.current.id
      const t = await $api(`/api/platform/templates/${open.value.id}`, { method: 'PUT', body: { name: body.name, content: body.content, baseVersionId } }).catch((cause: unknown) => {
        // Someone published since this version was opened: say so here, and keep the editor open with the change.
        if ((cause as { status?: number })?.status === 409) {
          invalid.value = 'Otra persona publicó una versión nueva mientras editabas. Copia tu cambio, recarga la plantilla y vuelve a aplicarlo.'
          return null
        }
        throw cause
      })
      if (!t) return
      notice.value = `Publicaste la versión ${t.current.version} de ${t.name}. Los negocios ya creados mantienen la suya.`
      id = t.id
    } else {
      const t = await $api('/api/platform/templates', { method: 'POST', body })
      notice.value = `Creaste la plantilla ${t.name}.`
      id = t.id
    }
    editing.value = null
    // Still pending while it reloads, so no other template opens in between. A failed reload is not a failed save.
    try {
      await load()
      const detail = await $api(`/api/platform/templates/${id}`)
      open.value = detail
    } catch {
      // Closed rather than left on the version before the save: editing that copy would undo the change.
      open.value = null
      invalid.value = 'El cambio se guardó, pero no pudimos recargar las plantillas. Recarga la página para verlas al día.'
    }
  })
}

onMounted(() => run(load))
</script>

<template>
  <div class="space-y-6">
    <!-- One editor at a time: opening another template or a new one would drop what was typed. -->
    <div v-if="props.canManage && editing !== 'new'"><Button :disabled="pending || editing !== null" @click="editing = 'new'">Nueva plantilla</Button></div>
    <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <AuthMessage v-if="invalid" error>{{ invalid }}</AuthMessage>
    <AdminTemplateEditor v-if="editing === 'new'" :modules="modules" :modules-failed="modulesFailed" :pending="pending" @submit="save" @cancel="editing = null" />
    <div v-if="pending && !loaded" role="status" class="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle class="h-4 w-4 animate-spin" aria-hidden="true" /> Cargando plantillas…
    </div>
    <ul v-else class="divide-y divide-border rounded-lg border border-border">
      <li v-for="t in templates" :key="t.id" class="flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <p class="font-medium">{{ t.name }} <span class="text-sm font-normal text-muted-foreground">{{ t.key }} · versión {{ t.current.version }}</span></p>
          <p class="text-sm text-muted-foreground">
            {{ t.businesses.current }} {{ t.businesses.current === 1 ? 'negocio' : 'negocios' }} en esta versión<template v-if="t.businesses.outdated">, {{ t.businesses.outdated }} en versiones anteriores</template>
          </p>
        </div>
        <Button variant="outline" size="sm" :disabled="pending || editing !== null" :aria-label="`Ver plantilla ${t.name}`" @click="show(t.id)">Ver</Button>
      </li>
      <li v-if="loaded && !templates.length" class="p-4 text-sm text-muted-foreground">Aún no hay plantillas.</li>
    </ul>

    <section v-if="open" :aria-label="open.name" class="space-y-4">
      <header class="flex flex-wrap items-baseline justify-between gap-2">
        <h3 class="text-lg font-semibold">{{ open.name }} <span class="text-sm font-normal text-muted-foreground">versión {{ open.current.version }}</span></h3>
        <Button v-if="props.canManage && editing !== 'open'" variant="outline" size="sm" :disabled="pending || editing !== null" @click="editing = 'open'">Editar (nueva versión)</Button>
      </header>
      <AdminTemplateEditor v-if="editing === 'open'" :key="open.current.id" :template="open" :modules="modules" :modules-failed="modulesFailed" :pending="pending" @submit="save" @cancel="editing = null" />
      <AdminBookingPreview v-else class="max-w-md" :content="open.current.content" :business-name="open.name" />
      <div class="space-y-1">
        <h4 class="font-medium">Versiones</h4>
        <ul class="text-sm">
          <li v-for="v in open.versions" :key="v.id">Versión {{ v.version }}: {{ date.format(new Date(v.createdAt)) }}, {{ v.actor }}</li>
        </ul>
      </div>
    </section>
  </div>
</template>
