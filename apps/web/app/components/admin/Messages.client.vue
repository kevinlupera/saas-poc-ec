<script setup lang="ts">
import type { DefaultMessageChangeView, DefaultMessageView } from '@saas/shared'
import { LoaderCircle } from 'lucide-vue-next'
import { usePlatformAction } from '../../utils/platform'
import { MESSAGE_KIND_LABELS, MESSAGE_SAMPLE, renderSample } from '../../utils/templates'

// SA-15. Every staff member sees the default messages in Spanish and English; only a superadmin (`canManage`) changes
// them. A change reaches every business that has not worded that message itself or through its template.
const props = defineProps<{ canManage: boolean }>()
const { $api } = useNuxtApp()
// The API names the field it refuses (for example an unknown variable).
const { pending, error, run } = usePlatformAction(undefined, { showRefusal: true })
const messages = ref<DefaultMessageView[]>([])
const loaded = ref(false)
const notice = ref('')
const invalid = ref('')
const editing = ref<string | null>(null)
const form = reactive({ subject: '', body: '' })
const history = ref<{ id: string; changes: DefaultMessageChangeView[] } | null>(null)
const kinds = Object.keys(MESSAGE_KIND_LABELS) as (keyof typeof MESSAGE_KIND_LABELS)[]
const LOCALE_LABELS = { es: 'Español', en: 'Inglés' } as const
const date = new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium', timeStyle: 'short' })
const idOf = (m: Pick<DefaultMessageView, 'kind' | 'locale'>) => `${m.kind}-${m.locale}`
const variables = Object.keys(MESSAGE_SAMPLE).map((v) => `{${v}}`).join(', ')

async function load() {
  const list = await $api('/api/platform/messages')
  messages.value = list
  loaded.value = true
}

function edit(m: DefaultMessageView) {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  Object.assign(form, { subject: m.subject, body: m.body })
  editing.value = idOf(m)
}

async function save(m: DefaultMessageView) {
  notice.value = ''
  invalid.value = ''
  error.value = ''
  if (!form.subject.trim() || !form.body.trim()) {
    invalid.value = 'Escribe el asunto y el texto del mensaje.'
    return
  }
  await run(async () => {
    const saved = await $api(`/api/platform/messages/${m.kind}/${m.locale}`, { method: 'PUT', body: { subject: form.subject.trim(), body: form.body.trim() } })
    messages.value = messages.value.map((x) => (idOf(x) === idOf(saved) ? saved : x))
    editing.value = null
    if (history.value?.id === idOf(saved)) history.value = null
    notice.value = `Guardaste el mensaje de ${MESSAGE_KIND_LABELS[saved.kind].toLowerCase()} en ${LOCALE_LABELS[saved.locale].toLowerCase()}. Lo reciben los negocios que no lo cambiaron.`
  })
}

async function showHistory(m: DefaultMessageView) {
  await run(async () => {
    const changes = await $api(`/api/platform/messages/${m.kind}/${m.locale}/history`)
    history.value = { id: idOf(m), changes }
  })
}

onMounted(() => run(load))
</script>

<template>
  <div class="space-y-6">
    <p class="text-sm text-muted-foreground">
      Son los textos con los que arranca cada negocio. Un negocio usa primero los suyos, luego los de su plantilla (en español) y, si no tiene, estos. Variables: {{ variables }}.
    </p>
    <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <AuthMessage v-if="invalid" error>{{ invalid }}</AuthMessage>
    <div v-if="pending && !loaded" role="status" class="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle class="h-4 w-4 animate-spin" aria-hidden="true" /> Cargando mensajes…
    </div>
    <section v-for="kind in kinds" :key="kind" class="space-y-3">
      <h3 class="text-lg font-semibold">{{ MESSAGE_KIND_LABELS[kind] }}</h3>
      <div class="grid gap-4 md:grid-cols-2">
        <article v-for="m in messages.filter((x) => x.kind === kind)" :key="idOf(m)" :aria-label="`${MESSAGE_KIND_LABELS[kind]} en ${LOCALE_LABELS[m.locale].toLowerCase()}`" class="space-y-2 rounded-lg border border-border p-4 text-sm">
          <p class="text-xs uppercase tracking-wide text-muted-foreground">{{ LOCALE_LABELS[m.locale] }}</p>
          <form v-if="editing === idOf(m)" class="space-y-2" :aria-busy="pending" @submit.prevent="save(m)">
            <AuthField :id="`message-${idOf(m)}-subject`" v-model="form.subject" label="Asunto (email)" maxlength="150" :disabled="pending" />
            <div class="space-y-1">
              <Label :for="`message-${idOf(m)}-body`">Texto</Label>
              <textarea :id="`message-${idOf(m)}-body`" v-model="form.body" rows="4" maxlength="1000" class="w-full rounded-md border border-input bg-background p-2 text-sm" :disabled="pending" />
            </div>
            <p class="text-muted-foreground">Así se lee: {{ renderSample(form.body) }}</p>
            <div class="flex gap-2">
              <Button type="submit" size="sm" :disabled="pending">Guardar</Button>
              <Button type="button" size="sm" variant="outline" :disabled="pending" @click="editing = null">Cancelar</Button>
            </div>
          </form>
          <template v-else>
            <p class="font-medium">{{ m.subject }}</p>
            <p>{{ m.body }}</p>
            <p class="text-muted-foreground">Así se lee: {{ renderSample(m.body) }}</p>
            <p class="text-xs text-muted-foreground">Último cambio: {{ date.format(new Date(m.updatedAt)) }}, {{ m.updatedBy }}</p>
            <div class="flex gap-2">
              <Button v-if="props.canManage" size="sm" variant="outline" :disabled="pending || editing !== null" @click="edit(m)">Editar</Button>
              <Button size="sm" variant="outline" :disabled="pending" @click="showHistory(m)">Ver historial</Button>
            </div>
            <ul v-if="history?.id === idOf(m)" class="space-y-1 border-t border-border pt-2 text-xs">
              <li v-for="(h, i) in history.changes" :key="i">{{ date.format(new Date(h.at)) }}, {{ h.actor }}: {{ h.subject }}. {{ h.body }}</li>
            </ul>
          </template>
        </article>
      </div>
    </section>
  </div>
</template>
