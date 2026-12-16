<script setup lang="ts">
import { LoaderCircle } from 'lucide-vue-next'

type Me = { id: string; platformRole?: string; twoFactorRequired?: boolean }
const { $api } = useNuxtApp()
const me = ref<Me | null>(null)
const state = ref<'loading' | 'ready' | 'signed-out' | 'error'>('loading')

// The API decides access (`/api/me`): the platform role only appears with a verified second factor.
async function load() {
  state.value = 'loading'
  try {
    me.value = await $api<Me>('/api/me')
    state.value = 'ready'
  } catch (cause) {
    state.value = (cause as { status?: number }).status === 401 ? 'signed-out' : 'error'
  }
}

onMounted(load)
</script>

<template>
  <div v-if="state === 'loading'" role="status" class="flex items-center gap-2 text-sm text-muted-foreground">
    <LoaderCircle class="h-4 w-4 animate-spin" aria-hidden="true" /> Comprobando tu acceso…
  </div>
  <div v-else-if="state === 'signed-out'" class="space-y-4">
    <AuthMessage>Inicia sesión para continuar.</AuthMessage>
    <Button as-child><NuxtLink to="/login">Ir a iniciar sesión</NuxtLink></Button>
  </div>
  <div v-else-if="state === 'error'" class="space-y-4">
    <AuthMessage error>No pudimos comprobar tu acceso. Comprueba tu conexión e inténtalo de nuevo.</AuthMessage>
    <Button @click="load">Reintentar</Button>
  </div>
  <AdminTwoFactorSetup v-else-if="me?.twoFactorRequired" class="max-w-md" @done="load" />
  <AdminStaff v-else-if="me?.platformRole === 'superadmin'" :self-id="me.id" />
  <AuthMessage v-else-if="me?.platformRole">Tu rol ({{ me.platformRole }}) aún no tiene pantallas en esta sección.</AuthMessage>
  <AuthMessage v-else error>Esta sección es solo para el equipo interno de la plataforma.</AuthMessage>
</template>
