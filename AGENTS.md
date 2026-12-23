# AGENTS.md

Guide for AI agents and humans working on the backend of this monorepo (pnpm workspaces).
Keep this file current: if you change a rule, a command or an architectural decision, update it in the same commit.

## Layout

| Path | Role |
|---|---|
| `packages/core` | Hexagonal core: domain, ports, use cases. **No framework imports.** |
| `packages/auth` | Driven adapter: Better Auth config and `IdentityProvider` implementation |
| `packages/db` | Driven adapter: Drizzle + Postgres (Neon), schema, migrations, `withTenant`, RLS helpers |
| `apps/api` | Driving adapters (HTTP routes, and MCP for third-party agents at `POST /mcp`, Nitro **v2** `nitropack`) and composition root (`server/utils/container.ts`) |
| `apps/web`, `packages/ui`, `packages/shared` | Frontend, UI layer, shared zod contract |

Dependency rule: `apps/* -> auth/db -> core`. `core` imports nothing from better-auth, drizzle, pg, nitropack or h3.
`pnpm check:boundaries` enforces it; do not weaken `scripts/check-boundaries.mjs` to make code pass.

## Commands

```bash
pnpm check            # boundaries + API contract + typecheck + lint (run before every commit)
pnpm lint             # backend: no detached promises (Lambda freezes after the response)
pnpm test             # unit tests: core, auth, db (pure), api (incl. MCP tools), scripts (check:api)
docker compose up -d  # Postgres (:5433) + Mailpit (SMTP :1025, inbox/API http://localhost:8025)
pnpm test:db          # RLS / tenant isolation + notification delivery fault injection (Postgres + Mailpit: docker compose up -d first)
pnpm e2e:auth         # sign-up -> Mailpit verification link -> session, sign-in/out, Google start (api + Postgres + Mailpit)
pnpm e2e:tenant       # tenant isolation over HTTP (api + Postgres + Mailpit running)
pnpm e2e:admin        # staff: db:superadmin -> TOTP enrollment -> /admin/* gated on 2FA -> set-role (api + Postgres + Mailpit; DATABASE_URL = owner URL of the API's database)
pnpm e2e:oauth        # OAuth authorize -> consent -> token -> /mcp on the API (api + Postgres + Mailpit running)
pnpm e2e:booking      # two simultaneous bookings of one slot over HTTP: one 201, one 409 slot_taken (api + Postgres + Mailpit running)
pnpm e2e:platform     # platform staff (TOTP) over HTTP: plans, tenant plans, plan limits, tenant list and detail, suspension, modules (api + Postgres + Mailpit running; DATABASE_URL = owner URL, for db:superadmin and the seeded catalog through PSQL)
# Dev ports: PORT in apps/api/.env (default 3001, set in `apps/api/nitro.config.ts`) and apps/web/.env (default 3000). NITRO_AUTH_BASE_URL / NITRO_MCP_RESOURCE must use the API port, NITRO_WEB_ORIGIN the web port
# e2e overrides when ports clash: API_BASE (must match NITRO_AUTH_BASE_URL), WEB_ORIGIN, MAILPIT, MCP_RESOURCE
APP_DB_PASSWORD=saas_app pnpm --filter @saas/db db:app-role   # runtime DB role (after db:migrate)
pnpm --filter @saas/db db:superadmin <email>   # make a verified account the first platform superadmin
pnpm --filter @saas/db db:cleanup   # delete DCR OAuth clients unused for 30 days and idle rate limit counters (run periodically)
```

Git hooks (lefthook, `lefthook.yml`, installed by `pnpm install`): pre-commit runs `check:boundaries` and `check:api` on backend changes; commit-msg enforces Conventional Commits and rejects Co-Authored-By/AI attribution lines; pre-push runs `pnpm check` and `pnpm test`. Skip once with `LEFTHOOK=0` only if you must; never weaken the hooks to make a commit pass.

