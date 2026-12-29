<script setup lang="ts">
import type { ReceivedInvitationsView } from '@saas/shared'
import { dateText, ROLE_LABELS } from '../../utils/team'

// NA-13: invitations to the signed-in person's email. The list never carries what accepting takes: the id comes only in
// the link of the invitation email (`/negocio#invitacion=<id>`), which proves they read that mailbox.
const emit = defineEmits<{ joined: [businessName?: string] }>()
const { $api } = useNuxtApp()
const route = useRoute()
const invitations = ref<ReceivedInvitationsView['invitations']>([])
const loaded = ref(false)
const pending = ref(false)
const error = ref('')
const id = computed(() => (route.hash.startsWith('#invitacion=') ? route.hash.slice('#invitacion='.length) : ''))
const MESSAGES: Record<number, string> = {
  402: 'El plan de ese negocio no tiene lugar para otro profesional. Pídele a quien te invitó que libere uno y vuelve a intentarlo.',
  404: 'Este enlace ya no sirve para tu cuenta: la invitación venció, se canceló, ya se usó o es para otro email.',
  423: 'Ese negocio está suspendido y no puede sumar personas por ahora.',
}

onMounted(async () => {
  // Never in the way of the page: without an answer nothing is shown, and the link still works.
  invitations.value = await $api<ReceivedInvitationsView>('/api/invitations').then((r) => r.invitations, () => [])
  loaded.value = true
})

async function accept() {
  if (pending.value) return
  pending.value = true
  error.value = ''
  try {
    await $api('/api/invitations/acceptance', { method: 'POST', body: { invitationId: id.value } })
    // With several waiting, which one the link was for is not known here.
    const name = invitations.value.length === 1 ? invitations.value[0]!.businessName : undefined
    await navigateTo({ path: route.path, hash: '' }, { replace: true })
    invitations.value = await $api<ReceivedInvitationsView>('/api/invitations').then((r) => r.invitations, () => [])
    emit('joined', name)
  } catch (cause) {
    error.value = MESSAGES[(cause as { status?: number })?.status ?? 0] ?? 'No pudimos aceptar la invitación. Comprueba tu conexión e inténtalo de nuevo.'
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <section v-if="loaded && (invitations.length || id)" class="space-y-3 rounded-lg border border-border p-4 text-sm" aria-label="Invitaciones">
    <h2 class="font-semibold">Te invitaron a un equipo</h2>
    <p v-for="(i, n) in invitations" :key="n" class="break-words"><strong>{{ i.businessName }}</strong>, con el rol de {{ ROLE_LABELS[i.role] }}. Vence el {{ dateText(i.expiresAt) }}.</p>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <Button v-if="id" class="w-full" :disabled="pending" @click="accept">{{ pending ? 'Aceptando…' : 'Aceptar la invitación' }}</Button>
    <p v-else class="text-muted-foreground">Para aceptar, abre el enlace del correo que te enviamos.</p>
  </section>
</template>
