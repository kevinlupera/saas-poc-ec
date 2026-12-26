<script setup lang="ts">
import type { InvitedMemberView, MemberChangeView, TeamView } from '@saas/shared'
import { emailError, focusFirstError } from '../../utils/auth'
import { dateText, ROLE_HINTS, ROLE_LABELS } from '../../utils/team'

// NA-13: the team, for owners and admins. The API enforces who may do what and checks every field again.
type Member = TeamView['members'][number]
const props = defineProps<{ tenantId: string; userId: string; isOwner: boolean }>()
const { $api } = useNuxtApp()
const base = computed(() => `/api/tenants/${encodeURIComponent(props.tenantId)}`)
const team = ref<TeamView | null>(null)
const failed = ref(false)
const pending = ref(false)
const error = ref('')
const notice = ref('')
// What is open: the invitation form, a member's role, or the question before removing one.
const open = ref<{ kind: 'invite' } | { kind: 'role' | 'remove'; member: Member } | null>(null)
const form = reactive({ email: '', role: 'recepcion' })
const errors = ref<Record<string, string>>({})
watch(form, () => (errors.value = {}))
const formElement = ref<HTMLFormElement | null>(null)
const roles = computed(() => Object.keys(ROLE_LABELS).filter((r) => props.isOwner || r !== 'owner'))
const full = computed(() => !!team.value && team.value.professionals.limit !== null && team.value.professionals.used >= team.value.professionals.limit)
/** Not oneself: a slip would lock the person out of this screen. */
const manageable = (m: Member) => m.userId !== props.userId && (props.isOwner || m.role !== 'owner')

const MESSAGES: Record<string, string> = {
  already_member: 'Esa persona ya está en tu equipo.',
  last_owner: 'Tu negocio necesita al menos un dueño.',
  too_many_invitations: 'Llegaste al máximo de 20 invitaciones en 24 horas. Inténtalo mañana.',
  plan_limit_reached: 'Tu plan no tiene lugar para otro profesional.',
  tenant_suspended: 'Tu negocio está suspendido: solo puedes ver sus datos. Contáctanos para reactivarlo.',
}

async function load() {
  failed.value = false
  try {
    team.value = await $api<TeamView>(`${base.value}/team`)
  } catch {
    failed.value = true
  }
}

function show(what: typeof open.value) {
  open.value = what
  error.value = ''
  notice.value = ''
  errors.value = {}
  form.email = ''
  form.role = what?.kind === 'role' ? what.member.role : 'recepcion'
}

/** Sends a change, then reads the team again: one change can touch several rows (a replaced invitation, a place). */
async function send(action: () => Promise<string>) {
  if (pending.value) return
  pending.value = true
  error.value = ''
  notice.value = ''
  try {
    const done = await action()
    open.value = null
    notice.value = done
    await load()
  } catch (cause) {
    const { status, data } = cause as { status?: number; data?: { code?: string; data?: { code?: string } } }
    const code = data?.data?.code ?? data?.code ?? ''
    if (MESSAGES[code]) error.value = MESSAGES[code]
    else if (status === 403) error.value = 'No tienes permiso para hacer ese cambio.'
    else if (status === 404) error.value = 'Esa persona o invitación ya no está. Recarga la página.'
    else error.value = 'No pudimos guardar el cambio. Comprueba tu conexión e inténtalo de nuevo.'
  } finally {
    pending.value = false
  }
}

async function invite(email: string, role: string) {
  await send(async () => {
    const r = await $api<InvitedMemberView>(`${base.value}/invitations`, { method: 'POST', body: { email, role } })
    const mail = {
      sent: `Enviamos la invitación a ${email}. Vence el ${dateText(r.expiresAt)}.`,
      failed: `Creamos la invitación, pero el correo a ${email} no salió. Envíala otra vez.`,
      uncertain: `Creamos la invitación, pero no sabemos si el correo llegó a ${email}. Pregúntale antes de enviarla otra vez: un correo nuevo anula el anterior.`,
    }[r.email]
    return role === 'profesional' && r.professionalsFull ? `${mail} Tu plan no tiene lugar para otro profesional: no podrá aceptar hasta que haya uno.` : mail
  })
}

async function submitInvite() {
  errors.value = { email: emailError(form.email) }
  if (errors.value.email) {
    await nextTick()
    return focusFirstError(formElement.value)
  }
  await invite(form.email.trim(), form.role)
}

const left = (n: number) => (n ? ` Tiene ${n === 1 ? '1 cita próxima' : `${n} citas próximas`} que alguien debe atender.` : '')
const changeRole = (m: Member) =>
  send(async () => {
    const r = await $api<MemberChangeView>(`${base.value}/members/${encodeURIComponent(m.id)}`, { method: 'PATCH', body: { role: form.role } })
    return `${m.name || m.email} ahora tiene el rol de ${ROLE_LABELS[form.role]}.${left(r.upcomingAppointments)}`
  })
const remove = (m: Member) =>
  send(async () => {
    const r = await $api<MemberChangeView>(`${base.value}/members/${encodeURIComponent(m.id)}`, { method: 'DELETE' })
    return `Quitaste a ${m.name || m.email} del equipo.${left(r.upcomingAppointments)}`
  })
const cancelInvitation = (id: string, email: string) =>
  send(async () => {
    await $api(`${base.value}/invitations/${encodeURIComponent(id)}`, { method: 'DELETE' })
    return `Cancelaste la invitación de ${email}.`
  })

onMounted(load)
</script>

