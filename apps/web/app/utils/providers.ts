// Global providers (SA-17): what the console asks for each kind. The API checks the same fields in @saas/core.

export type ProviderKindView = 'resend' | 'smtp' | 'meta_cloud' | 'twilio' | 's3'

interface Field {
  key: string
  label: string
  optional?: boolean
}

/**
 * `destination`: the settings that decide where the credentials are sent. Changing one (or the kind) needs the
 * credentials again, as the API requires.
 */
export const PROVIDER_FORMS: Record<
  ProviderKindView,
  { label: string; channel: string; settings: Field[]; secrets: Field[]; destination?: string[]; testable: boolean; testHint: string }
> = {
  resend: { label: 'Resend (email)', channel: 'email', settings: [{ key: 'from', label: 'Remitente' }], secrets: [{ key: 'apiKey', label: 'API key' }], testable: true, testHint: 'Email de destino' },
  smtp: {
    label: 'SMTP (email)',
    channel: 'email',
    settings: [
      { key: 'host', label: 'Servidor' },
      { key: 'port', label: 'Puerto' },
      { key: 'from', label: 'Remitente' },
    ],
    secrets: [
      { key: 'user', label: 'Usuario', optional: true },
      { key: 'password', label: 'Contraseña', optional: true },
    ],
    destination: ['host', 'port'],
    testable: true,
    testHint: 'Email de destino',
  },
  meta_cloud: {
    label: 'WhatsApp Business (Meta)',
    channel: 'whatsapp',
    settings: [{ key: 'phoneNumberId', label: 'ID del número de teléfono' }],
    secrets: [{ key: 'accessToken', label: 'Token de acceso' }],
    testable: true,
    testHint: 'Número con código de país, como +593991234567',
  },
  twilio: {
    label: 'Twilio (SMS)',
    channel: 'sms',
    settings: [
      { key: 'accountSid', label: 'Account SID' },
      { key: 'from', label: 'Número remitente' },
    ],
    secrets: [{ key: 'authToken', label: 'Auth token' }],
    testable: true,
    testHint: 'Número con código de país, como +593991234567',
  },
  s3: {
    label: 'S3 (almacenamiento)',
    channel: 'storage',
    settings: [
      { key: 'bucket', label: 'Bucket' },
      { key: 'region', label: 'Región' },
      { key: 'endpoint', label: 'Endpoint (opcional, para S3 compatibles)', optional: true },
    ],
    secrets: [
      { key: 'accessKeyId', label: 'Access key ID' },
      { key: 'secretAccessKey', label: 'Secret access key' },
    ],
    destination: ['endpoint'],
    testable: false,
    testHint: '',
  },
}

export const CHANNEL_LABELS: Record<string, string> = { email: 'Email', whatsapp: 'WhatsApp', sms: 'SMS', storage: 'Almacenamiento' }
