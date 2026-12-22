# Design

## Context

- `appointment` (migration 0001) has `tenant_id`, `status`, `starts_at`, `ends_at`, `created_at` and an append-only history (`appointment_status_change`). Status changes go only through `makeTransitionAppointment` / `makeAppointmentRepository.applyTransition` (conditional update plus history row in one `withTenant` transaction).
- `location` and `schedule_rule` (location weekly hours, local `time`) exist (migration 0002). There are no professional or service tables.
- `availableSlots` (core, T-02) is the only slot calculation; AGENTS.md requires the booking re-check to call it. It is pure: the caller loads the data and passes `now`.
- Every business table has `tenant_id`, forced RLS through `tenantRlsSql`, tenant-scoped foreign keys `(tenant_id, x_id)`, and is touched only through `withTenant`. The app connects as `saas_app` (RLS applies); migrations run as the owner.
- API contract: every route has OpenAPI meta and an MCP tool that calls the same function in `server/utils/endpoints.ts`; `pnpm check:api` enforces it. Tools map auth errors with `guarded`.
- Agents (`kind: 'agent'`) carry the user id as `principal.id`; API keys carry the key id and no user.
- Nothing is in production; local databases are disposable.

## Goals / Non-Goals

**Goals:**
- The database itself refuses overlapping occupying appointments of one professional, whatever code path writes them (this endpoint now; NA-20, NA-21, CL-04 later).
- One booking use case in core, shared by the HTTP route and the MCP tool, that re-checks with `availableSlots` and turns a lost race into "taken" with alternatives.
- A concurrency test against real Postgres that fails if the guarantee breaks.
- Just enough catalog (professional, weekly hours, service) for the re-check to use real data.

**Non-Goals:**
- Clients, the per-client cap, guest booking (CL-04), holds created by a payment flow and the job that expires them (rule 3), exceptions and blocks (NA-15, NA-22), per-service rules (NA-16), resources (NA-10), "any professional" (NA-18), rescheduling (NA-21), booking notifications, plan limits (rule 7), and CRUD endpoints for professionals and services.
- Changing `localToUtc`, `availableSlots` or the status transition rules.

## Decisions

### 1. Exclusion constraint, not a lock
`EXCLUDE USING gist (tenant_id WITH =, professional_id WITH =, tstzrange(occupied_from, occupied_to, '[)') WITH &&) WHERE (status NOT IN ('cancelled', 'no_show'))`, named `appointment_no_overlap`, with `CREATE EXTENSION IF NOT EXISTS btree_gist` (needed for `=` on `text`/`uuid` in a GiST index).
- Why: it holds for every writer and every isolation level, and a concurrent insert simply waits for the first transaction and then fails with SQLSTATE `23P01`. A `SELECT ... FOR UPDATE` or advisory lock only protects the code paths that remember to take it.
- Half-open `[)` ranges match the engine: back-to-back appointments do not collide.
- `tenant_id` in the constraint: constraint checks ignore RLS, so without it the index would compare rows across tenants (professional ids are random UUIDs, but the key stays tenant-scoped like the foreign keys).
- Drizzle cannot express it: it is written by hand at the end of the generated migration, like the RLS SQL.

### 2. Occupied interval stored, not computed
New columns `occupied_from` / `occupied_to` (`timestamptz not null`), written by the booking adapter as `starts_at - buffer_before` / `ends_at + buffer_after` of the service at booking time, with `CHECK (occupied_from <= starts_at AND ends_at <= occupied_to)`.
- Why: `timestamptz ± interval` is `STABLE` (it depends on the session time zone for day/month units), so Postgres rejects it in a generated column or an index expression. `tstzrange(a, b)` of two columns is immutable.
- The appointment keeps its own buffers: changing the service later does not move existing occupation. Buffers are recovered as `starts_at - occupied_from` and `occupied_to - ends_at` when loading `ExistingAppointment` for the engine.

### 3. Expired holds are cancelled inside the booking transaction
The constraint cannot read `now()`, so an expired hold still blocks. In the same `withTenant` transaction, before the insert: `UPDATE appointment SET status = 'cancelled' WHERE professional_id = $p AND status = 'held' AND hold_expires_at <= $now AND tstzrange(occupied_from, occupied_to, '[)') && tstzrange($from, $to, '[)') RETURNING id, ...`, then one history row per cancelled hold (`from 'held'`, `to 'cancelled'`, actor `system:booking`, reason `Hold expired`).
- Rule 5: an expired hold is cancelled, not a no-show. `held -> cancelled` is a valid transition.
- Two concurrent bookings over the same expired hold: the second waits on the row lock, re-evaluates `status = 'held'`, updates nothing; then the inserts race on the constraint as usual.
- `CHECK (status <> 'held' OR hold_expires_at IS NOT NULL)`: a hold always expires (closes the "hold without expiry blocks forever" gap the T-02 review raised).
- `$now` is the use case's `now`, the same instant given to `availableSlots`, so the re-check and the cancellation agree.