<template>
  <section class="space-y-4" aria-label="Equipo">
    <h2 class="text-lg font-semibold">Equipo</h2>
    <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <template v-if="failed">
      <AuthMessage error>No pudimos cargar tu equipo. Comprueba tu conexión e inténtalo de nuevo.</AuthMessage>
      <Button class="w-full" @click="load">Reintentar</Button>
    </template>
    <p v-else-if="!team" role="status" class="text-sm text-muted-foreground">Cargando tu equipo…</p>

    <form v-else-if="open && open.kind !== 'remove'" ref="formElement" class="space-y-4" novalidate :aria-label="open.kind === 'invite' ? 'Invitar a alguien' : 'Cambiar rol'" :aria-busy="pending" @submit.prevent="open.kind === 'invite' ? submitInvite() : changeRole(open.member)">
      <AuthField v-if="open.kind === 'invite'" id="invite-email" v-model="form.email" label="Email" type="email" hint="Tendrá que entrar con este email para aceptar." :error="errors.email" :disabled="pending" />
      <p v-else class="text-sm break-words">{{ open.member.name || open.member.email }}</p>
      <div class="space-y-2">
        <Label for="team-role">Rol</Label>
        <select id="team-role" v-model="form.role" aria-describedby="team-role-hint" class="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" :disabled="pending">
          <option v-for="r in roles" :key="r" :value="r">{{ ROLE_LABELS[r] }}</option>
        </select>
        <p id="team-role-hint" class="text-xs text-muted-foreground">{{ ROLE_HINTS[form.role] }}</p>
      </div>
      <p v-if="form.role === 'profesional' && full && !(open.kind === 'role' && open.member.professional)" class="text-sm text-muted-foreground">Tu plan no tiene lugar para otro profesional ahora.</p>
      <p v-if="open.kind === 'role' && open.member.professional && form.role === 'recepcion'" class="text-sm text-muted-foreground">Dejará de recibir reservas. Las citas que ya tiene se conservan.</p>
      <div class="flex gap-2">
        <Button type="submit" :disabled="pending">{{ pending ? 'Guardando…' : open.kind === 'invite' ? 'Enviar invitación' : 'Guardar rol' }}</Button>
        <Button type="button" variant="outline" :disabled="pending" @click="open = null">Cancelar</Button>
      </div>
    </form>

    <div v-else-if="open?.kind === 'remove'" role="group" aria-label="Quitar del equipo" class="space-y-3 rounded-lg border border-border p-4 text-sm">
      <p class="font-medium break-words">¿Quitar a {{ open.member.name || open.member.email }} de tu equipo?</p>
      <p>Perderá el acceso de inmediato en todos sus dispositivos.</p>
      <p v-if="open.member.professional">Dejará de recibir reservas. Las citas que ya tiene se conservan y alguien tendrá que atenderlas.</p>
      <p v-if="open.member.role === 'owner' || open.member.role === 'admin'">Las claves de API de tu negocio siguen funcionando: si las conocía, reemplázalas.</p>
      <div class="flex gap-2">
        <Button variant="destructive" :disabled="pending" @click="remove(open.member)">{{ pending ? 'Quitando…' : 'Quitar del equipo' }}</Button>
        <Button variant="outline" :disabled="pending" @click="open = null">Cancelar</Button>
      </div>
    </div>

    <template v-else>
      <Button class="w-full" :disabled="pending" @click="show({ kind: 'invite' })">Invitar a alguien</Button>
      <p class="text-sm text-muted-foreground">Profesionales: {{ team.professionals.used }}{{ team.professionals.limit === null ? '' : ` de ${team.professionals.limit} de tu plan` }}</p>
      <ul class="divide-y divide-border rounded-lg border border-border text-sm" aria-label="Miembros">
        <li v-for="m in team.members" :key="m.id" class="space-y-2 p-4">
          <p class="font-medium break-words">{{ m.name || m.email }} <span v-if="m.userId === userId" class="font-normal text-muted-foreground">(tú)</span></p>
          <p class="break-all text-muted-foreground">{{ m.email }}</p>
          <p>{{ ROLE_LABELS[m.role] ?? m.role }}<template v-if="m.professional && m.role !== 'profesional'"> · Atiende citas</template></p>
          <p v-if="m.professional && !m.professional.hasHours" class="text-muted-foreground">Aún no tiene horarios, así que no se le puede reservar.</p>
          <div v-if="manageable(m)" class="flex gap-2">
            <Button size="sm" variant="outline" :disabled="pending" :aria-label="`Cambiar rol de ${m.name || m.email}`" @click="show({ kind: 'role', member: m })">Cambiar rol</Button>
            <Button size="sm" variant="outline" :disabled="pending" :aria-label="`Quitar a ${m.name || m.email}`" @click="show({ kind: 'remove', member: m })">Quitar</Button>
          </div>
        </li>
      </ul>
      <template v-if="team.invitations.length">
        <h3 class="font-semibold">Invitaciones pendientes</h3>
        <ul class="divide-y divide-border rounded-lg border border-border text-sm" aria-label="Invitaciones pendientes">
          <li v-for="i in team.invitations" :key="i.email" class="space-y-2 p-4">
            <p class="font-medium break-all">{{ i.email }}</p>
            <p class="text-muted-foreground">{{ ROLE_LABELS[i.role] }} · Vence el {{ dateText(i.expiresAt) }}</p>
            <div v-if="i.id" class="flex gap-2">
              <Button size="sm" variant="outline" :disabled="pending" :aria-label="`Enviar otra vez a ${i.email}`" @click="invite(i.email, i.role)">Enviar otra vez</Button>
              <Button size="sm" variant="outline" :disabled="pending" :aria-label="`Cancelar la invitación de ${i.email}`" @click="cancelInvitation(i.id, i.email)">Cancelar</Button>
            </div>
          </li>
        </ul>
      </template>
    </template>
  </section>
</template>
