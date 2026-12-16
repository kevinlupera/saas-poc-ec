<script setup lang="ts">
definePageMeta({ layout: 'auth' })
useHead({ title: 'Verificación en dos pasos | CitasSaaS' })
</script>

<template>
  <div class="space-y-6">
    <header class="space-y-2"><h1 class="text-2xl font-bold tracking-tight">Verificación en dos pasos</h1><p class="text-sm text-muted-foreground">Introduce el código de tu app de autenticación.</p></header>
    <AuthTwoFactor />
  </div>
</template>
