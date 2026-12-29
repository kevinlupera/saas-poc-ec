<script setup lang="ts">
definePageMeta({ layout: 'auth' })
useHead({ title: 'Tu negocio | CitasSaaS' })
</script>

<template>
  <div class="space-y-6">
    <header class="space-y-2"><h1 class="text-2xl font-bold tracking-tight">Tu negocio</h1><p class="text-sm text-muted-foreground">Elige tu tipo de negocio y empieza con una configuración lista.</p></header>
    <BusinessHome />
  </div>
</template>
