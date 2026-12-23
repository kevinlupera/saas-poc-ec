<script setup lang="ts">
definePageMeta({ layout: false })
useHead({ title: 'Administración de la plataforma | CitasSaaS' })
</script>

<template>
  <main class="mx-auto min-h-dvh w-full max-w-5xl space-y-6 bg-background px-4 py-8 text-foreground sm:px-6">
    <header class="flex flex-wrap items-center justify-between gap-4">
      <div class="space-y-1">
        <h1 class="text-2xl font-bold tracking-tight">Administración de la plataforma</h1>
        <p class="text-sm text-muted-foreground">Negocios, planes y equipo interno.</p>
      </div>
      <NuxtLink to="/auth/complete" class="text-sm text-primary hover:underline">Mi sesión</NuxtLink>
    </header>
    <AdminPanel />
  </main>
</template>
