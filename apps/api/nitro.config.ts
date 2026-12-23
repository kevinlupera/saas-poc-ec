import { defineNitroConfig } from 'nitropack/config'

// Dev server port. `nitropack dev` listens on process.env.PORT (shell or apps/api/.env, already loaded here), else 3000:
// the web's port. Default it to 3001 so an .env without PORT still matches NITRO_AUTH_BASE_URL and NITRO_MCP_RESOURCE.
process.env.PORT ||= '3001'

export default defineNitroConfig({
  compatibilityDate: '2025-07-15',
  preset: 'aws_lambda',
  srcDir: 'server',
  // OpenAPI from the route handlers (`defineRouteMeta`). Docs at /_scalar, /_swagger, spec at /_openapi.json.
  // Dev only on purpose: set `production` to expose them, and protect them if you do.
  experimental: { openAPI: true },
  openAPI: {
    meta: { title: 'SaaS API', version: '0.1.0', description: 'Backend API. Every endpoint is documented here and exposed as an MCP tool.' },
  },
  runtimeConfig: {
    // Origin allowed by CORS. Override with NITRO_WEB_ORIGIN.
    webOrigin: 'http://localhost:3000',
    // Auth. Override with NITRO_AUTH_SECRET, NITRO_DATABASE_URL, NITRO_AUTH_BASE_URL, NITRO_MCP_RESOURCE (`<API origin>/mcp`).
    authSecret: '',
    // Runtime role `saas_app` (no BYPASSRLS), never the owner. Migrations use DATABASE_URL (owner).
    databaseUrl: 'postgres://saas_app:saas_app@localhost:5433/saas',
    authBaseUrl: 'http://localhost:3001',
    mcpResource: 'http://localhost:3001/mcp',
    // Email: NITRO_RESEND_API_KEY + NITRO_EMAIL_FROM (required in production). Without a Resend key,
    // non-production sends over SMTP to Mailpit (NITRO_SMTP_HOST, NITRO_SMTP_PORT).
    resendApiKey: '',
    emailFrom: '',
    smtpHost: 'localhost',
    smtpPort: 1025,
    // Google sign-in: NITRO_GOOGLE_CLIENT_ID + NITRO_GOOGLE_CLIENT_SECRET, both or neither (disabled).
    googleClientId: '',
    googleClientSecret: '',
    // Global providers' credentials (SA-17): NITRO_PROVIDER_SECRETS_KEY, 32 bytes in base64 (`openssl rand -base64 32`).
    // Required in production; unset elsewhere = derived from the auth secret.
    providerSecretsKey: '',
    // Open OAuth dynamic client registration (MCP clients register themselves): NITRO_OAUTH_DCR_ENABLED.
    // Unset = on outside production, off in production.
    oauthDcrEnabled: '',
    // Client IP for rate limits: NITRO_CLIENT_IP_HEADER, a header the edge sets (clients cannot).
    // Required in production; unset = x-forwarded-for outside production.
    clientIpHeader: '',
  },
})
