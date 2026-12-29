// The team of a business on screen (NA-13).
export const ROLE_LABELS: Record<string, string> = { owner: 'Dueño', admin: 'Administrador', recepcion: 'Recepción', profesional: 'Profesional' }
export const ROLE_HINTS: Record<string, string> = {
  owner: 'Acceso completo, y puede nombrar o quitar a otros dueños.',
  admin: 'Acceso completo, salvo nombrar o quitar dueños.',
  recepcion: 'Administra la agenda de todos, sin ver ingresos ni configuración.',
  profesional: 'Atiende citas y solo maneja su propia agenda.',
}
export const dateText = (iso: string) => new Date(iso).toLocaleDateString('es-EC', { day: 'numeric', month: 'long' })
