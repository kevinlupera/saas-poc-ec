<script setup lang="ts">
import { LoaderCircle } from 'lucide-vue-next'
import { focusFirstError } from '../../utils/auth'

const auth = useAuth()
const { pending, error, run } = useAuthAction()
const form = ref<HTMLFormElement | null>(null)
const code = ref('')
const trustDevice = ref(false)
const codeError = ref('')
// Backup codes (shown once at enrollment) replace a lost authenticator; each works once.
const backup = ref(false)

function toggleBackup() {
  backup.value = !backup.value
  code.value = ''
  codeError.value = ''
}

async function submit() {
  if (pending.value) return
  const value = code.value.trim()
  codeError.value = backup.value
    ? (value ? '' : 'Introduce uno de tus códigos de respaldo.')
    : (/^\d{6}$/.test(value) ? '' : 'Introduce los 6 dígitos de tu app de autenticación.')
  if (codeError.value) {
    await nextTick()
    focusFirstError(form.value)
    return
  }
  await run(async () => {
    const body = { code: value, trustDevice: trustDevice.value }
    const result = backup.value ? await auth.twoFactor.verifyBackupCode(body) : await auth.twoFactor.verifyTotp(body)
    code.value = ''
    if (result.error) throw result.error
    await navigateTo('/auth/complete')
  })
}
</script>

<template>
  <form ref="form" class="space-y-4" novalidate :aria-busy="pending" @submit.prevent="submit">
    <AuthField
      v-if="backup" id="backup-code" v-model="code" label="Código de respaldo" autocomplete="off"
      :error="codeError" :disabled="pending" required
    />
    <AuthField
      v-else id="code" v-model="code" label="Código de verificación" inputmode="numeric" autocomplete="one-time-code"
      :error="codeError" :disabled="pending" required
    />
    <label class="flex items-center gap-2 text-sm">
      <input v-model="trustDevice" type="checkbox" class="h-4 w-4" :disabled="pending">
      Confiar en este dispositivo durante 30 días
    </label>
    <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
    <Button type="submit" class="w-full gap-2" :disabled="pending">
      <LoaderCircle v-if="pending" class="h-4 w-4 animate-spin" aria-hidden="true" />
      {{ pending ? 'Verificando…' : 'Verificar' }}
    </Button>
    <button type="button" class="block w-full text-center text-sm text-primary hover:underline" :disabled="pending" @click="toggleBackup">
      {{ backup ? 'Usar el código de mi app de autenticación' : 'Usar un código de respaldo' }}
    </button>
    <NuxtLink to="/login" class="block text-center text-sm text-primary hover:underline">Volver a iniciar sesión</NuxtLink>
  </form>
</template>