Email verification is required: sign-up gives no session until the emailed link is opened. Password reset mails a link (`sendResetPassword`) that the API checks and redirects to the web `/restablecer-contrasena?token=`; unknown emails get the same answer and no mail, a reset ends every session of the account, and it also creates the password of a Google-only account (how such staff can enroll 2FA). Mail goes to Resend when `NITRO_RESEND_API_KEY` is set (production requires it and `NITRO_EMAIL_FROM`, or the API refuses to start); otherwise to SMTP `NITRO_SMTP_HOST:NITRO_SMTP_PORT` (Mailpit). Google sign-in is on only when `NITRO_GOOGLE_CLIENT_ID` and `NITRO_GOOGLE_CLIENT_SECRET` are both set; it never links to an unverified account (`requireLocalEmailVerified`, keep it).

Auth schema changes: `pnpm --filter @saas/auth auth:schema`, then `pnpm --filter @saas/db db:generate`.

## API contract (mandatory for every new endpoint)

Every endpoint in `apps/api/server/api` ships with **both**:

1. **OpenAPI docs**: a `defineRouteMeta({ openAPI: { tags, operationId, summary, description, responses, ... } })` in the handler file. Protected routes declare `security`, path params and every status they can return (401/403 included).
2. **An MCP tool** in `apps/api/server/mcp/tools/<name>.ts` exporting `export const route = 'METHOD /api/path/{param}'`, registered in `server/mcp/server.ts`. The route and the tool call the same function in `server/utils/endpoints.ts`. Mark read-only tools with `readOnlyHint`; destructive or credential-minting ones need explicit human confirmation.

`pnpm check:api` fails the build if either is missing (route files must be named `<name>.<get|post|put|patch|delete>.ts` so they can be checked), if an `operationId` repeats, or if a tool points at a route that does not exist.
The only escape hatch is `scripts/api-contract.exemptions.json`: an entry needs a real `reason`, and it fails once the route gets a tool (stale). Treat exemptions as debt, never as a default.

Nitro notes (we run `nitropack` 2.x; nitro.build docs describe v3):
- `defineRouteMeta` is auto-imported; `experimental.openAPI` is on. Spec at `/_openapi.json`, UIs at `/_scalar` and `/_swagger` (dev only; protect them before enabling `openAPI.production`).
- Keep schema literals simple (no `minLength`/`maxLength`/`minItems`): `apps/web` typechecks the API route types and rejects them. Put such limits in `description`.
- Route files must `import` their utils explicitly. Nitro auto-imports of `server/utils` break the typecheck of `apps/web`. Files under `server/mcp` (and anything a unit test imports) use relative imports with the `.ts` extension.
- Config reaches utils as `unknown` and is validated with zod (`parseConfig`); never log config values.

MCP delegation model: tools run **in-process** in `apps/api`. `POST /mcp` verifies the bearer token with `requireMcpAuth` (audience `NITRO_MCP_RESOURCE`, which must be `<API origin>/mcp`); the tool context builds an `agent` principal from the claims (`sub`, `tenant_id`) plus the user's **current** role (`mcpPrincipal` in `packages/auth`), then runs the endpoint function, which authorizes like the route. Never forward the received token to anything (token passthrough is forbidden by the MCP spec). Map denials with `guarded(...)` so every one reads the same `Forbidden`.
OAuth client registration: CIMD and pre-registered clients always; open dynamic registration (RFC 7591, no session) when `NITRO_OAUTH_DCR_ENABLED` is on (default: on outside production, off in production). On top of Better Auth's checks, `registrationProblem` (`packages/auth/src/adapters/client-registration.ts`) drops unknown metadata (RFC 7591 §2; privileged fields such as `skip_consent` included) and rejects opting out of PKCE, names over 100 chars, more than 5 redirect URIs, redirect URIs other than https or http loopback, wildcards and non-https display URLs. Registration is limited to 10 per IP per hour; Better Auth's limiter runs in every environment with counters in Postgres (`rate_limit`), and only the sign-in / sign-up / email limits are relaxed outside production. OAuth discovery (`/.well-known/*`), `oauth2/register`, `oauth2/token`, `oauth2/revoke`, `jwks` and `/mcp` (Bearer only) allow CORS from any origin without credentials (browser clients such as MCP Inspector); every other route only allows the web origin. `/consent` marks every client except CIMD as "No verificado". `pnpm --filter @saas/db db:cleanup` deletes unused self-registered clients (tagged `metadata.registration = 'dynamic'` by the `/oauth2/register` hook; 30 days, never consented; server-created clients are never touched) and `rate_limit` rows idle for a day (one per IP and path; Better Auth prunes expired rows only when a window resets, so they linger once traffic stops). The limiter keys on the client IP from `NITRO_CLIENT_IP_HEADER` (required in production; `x-forwarded-for` outside it, which any client can forge, as `e2e-oauth.sh` does on purpose): it must be a header the edge sets and overwrites with one address.

