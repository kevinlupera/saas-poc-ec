# Tasks

Test first in every group: write the failing test, watch it fail for the right reason, then implement. Database tests need `docker compose up -d`, `pnpm --filter @saas/db db:migrate` and `db:app-role`, then `pnpm test:db`.

## 1. Schema and the database guarantee

- [x] 1.1 Add `professional`, `professional_hours` and `service` to `packages/db/src/scheduling-schema.ts`, and the new `appointment` columns and checks (design §2, §3, §6) to `appointment-schema.ts`. Run `pnpm --filter @saas/db db:generate` to produce `0005_*.sql`.
- [x] 1.2 Append to `0005` by hand: `CREATE EXTENSION IF NOT EXISTS btree_gist`, the `appointment_no_overlap` exclusion constraint (design §1) and `tenantRlsSql` for the three new tables. Verify the migration holds no `INSERT`/`UPDATE`/`DELETE` and applies on a reset local database.
- [x] 1.3 Update the fixtures of `packages/db/test/appointment.test.ts` (and any other test inserting appointments) for the new `NOT NULL` columns; verify `pnpm test:db` passes, including the RLS checks that every business table has `tenant_id` and an up-to-date policy.
- [x] 1.4 New `packages/db/test/booking.test.ts`: as `saas_app`, inserting two overlapping occupying appointments of one professional fails with `23P01`; touching intervals, other professionals, other tenants, and cancelled/no-show rows do not block; a held row without `hold_expires_at` is rejected.

## 2. Booking repository (db)

- [x] 2.1 `makeBookingRepository(db)` in `packages/db/src/booking-repository.ts`: `loadContext` (location zone and weekly hours, professional with `userId` and weekly hours, its appointments overlapping the window with buffers derived from `occupied_*`, the service) in one `withTenant` transaction; returns which target is missing. Export it from `packages/db/src/index.ts`. Verify with a `test:db` test against seeded rows, including that another tenant's professional reads as missing.
- [x] 2.2 `insert`: in one `withTenant` transaction, cancel overlapping expired holds with history rows (design §3), then insert; return `'taken'` on SQLSTATE `23P01` (on the error or its `cause`). Verify: an expired hold is cancelled with a `Hold expired` history row and the booking created; a live hold makes it `'taken'` and stays held.
- [x] 2.3 Concurrency test (issue #4 criterion): 20 bookings of the same slot through separate connections at once yield exactly one appointment; 20 bookings of staggered overlapping times yield no overlapping pair; two professionals at the same time both succeed.

## 3. Booking use case (core)

- [x] 3.1 `BookingRepository` port, `DEFAULT_BOOKING_RULES`, `SlotTakenError`, `SlotUnavailableError` (both with `alternatives`) and `BookingTargetNotFoundError`; export from `packages/core/src/index.ts`.
- [x] 3.2 `makeBookAppointment` (design §4) with tests on a fake repository: free slot → confirmed appointment with occupied time including buffers and `createdBy`; outside hours and off-grid → `SlotUnavailableError` with alternatives and no insert; insert `'taken'` → `SlotTakenError` with alternatives from a fresh load; unknown professional or service → not found; `onlyLinkedUserId` mismatch → `ForbiddenError`; the same `now` reaches the engine and the insert.
- [x] 3.3 Alternatives: the three nearest offered slots to the requested start (ties earlier first), excluding it, sorted by start, searched from the requested local date to seven days after; empty list when none. Verify the spec scenarios "Alternatives after losing a race", "Off the slot grid" and "Nothing nearby".

## 4. HTTP endpoint and MCP tool

- [x] 4.1 `packages/shared`: `BookAppointmentRequest`, `BookedAppointment`, `BookingConflict` zod schemas, exported from the index.
- [x] 4.2 `bookAppointment` in `apps/api/server/utils/endpoints.ts` with the authorization of design §5; core error mapping (400/404/409 with body) and an async `asHttp` in `utils/principal.ts`; container wiring of `makeBookAppointment` + `makeBookingRepository`.
- [x] 4.3 Route `api/tenants/[tenantId]/appointments.post.ts` with `defineRouteMeta` (`operationId: bookAppointment`, security, path param, request body, 201/400/401/403/404/409), explicit imports.
- [x] 4.4 Tool `book_appointment` with `route = 'POST /api/tenants/{tenantId}/appointments'`, registered in `mcp/server.ts`; `ToolContext.bookAppointment` injected in `routes/mcp.ts`. Tests in `apps/api/test/mcp-tools.test.ts` with a fake use case: success returns the same shape as the route; `slot_taken` returns `isError` with the alternatives; foreign tenant and missing permission read `Forbidden`; `agenda:own` for another professional reads `Forbidden`. Adjust the "every tool is read-only" test so only the read tools are.
- [x] 4.5 Verify `pnpm check` (boundaries, `check:api`, typecheck incl. `apps/web`, lint) and `pnpm test` pass.

## 5. End to end and docs

- [x] 5.1 Extend `scripts/e2e-tenant.sh` (or a new `e2e:booking`): seed a location, hours, professional and service as the owner role, book over HTTP twice for the same slot in parallel, expect one 201 and one 409 `slot_taken` with alternatives.
- [x] 5.2 AGENTS.md: under Multi-tenancy or Time, one bullet: appointments are created only through `makeBookAppointment` / the booking repository; `appointment_no_overlap` is the double-booking guarantee; expired holds are cancelled in the booking transaction. Verify `pnpm check` still passes.

## Workflow follow-up

- Comment progress on issue #4; close it once merged.
- Archive the change after review (and `slot-availability-engine`, still open).
