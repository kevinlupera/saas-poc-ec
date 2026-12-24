<script setup lang="ts">
import type { BusinessTypeView } from '@saas/shared'

// NA-01: one business type, with what it preloads once picked.
const props = defineProps<{ types: BusinessTypeView[]; disabled?: boolean; error?: string }>()
const picked = defineModel<string>({ default: '' })
const type = computed(() => props.types.find((t) => t.key === picked.value))
</script>

<template>
  <fieldset class="space-y-3" :disabled="disabled" :aria-describedby="error ? 'business-type-error' : undefined">
    <legend class="text-sm font-medium">Tipo de negocio</legend>
    <label v-for="t in types" :key="t.key" class="flex cursor-pointer items-center gap-3 rounded-md border border-input p-3 text-sm has-[:checked]:border-primary">
      <input v-model="picked" type="radio" name="business-type" :value="t.key" class="h-4 w-4" :aria-invalid="!!error" />
      {{ t.name }}
    </label>
    <p v-if="error" id="business-type-error" class="text-sm text-destructive">{{ error }}</p>
    <BusinessConfig v-if="type" title="Empezarás con" :terminology="type.terminology" :services="type.services" :fields="type.fields" :policies="type.policies" />
  </fieldset>
</template>
