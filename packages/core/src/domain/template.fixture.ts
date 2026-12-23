// Test fixture: a valid template content (the barbería seed's shape). Not exported from the package.
import type { TemplateContent } from './template.ts'

export const barberia: TemplateContent = {
  terminology: {
    professional: { singular: 'Barbero', plural: 'Barberos' },
    client: { singular: 'Cliente', plural: 'Clientes' },
    appointment: { singular: 'Turno', plural: 'Turnos' },
    service: { singular: 'Servicio', plural: 'Servicios' },
  },
  services: [{ name: 'Corte', durationMin: 30, priceCents: 800 }],
  fields: [{ key: 'preferencias', label: 'Preferencias de corte', entity: 'client', type: 'text', required: false }],
  policies: { minNoticeMin: 60, maxAdvanceDays: 30, slotIntervalMin: 15, manualApproval: false, cancellationNoticeHours: 2, noShowAfterMin: 15, reminderHoursBefore: [2] },
  modules: [],
  messages: {},
}
