/** A business's slug from its name: "Barbería Ána" -> "barberia-ana". The API checks it again. */
export const slugOf = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '')

export const validSlug = (slug: string) => /^[a-z0-9](?:[a-z0-9-]{1,48})[a-z0-9]$/.test(slug)
export const SLUG_HINT = 'de 3 a 50 letras minúsculas, números o guiones, sin guion al inicio ni al final.'
