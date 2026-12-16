<script setup lang="ts">
import { LoaderCircle } from 'lucide-vue-next'

const emit = defineEmits<{ done: [] }>()
const auth = useAuth()
const { pending, error, run } = useAuthAction()
const password = ref('')
const code = ref('')
const setup = ref<{ uri: string; secret: string; backupCodes: string[] } | null>(null)

async function enable() {
  await run(async () => {
    const result = await auth.twoFactor.enable({ password: password.value })
    password.value = ''
    if (result.error) throw result.error
    if (result.data.method !== 'totp') throw new Error('Unexpected 2FA method')
    const uri = result.data.totpURI
    setup.value = { uri, secret: new URL(uri).searchParams.get('secret') ?? '', backupCodes: result.data.backupCodes }
  })
}

async function verify() {
  await run(async () => {
    const result = await auth.twoFactor.verifyTotp({ code: code.value.trim() })
    code.value = ''
    if (result.error) throw result.error
    emit('done')
  })
}
</script>

<template>
  <div class="space-y-5">
    <AuthMessage>El acceso a la administración de la plataforma requiere verificación en dos pasos.</AuthMessage>
    <form v-if="!setup" class="space-y-4" :aria-busy="pending" @submit.prevent="enable">
      <AuthField id="password" v-model="password" label="Tu contraseña" type="password" autocomplete="current-password" :disabled="pending" required />
      <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
      <Button type="submit" class="w-full gap-2" :disabled="pending || !password">
        <LoaderCircle v-if="pending" class="h-4 w-4 animate-spin" aria-hidden="true" /> Activar verificación en dos pasos
      </Button>
    </form>
    <form v-else class="space-y-4" :aria-busy="pending" @submit.prevent="verify">
      <!-- ponytail: no QR library; the secret and the otpauth link work in every authenticator app. -->
      <ol class="list-decimal space-y-2 pl-5 text-sm">
        <li>En tu app de autenticación, añade una cuenta con esta clave: <code class="break-all rounded bg-muted px-1 font-mono">{{ setup.secret }}</code> (o <a :href="setup.uri" class="text-primary underline">ábrela directamente</a> en el móvil).</li>
        <li>Guarda estos códigos de respaldo en un lugar seguro. Cada uno sirve una sola vez:</li>
      </ol>
      <ul class="grid grid-cols-2 gap-1 font-mono text-sm">
        <li v-for="backup in setup.backupCodes" :key="backup">{{ backup }}</li>
      </ul>
      <AuthField id="code" v-model="code" label="Código de 6 dígitos" inputmode="numeric" autocomplete="one-time-code" :disabled="pending" required />
      <AuthMessage v-if="error" error>{{ error }}</AuthMessage>
      <Button type="submit" class="w-full gap-2" :disabled="pending || !code">
        <LoaderCircle v-if="pending" class="h-4 w-4 animate-spin" aria-hidden="true" /> Confirmar
      </Button>
    </form>
  </div>
</template>
