<script setup lang="ts">
import type { ModuleStageView, ModuleView } from '@saas/shared'
import { LoaderCircle } from 'lucide-vue-next'
import { MODULE_STAGE_LABELS, usePlatformAction } from '../../utils/platform'

// SA-14. Every staff member sees the module catalog; only a superadmin (`canManage`) adds modules or moves them
// between general, beta and disabled. The API enforces the same rule.
const props = defineProps<{ canManage: boolean }>()
const { $api } = useNuxtApp()
const { pending, error, run } = usePlatformAction('Ya existe un módulo con esa clave.')
const modules = ref<ModuleView[]>([])
const loaded = ref(false)
const notice = ref('')
const invalid = ref('')
const stages = Object.keys(MODULE_STAGE_LABELS) as ModuleStageView[]
// The open form: a new module, or the module being edited (by key; any key is valid, so "new" is its own flag).
const editing = ref<{ mode: 'new' } | { mode: 'edit'; key: string } | null>(null)
const editingKey = computed(() => (editing.value?.mode === 'edit' ? editing.value.key : null))
const form = reactive({ key: '', name: '', description: '', stage: 'beta' as ModuleStageView })

watch(editing, (value) => {
  const current = value?.mode === 'edit' ? modules.value.find((m) => m.key === value.key) : undefined
  Object.assign(form, current ? { ...current } : { key: '', name: '', description: '', stage: 'beta' })
})

async function load() {
  const list = await $api('/api/platform/modules')
  modules.value = list
  loaded.value = true
}

async function save() {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  if (editing.value?.mode === 'new' && !/^[a-z0-9][a-z0-9-]{1,39}$/.test(form.key)) {
    invalid.value = 'La clave lleva de 2 a 40 letras minúsculas, números o guiones, sin espacios.'
    return
  }
  if (!form.name.trim()) {
    invalid.value = 'Escribe el nombre del módulo.'
    return
  }
  const fields = { name: form.name.trim(), description: form.description.trim(), stage: form.stage }
  // A change sends only what this form changed, so it never undoes someone else's change (a module disabled meanwhile).
  const before = editingKey.value ? modules.value.find((m) => m.key === editingKey.value) : undefined
  const body = before ? Object.fromEntries(Object.entries(fields).filter(([k, v]) => before[k as keyof typeof fields] !== v)) : fields
  if (before && Object.keys(body).length === 0) {
    editing.value = null
    return
  }
  let done = false
  await run(async () => {
    if (editing.value?.mode === 'new') {
      const created = await $api('/api/platform/modules', { method: 'POST', body: { key: form.key, ...body } })
      notice.value = `Agregaste el módulo ${created.name}.`
    } else {
      const updated = await $api(`/api/platform/modules/${editingKey.value}`, { method: 'PUT', body })
      notice.value = `Guardaste el módulo ${updated.name}: ${MODULE_STAGE_LABELS[updated.stage].toLowerCase()}.`
    }
    editing.value = null
    done = true
  })
  if (!done) return
  try {
    await load()
  } catch {
    invalid.value = 'El cambio se guardó, pero no pudimos recargar la lista. Recarga la página para verla al día.'
  }
}

onMounted(() => run(load))
</script>

<template>
  <div class="space-y-6">
    <p class="text-sm text-muted-foreground">
      Un módulo general está activo en los negocios cuyo plan lo incluye. Uno en beta solo en los negocios a los que des acceso desde su detalle. Uno desactivado se apaga para todos al instante.
    </p>
    <div v-if="props.canManage && editing?.mode !== 'new'"><Button :disabled="pending" @click="editing = { mode: 'new' }">Nuevo módulo</Button></div>
    <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <AuthMessage v-if="invalid" error>{{ invalid }}</AuthMessage>
    <form v-if="editing" class="space-y-3 rounded-lg border border-border p-4" :aria-busy="pending" @submit.prevent="save">
      <AuthField v-if="editing.mode === 'new'" id="module-key" v-model="form.key" label="Clave (la que usan los planes)" maxlength="40" :disabled="pending" />
      <AuthField id="module-name" v-model="form.name" label="Nombre" maxlength="100" :disabled="pending" />
      <AuthField id="module-description" v-model="form.description" label="Descripción (opcional)" maxlength="500" :disabled="pending" />
      <div class="space-y-2">
        <Label for="module-stage">Estado</Label>
        <select id="module-stage" v-model="form.stage" class="h-10 rounded-md border border-input bg-background px-3 text-sm" :disabled="pending">
          <option v-for="s in stages" :key="s" :value="s">{{ MODULE_STAGE_LABELS[s] }}</option>
        </select>
      </div>
      <div class="flex gap-2">
        <Button type="submit" :disabled="pending">{{ editing.mode === 'new' ? 'Agregar módulo' : 'Guardar' }}</Button>
        <Button type="button" variant="outline" :disabled="pending" @click="editing = null">Cancelar</Button>
      </div>
    </form>
    <div v-if="pending && !loaded" role="status" class="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle class="h-4 w-4 animate-spin" aria-hidden="true" /> Cargando módulos…
    </div>
    <ul v-else class="divide-y divide-border rounded-lg border border-border">
      <li v-for="m in modules" :key="m.key" class="flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <p class="font-medium">{{ m.name }} <span class="text-sm font-normal text-muted-foreground">{{ m.key }}</span></p>
          <p v-if="m.description" class="text-sm text-muted-foreground">{{ m.description }}</p>
          <p class="text-sm">{{ MODULE_STAGE_LABELS[m.stage] }}</p>
        </div>
        <Button v-if="props.canManage && editingKey !== m.key" variant="outline" size="sm" :disabled="pending" @click="editing = { mode: 'edit', key: m.key }">Editar</Button>
      </li>
      <li v-if="loaded && !modules.length" class="p-4 text-sm text-muted-foreground">Aún no hay módulos.</li>
    </ul>
  </div>
</template>