### 4. Booking use case (core)
`makeBookAppointment({ bookings: BookingRepository, now? })(input)` in `application/use-cases/book-appointment.ts`, input `{ tenantId, professionalId, serviceId, startsAt, actorId, onlyLinkedUserId? }`:
1. `bookings.loadContext(tenantId, professionalId, serviceId, { from: startsAt - 2 days, to: startsAt + 9 days })` returns the location (`timeZone`, weekly `hours`), the professional (`userId`, weekly `hours`, appointments overlapping the window as `ExistingAppointment`) and the service (duration, buffers), or which of professional/service is missing → `BookingTargetNotFoundError`.
2. If `onlyLinkedUserId` is set and differs from `professional.userId` → `ForbiddenError` (same as any denial).
3. `availableSlots` for that professional with `range` = start of the requested local date to the end of the local date seven days later, `rules` = `DEFAULT_BOOKING_RULES` (`slotIntervalMin: 15, minNoticeMin: 0, maxDaysAhead: 60`, exported from core, replaced by NA-16), no exceptions, no busy blocks, no resources, no client.
4. Requested start not among the slots → if it is offered when the professional's appointments are ignored, another appointment holds it → `SlotTakenError(alternatives)` (a racing booking that re-checks after the winner committed reads the same as one that loses on the insert); otherwise `SlotUnavailableError(alternatives)`.
5. `bookings.insert(...)` (decision 3) returns the appointment, or `'taken'` on `23P01` → load again, recompute, `SlotTakenError(alternatives)`.
- Alternatives: the three slots nearest to the requested start by absolute distance (ties: earlier first), excluding it, then sorted by start.
- Status `confirmed`: this is staff (and agent) booking; the public flow decides its own initial status later. Creation writes `created_by` and `created_at`, no history row (history records changes).
- Errors live in core (`application/errors.ts` or the use case file) so both adapters map them.

### 5. Authorization in the endpoint function
`bookAppointment(book, principal, tenantId, body)` in `server/utils/endpoints.ts`: `authorizeAction(principal, 'agenda:all', tenantId)`; if that throws `ForbiddenError`, `authorizeAction(principal, 'agenda:own', tenantId)` (rethrows for a foreign tenant or no permission) and passes `onlyLinkedUserId: principal.id`. An API key with only `agenda:own` never matches a user id, so it is forbidden. `actorId` is `principal.id`.

### 6. Tables (migration `0005`)
- `professional`: `id uuid pk`, `tenant_id`, `location_id` (FK `(tenant_id, location_id) -> location`), `name`, `user_id text null` (FK `user(id) ON DELETE SET NULL`), `created_at`; `unique (tenant_id, id)`.
- `professional_hours`: `id`, `tenant_id`, `professional_id` (FK `(tenant_id, professional_id) -> professional` cascade), `weekday smallint 0-6`, `start_time time`, `end_time time`, `start < end`. Same shape as `schedule_rule`.
- `service`: `id`, `tenant_id`, `name`, `duration_min int > 0`, `buffer_before_min int >= 0 default 0`, `buffer_after_min int >= 0 default 0`, `created_at`; `unique (tenant_id, id)`.
- `appointment` adds `location_id`, `professional_id`, `service_id` (`not null`, tenant-scoped FKs, no cascade), `occupied_from`, `occupied_to`, `hold_expires_at`, `created_by text not null`, the checks of decisions 2 and 3 and the exclusion constraint.
- `tenantRlsSql` for the three new tables. No `INSERT`/`UPDATE`/`DELETE` in the migration.
- Weekly hours load as `WeeklyHours` (7 arrays by weekday); a day without rows is closed.

### 7. HTTP and MCP
- Contract in `packages/shared`: `BookAppointmentRequest` (`professionalId: uuid`, `serviceId: uuid`, `startsAt: ISO datetime with offset`), `BookedAppointment`, `BookingConflict` (`code: 'slot_taken' | 'slot_unavailable'`, `message`, `alternatives: { startsAt, endsAt }[]`).
- Route `api/tenants/[tenantId]/appointments.post.ts`, `operationId: bookAppointment`: 201 with the appointment; 400 invalid body; 401; 403; 404 `Not found` (professional or service, one message); 409 with `BookingConflict` (`slot_taken` message "That time was just taken"). Core errors map in `utils/principal.ts` next to the 401/403 mapping (400 and 404), with an async variant of `asHttp`; the route itself answers the 409, because `createError` would nest the `BookingConflict` body under `data`.
- Tool `book_appointment` (`mcp/tools/book-appointment.ts`, `route = 'POST /api/tenants/{tenantId}/appointments'`), `tenantId` optional (defaults to the token tenant), `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`. Not destructive and mints no credential, so no confirmation step. Conflicts return `isError` with the `BookingConflict` JSON so the agent can offer the alternatives; not-found returns `Not found`; auth errors go through `guarded`.
- `ToolContext` gains `bookAppointment` (the core use case), injected in `routes/mcp.ts` from the container, so tool tests pass a fake.

## Risks / Trade-offs

- **Leftover local rows** → the `NOT NULL` columns make the migration fail on a local database with appointments. Mitigation: nothing is in production; document "reset the local database" in the PR. No backfill (migrations carry no data changes).
- **Hand-written constraint drifts from the Drizzle snapshot** → `drizzle-kit generate` will not know about it. Mitigation: same practice as RLS; a `pnpm test:db` test asserts the constraint exists and rejects an overlap.
- **Re-check and constraint can disagree on edge cases** (e.g. a row written by a future path with wrong `occupied_*`) → the constraint still wins, the caller gets `slot_taken`. The check `occupied_from <= starts_at` limits bad data.
- **Fixed default rules** (15-minute grid, no notice, 60 days) are a stand-in until NA-16; staff cannot book off-grid times yet (NA-20 asks to skip notice rules with permission: later).
- **Professional without a user** can only be booked with `agenda:all`.
- **`23P01` detection** depends on the driver surfacing `code` (on the error or its `cause` with Drizzle); the concurrency test covers it.
