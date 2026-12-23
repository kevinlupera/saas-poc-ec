<script setup lang="ts">
import { LoaderCircle } from 'lucide-vue-next'
import { STAFF_ROLES } from '../../utils/auth-client'
import { emailError } from '../../utils/auth'

type StaffRole = keyof typeof STAFF_ROLES | 'user'
type StaffUser = { id: string; email: string; name: string; role?: string | null; twoFactorEnabled?: boolean | null }

// Own row is read-only (the API refuses it too): a superadmin who demoted themselves could leave none.
const props = defineProps<{ selfId: string }>()
const roles = Object.keys(STAFF_ROLES) as (keyof typeof STAFF_ROLES)[]
const auth = useAuth()
const { pending, error, run } = useAuthAction()
const staff = ref<StaffUser[]>([])
const email = ref('')
const role = ref<keyof typeof STAFF_ROLES>('soporte')
const notice = ref('')

// ponytail: first 100 staff accounts, no paging; add it when staff outgrows one page.
async function load() {
  const result = await auth.admin.listUsers({ query: { filterField: 'role', filterOperator: 'ne', filterValue: 'user', limit: 100, sortBy: 'email' } })
  if (result.error) throw result.error
  staff.value = result.data.users as StaffUser[]
}

async function applyRole(userId: string, next: StaffRole, done?: () => void) {
  const result = await auth.admin.setRole({ userId, role: next })
  if (result.error) {
    // Show the stored role again, not the one the API refused.
    await load().catch(() => {})
    throw result.error
  }
  done?.()
  // The API signs the user out: the new role applies from their next sign-in.
  notice.value = 'Rol actualizado. La persona debe iniciar sesión de nuevo.'
  await load()
}
const setRole = (userId: string, next: StaffRole) => run(() => applyRole(userId, next))

async function add() {
  notice.value = ''
  if (emailError(email.value)) {
    notice.value = 'Introduce un email válido.'
    return
  }
  await run(async () => {
    // Exact match on the server: a "contains" search with a limit could leave the account out behind longer emails.
    const found = await auth.admin.listUsers({ query: { filterField: 'email', filterOperator: 'eq', filterValue: email.value.trim().toLowerCase(), limit: 1 } })
    if (found.error) throw found.error
    const user = (found.data.users as StaffUser[])[0]
    if (!user) {
      notice.value = 'No hay una cuenta con ese email. La persona debe registrarse y verificar su email primero.'
      return
    }
    // Already staff: adding would quietly change their role (and sign them out). The table changes roles.
    if (user.role && user.role !== 'user') {
      notice.value = `${user.email} ya es del equipo (${user.role}). Cambia su rol en la tabla.`
      return
    }
    // Cleared once the change went through (even if the list then fails to reload); a refused one keeps it.
    await applyRole(user.id, role.value, () => (email.value = ''))
  })
}

onMounted(() => run(load))
</script>

<template>
  <div class="space-y-6">
    <form class="flex flex-wrap items-end gap-3" :aria-busy="pending" @submit.prevent="add">
      <div class="min-w-56 flex-1"><AuthField id="staff-email" v-model="email" label="Email de una cuenta existente" type="email" autocomplete="off" :disabled="pending" /></div>
      <div class="space-y-2">
        <Label for="staff-role">Rol</Label>
        <select id="staff-role" v-model="role" class="h-10 rounded-md border border-input bg-background px-3 text-sm" :disabled="pending">
          <option v-for="r in roles" :key="r" :value="r">{{ r }}</option>
        </select>
      </div>
      <Button type="submit" :disabled="pending">Añadir al equipo</Button>
    </form>
    <AuthMessage v-if="notice">{{ notice }}</AuthMessage>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <div v-if="pending && !staff.length" role="status" class="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle class="h-4 w-4 animate-spin" aria-hidden="true" /> Cargando equipo…
    </div>
    <table v-else class="w-full text-left text-sm">
      <caption class="sr-only">Equipo interno de la plataforma</caption>
      <thead class="border-b border-border text-muted-foreground">
        <tr><th class="py-2">Persona</th><th>2FA</th><th>Rol</th><th><span class="sr-only">Acciones</span></th></tr>
      </thead>
      <tbody>
        <tr v-for="user in staff" :key="user.id" class="border-b border-border">
          <td class="py-2"><div class="font-medium">{{ user.name }}</div><div class="break-all text-muted-foreground">{{ user.email }}</div></td>
          <td>{{ user.twoFactorEnabled ? 'Activa' : 'Pendiente' }}</td>
          <td v-if="user.id === props.selfId">{{ user.role }} (tú)</td>
          <td v-else>
            <select :aria-label="`Rol de ${user.email}`" :value="user.role ?? ''" class="h-9 rounded-md border border-input bg-background px-2" :disabled="pending" @change="setRole(user.id, ($event.target as HTMLSelectElement).value as StaffRole)">
              <option v-for="r in roles" :key="r" :value="r">{{ r }}</option>
            </select>
          </td>
          <td class="text-right"><Button v-if="user.id !== props.selfId" variant="outline" size="sm" :disabled="pending" @click="setRole(user.id, 'user')">Quitar del equipo</Button></td>
        </tr>
        <tr v-if="!staff.length"><td colspan="4" class="py-4 text-muted-foreground">Aún no hay nadie en el equipo.</td></tr>
      </tbody>
    </table>
  </div>
</template>