## Multi-tenancy (`tenantId` = Better Auth organization id)

- Every business table has `tenant_id text not null` and RLS enabled with `tenantRlsSql('<table>')` in its migration. `pnpm test:db` fails on a business table without both.
- `tenantRlsSql` is idempotent. If its policy SQL ever changes, add a migration that re-runs it for every business table; `pnpm test:db` fails on a table whose deployed policy is older than the helper.
- Touch tenant data only through `withTenant(db, tenantId, tx => ...)`. Never query business tables with the bare `db`.
- RLS is ignored by superusers, `BYPASSRLS` roles and (without FORCE) the owner. The app connects as `saas_app` (`NITRO_DATABASE_URL`); migrations use the owner (`DATABASE_URL`). Never run the app as the owner. On Neon the console owner role bypasses RLS.
- Policies use `NULLIF(current_setting('app.tenant_id', true), '')`: after a tenant transaction, Postgres returns `''` (not NULL) on that connection. Do not simplify it.
- Authorization: `authorizeAction(principal, action, tenantId)` from core on every tenant route and tool (`requireAccess` in `apps/api/server/utils/principal.ts`, or inside the shared endpoint function in `server/utils/endpoints.ts` when an MCP tool exposes it). Wrong tenant and missing permission return the same 403, so tenants are never revealed.
- API keys belong to an organization and carry explicit scopes. Better Auth rejects client-set `permissions`; keys are created server-side (`POST /api/tenants/{tenantId}/api-keys`), and nobody can grant a scope they do not hold. Keys can never hold `apikeys:manage`.
- MCP access tokens carry `tenant_id`: the consent is tied to the session's active organization (`postLogin.consentReferenceId`) and the claim is only emitted if the user is a member when the token is issued or refreshed. It is not proof of current membership: anything that uses `tenant_id` must still authorize against current membership (`mcpPrincipal` re-reads the role on every call, then `authorizeAction`). There is no tenant picker yet: a user in several tenants authorizes the active one.
- Known gap: there is no onboarding yet. Sign-up (email or Google) creates no organization and the web cannot create one, so a new user has no active tenant, their MCP token has no `tenant_id` and `tenant_me` returns `Forbidden`. Until onboarding exists, create the organization with `POST /api/auth/organization/create` (as the e2e scripts do) and sign in again.
- Tenant-scoped foreign keys include `tenant_id` (e.g. `schedule_rule (tenant_id, location_id) -> location (tenant_id, id)`): FK checks ignore RLS, so a bare id could point at another tenant's row.
- Audit tables are append-only, enforced in Postgres: `appointment_status_change` rejects UPDATE/DELETE/TRUNCATE with a trigger. Change an appointment's status only through the transition use case (`makeTransitionAppointment` in core, `makeAppointmentRepository` in db), which updates the status conditionally and writes the history row in one `withTenant` transaction. The one exception is booking: `makeBookingRepository.insert` cancels overlapping expired holds itself, with their history row, in the booking transaction (see the next bullet).
- No double booking (rule 2), enforced in Postgres: the `appointment_no_overlap` exclusion constraint (`btree_gist`, migration 0005) rejects two occupying appointments of one professional whose `[occupied_from, occupied_to)` overlap (the appointment plus the service buffers at booking time; stored because `timestamptz ± interval` is not immutable). Create appointments only through the booking use case (`makeBookAppointment` in core, `makeBookingRepository` in db): it re-checks with `availableSlots`, cancels overlapping expired holds with a history row in the same transaction (the constraint cannot read the clock), and turns SQLSTATE `23P01` (overlap) and `40P01` (deadlock between conflicting inserts) into `SlotTakenError` with alternatives. Never drop or weaken the constraint to make a write pass; `pnpm test:db` races 20 bookings against it.
- Requests are logged as JSON with `tenantId` (including denied ones). Log the pathname only, never query strings or config.

