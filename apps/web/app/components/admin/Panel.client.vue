<script setup lang="ts">
import { LoaderCircle } from 'lucide-vue-next'

type Me = { id: string; platformRole?: string; twoFactorRequired?: boolean }
const { $api } = useNuxtApp()
const me = ref<Me | null>(null)
const state = ref<'loading' | 'ready' | 'signed-out' | 'error'>('loading')
const superadmin = computed(() => me.value?.platformRole === 'superadmin')
// Mirrors `platform:payments:manage` in core; the API enforces it.
const managesPayments = computed(() => superadmin.value || me.value?.platformRole === 'finanzas')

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
  <Tabs v-else-if="me?.platformRole" default-value="tenants" class="space-y-6">
    <TabsList>
      <TabsTrigger value="tenants">Negocios</TabsTrigger>
      <TabsTrigger value="plans">Planes</TabsTrigger>
      <TabsTrigger value="modules">Módulos</TabsTrigger>
      <TabsTrigger value="templates">Plantillas</TabsTrigger>
      <TabsTrigger value="messages">Mensajes</TabsTrigger>
      <TabsTrigger value="providers">Proveedores</TabsTrigger>
      <TabsTrigger v-if="superadmin" value="staff">Equipo</TabsTrigger>
    </TabsList>
    <TabsContent value="tenants"><AdminTenants :can-manage="superadmin" :can-manage-payments="managesPayments" /></TabsContent>
    <TabsContent v-if="superadmin" value="staff"><AdminStaff :self-id="me.id" /></TabsContent>
    <TabsContent value="plans"><AdminPlans :can-manage="superadmin" /></TabsContent>
    <TabsContent value="modules"><AdminModules :can-manage="superadmin" /></TabsContent>
    <TabsContent value="templates"><AdminTemplates :can-manage="superadmin" /></TabsContent>
    <TabsContent value="messages"><AdminMessages :can-manage="superadmin" /></TabsContent>
    <TabsContent value="providers"><AdminProviders :can-manage="superadmin" /></TabsContent>
  </Tabs>
  <AuthMessage v-else error>Esta sección es solo para el equipo interno de la plataforma.</AuthMessage>
</template>