## Platform tables and plans

- Platform tables hold the platform's own data (plans, which plan a tenant is on): no `tenant_id`, no RLS, like Better Auth's `organization`. A row about a tenant names it with `organization_id`. They are listed in `PLATFORM_TABLES` (`packages/db/test/rls.test.ts`), which fails on one with a `tenant_id` column. Never put a tenant's business data (agenda, clients, payments) in one.
- Known gap: the runtime role `saas_app` can write platform tables (they have no RLS, like `organization` and `member`), so the database does not stop a tenant-facing query from changing them; only the code paths do. A raw query on a tenant path must never touch a platform table. Moving platform writes to a separate role or SECURITY DEFINER functions is pending.
- Platform use cases authorize with `authorizePlatformAction` (staff role with a verified second factor) before touching the catalog; routes live under `/api/platform/*`. Agents never get a platform role, so these routes have no MCP tool: each is an exemption in `scripts/api-contract.exemptions.json` with that reason.
- Tenant state (SA-01): `tenant_subscription.status` (trial, active, past_due) and `tenant_account` (business type, suspension). A tenant's status for staff is `suspended` while suspended, else its subscription status, else `active` (no plan). Staff list tenants through `makeTenantAdmin` (`GET /api/platform/tenants`), which reads Better Auth's tables and platform tables only. The tenant detail (SA-02, `GET /api/platform/tenants/{tenantId}`) also counts the tenant's professionals, locations and this month's appointments inside `withTenant`: counts only, never their content.
- Suspension (SA-03): a suspended tenant is read-only, enforced in Postgres by `tenant_writable_check` (BEFORE INSERT/UPDATE/DELETE on every business table but `notification` and `notification_delivery`; `suspension.test.ts` fails on a new business table without it). The error is `23514` with constraint `tenant_suspended`; the API answers 423. API keys (Better Auth rows) get the same guard on INSERT (`apikey_tenant_writable_check`), and the API key route answers 423 itself. Suspension triggers are named `<table>_0_...` so they fire before the plan limits (Postgres fires BEFORE triggers in name order). Removing a user still works: the `professional.user_id` set-null cascade is let through. Suspending locks the organization row FOR NO KEY UPDATE and every guarded write locks it FOR SHARE, so no write commits after a suspension. Nothing is deleted; `tenant_status_event` (append-only) records who, when and why. A public read (the booking page, CL-01) must answer "not available" for a suspended tenant.
- Modules (SA-14): a feature that is sold or rolled out gradually is a module in the `module` catalog, gated by key. Ask "is module X on for this business?", never "is this a clinic?". `resolveModule` (`@saas/core`) decides: `disabled` is off for everyone; then the business's override (`tenant_module`, set by staff, audited append-only in `tenant_module_event`); then a `beta` is off; then a `general` module is on when the plan version's `modules` lists it, or when the business has no plan yet. Gate the endpoint with `modules.requireEnabled(tenantId, key)` after authorizing (403 `module_disabled` with the module key) and list built-in keys in `BUILT_IN_MODULES`, seeded by a migration. Business panels and agents read `GET /api/tenants/{tenantId}/modules` (tool `tenant_modules`) to hide what is off. Today `api-access` gates API keys: their creation (on both `POST /api/tenants/{tenantId}/api-keys` and Better Auth's `/api-key/create`) and every request made with one (`requirePrincipal`). Postgres refuses a key's insert without the module too (trigger `apikey_api_access_check`, `23514` constraint `module_disabled`, using `tenant_module_enabled`, the SQL twin of `resolveModule`: change both together). A key created while the business has no plan records an `api-access` override, so a later plan does not stop it unless staff remove the override.
- Plans (SA-07): terms live in `plan_version`, immutable (trigger). Editing a plan publishes a new version; a tenant (`tenant_subscription`) keeps its version until staff migrate it explicitly. Every move is a row in `subscription_event` (append-only: who, when, why).
- Plan limits are enforced in Postgres by `plan_limit_check` (BEFORE INSERT on `professional`, `location`, `appointment`), so no write path skips them. A tenant with no subscription has no limits. The error is `23514` with constraint `plan_limit_<kind>`; adapters map it (the booking repository answers `'plan_limit'`, the API 402 `plan_limit_reached`). Monthly bookings count the tenant's appointments created in the calendar month of its first location's time zone (one window for all its locations), cancelled ones included.

## Notifications

Never send reminders inline: queue them with `createNotifications(db, { mail: cfg.mail }).enqueue(tenantId, { idempotencyKey, channel: 'email', to, subject, text, html, notBefore? })` (`@saas/auth`). The key is unique per tenant (e.g. `appointment:<id>:reminder-24h`); enqueueing it again returns the existing message. `process()` is one worker run: it claims due messages tenant by tenant (`withTenant`, `FOR UPDATE SKIP LOCKED` with a lease), sends through the one configured provider (Resend in production, SMTP/Mailpit locally; no fallback chain, see the doc below), logs every try in `notification_delivery` and retries with exponential backoff (`DEFAULT_RETRY_POLICY`) until the message is `sent` or `failed`. Every attempt passes the same provider idempotency key (`notification/<tenantId>/<id>`), which Resend deduplicates for 24 h. A sender that may have delivered anyway (Resend timeout after 30 s, or HTTP 409) throws `DeliveryUncertainError`: it is retried later, never handed to another provider. The guarantee, every crash point and its test (D1-D10) are in `docs/notification-delivery.md`; keep it in sync when the send path changes. Scheduling `process()` (e.g. EventBridge on Lambda) and wiring it in the composition root are pending deployment follow-ups.

## Time

- Instants are `timestamptz` (UTC in storage). Schedule rules are local wall time of the location (`time`, no zone) plus `location.time_zone` (IANA, default `America/Guayaquil`).
- Convert only with `localToUtc` / `utcToLocal` / `isValidTimeZone` from core (native `Intl`). A DST gap moves forward by the gap; an ambiguous (overlap) time resolves to the later instant, like Postgres `at time zone`. `24:00` (allowed by Postgres `time`) is 00:00 of the next day; fractions of a second are dropped. Render in the location zone (panel) or the client zone (public page). Log the pathname only, never query strings or config.
- Slots (rule 1) come only from `availableSlots` in core (`domain/availability.ts`): every surface (public page, panel, MCP tools, the booking re-check) loads the data and calls it, never recomputes slots. It is pure (`now` is an input) and throws `InvalidAvailabilityRequestError` on malformed input. Intervals are half-open; cancelled, no-show and expired holds free their time; buffers occupy agenda time but are not part of the slot; `maxPerDay` is per professional per local date. A month for one professional must stay under 300 ms p95 (its test fails otherwise).

## Platform staff and 2FA

Roles `superadmin`, `soporte`, `finanzas` live in core (`domain/platform.ts`) and in `user.role` through Better Auth's `admin` plugin (`adminRoles: ['superadmin']`; only superadmin has `/admin/*` rights, never `impersonate`). 2FA (Better Auth `twoFactor`, TOTP) is mandatory: `resolvePlatformAccess` only grants a platform role when `twoFactorEnabled` is true; otherwise the principal gets `twoFactorRequired`. Soporte must never see full payment data: payment endpoints decide masking with `paymentVisibility(principal)`.
- `twoFactor` only intercepts `/sign-in/email`. `staffSessionAllowed` (`packages/auth/src/adapters/platform-staff.ts`) aborts any other session for staff with 2FA (Google, auto sign-in), so staff must sign in with email + password + code. A session whose user cannot be looked up (no endpoint context) is aborted for everyone. Keep it.
- Every `/api/auth/admin/*` call needs a staff session with 2FA (`adminEndpointAllowed`, same 403 for everyone else). Nobody changes their own role (`ownRoleChange`, 400 `CANNOT_CHANGE_OWN_ROLE`), so a superadmin cannot demote themselves (two superadmins demoting each other at the same moment can still leave none; `db:superadmin` restores one). A successful role change (`/admin/set-role`, or `/admin/update-user` with a `role`) signs the target out (`roleChangeTarget`: never on a refused call, or any staff member could sign anyone out), so a new role never rides on a session that skipped 2FA. Completing 2FA enrollment signs out every earlier session of that user (`enrolledUser`, a `user.update` database hook), since those sessions never passed the second factor. `/admin/update-user` and `/admin/create-user` reject `data.twoFactorEnabled` (`twoFactorFlagWrite`, 400 `TWO_FACTOR_FLAG_READ_ONLY`): Better Auth stores any `data` key there, so it would grant a role without TOTP or undo another superadmin's. Staff never keep a trusted device: after a successful `/two-factor/verify-*` (`staffVerifiedSecondFactor`) and after a role change, the user's `trust-device-*` verification rows are deleted, so "trust this device" never skips TOTP for staff.
- First superadmin: `pnpm --filter @saas/db db:superadmin <email>` (owner `DATABASE_URL`, verified account). Then sign in, enroll 2FA at `/admin` (web) and manage staff there.
- Platform routes live under `/api/platform/*` (plans and tenant plans, SA-07; tenant list, SA-01; tenant detail, SA-02; suspension, SA-03; module catalog and per-business modules, SA-14). Pending: payment routes and MCP access for staff (agents never get a platform role).

## Testing and conventions

- Lambda (`aws_lambda` preset) freezes the process once the response is sent: await every side effect (email, HTTP calls) before returning. `pnpm lint` rejects floating promises, `void promise` and async functions without `await`; do not disable those rules to make code pass.
- Write the failing test first and watch it fail for the right reason. Isolation bugs are easy to write and hard to see: add a regression test with every fix.
- Unit tests use `node --test` with `.ts` files (relative imports keep the `.ts` extension).
- e2e scripts run on macOS `/bin/bash` 3.2, which brace-expands a JSON body with commas inside `"$(post ... "{...,...}")"`: build the body or the response outside the quoted substitution (`R=$(post ...)`), and assert error codes, not only the status.
- Generated artifacts (code, comments, UI copy, docs) are in English. Conventional Commits.
- Work in small commits that keep tests and docs with the behavior. Do not push or open PRs without being asked.
- GitHub issues are the task list; comment progress on the issue, close it only when its criteria are met and the work is merged.

## Shipping with Claude Code

Type `/ship` in Claude Code (v2.1.330+, GitHub CLI 2.63+) to commit, push, open the PR, review it in the session, fix real findings and watch CI, conflicts and review comments. `/steward` only does the watching part, on a PR that already exists. Neither one ever merges. Both run in your session and count as regular Claude Code usage. No repo config is needed: `CLAUDE.md` imports this file so `/code-review` checks these rules. The pre-push hook still runs `pnpm check` and `pnpm test`.
GitHub-side Code Review (`REVIEW.md`), PR Steward and Claude Approvals (`.claude/approvals.yml`) are billed per use and need a Team/Enterprise admin to turn them on. They are not set up here.
