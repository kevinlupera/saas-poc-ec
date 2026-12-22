# Proposal

## Why

Rule 2 of `docs/historias-de-usuario-2.md` §7 says an appointment is created atomically: when two clients pick the same slot, exactly one gets it and the other is told "that time was just taken" with nearby alternatives (issue #4, T-03). The slot engine (T-02, #3) decides what is offered, but nothing yet stops two requests that both saw a slot as free from both booking it. Double booking is one of the three failures §7 names as most common in this kind of product, so it needs a database-level guarantee and an automated concurrency test before any booking screen (NA-20, CL-04) is built.

Today `appointment` has only a status and two instants: it does not say which professional, service or location it belongs to, so neither the engine nor the database can tell whether two appointments collide. There is also no way to create one.

## What Changes

- **Minimal catalog tables**, enough to book against real data: `professional` (belongs to a location, optionally linked to a member user), `professional_hours` (weekly blocks, local wall time) and `service` (duration and buffers). Everything else in NA-06, NA-14 and NA-16 (price, photos, categories, exceptions, per-service rules, management endpoints) stays out.
- **`appointment` gains** its location, professional and service, its occupied interval (the appointment plus the service buffers at booking time), the hold expiry, and who created it. A held appointment must have an expiry. **BREAKING** for local databases only: the new columns are `NOT NULL`, so a local database with leftover appointment rows must be reset (nothing is in production).
- **No double booking, enforced by Postgres**: an exclusion constraint (`btree_gist`) rejects two occupying appointments of the same professional whose occupied intervals overlap. Cancelled and no-show appointments never block. An expired hold that overlaps the new appointment is cancelled in the same transaction (rule 5: an expired hold is cancelled, not a no-show), with its history row.
- **Booking use case in core** (`makeBookAppointment`): loads the professional's schedule, existing appointments and the service, re-checks the requested start with `availableSlots`, inserts, and on a lost race answers `SlotTakenError` with up to three nearby alternative slots. A start the engine does not offer answers `SlotUnavailableError`, also with alternatives.
- **Endpoint and MCP tool**: `POST /api/tenants/{tenantId}/appointments` and the `book_appointment` tool, sharing one function in `server/utils/endpoints.ts`. `agenda:all` books for any professional of the tenant; `agenda:own` only for the professional linked to the caller.
- **Automated concurrency test** in `pnpm test:db`: many simultaneous bookings of the same slot through separate connections produce exactly one appointment.

## Capabilities

### New Capabilities
- `scheduling/appointment-booking`: creating an appointment for a professional and service at a start time, with the guarantee that no two occupying appointments of a professional overlap, and the answer (with alternatives) when the time is taken or not offered.

### Modified Capabilities
- None. `scheduling/slot-availability` (still an open change) is reused as is; `agents/mcp-server` already requires a tool per endpoint and in-process authorization.

## Impact

- `packages/db`: new migration `0005` (`btree_gist`, `professional`, `professional_hours`, `service`, appointment columns, exclusion constraint, RLS with `tenantRlsSql` for the new tables), schema, a booking repository with `withTenant`, test fixtures of `test/appointment.test.ts` updated for the new columns, new `test/booking.test.ts`.
- `packages/core`: `application/use-cases/book-appointment.ts`, a `BookingRepository` port, errors, tests with a fake repository.
- `apps/api`: `appointments.post.ts` route with OpenAPI meta, `mcp/tools/book-appointment.ts`, endpoint function, composition root wiring, MCP tool test.
- `packages/shared`: the request and response contract (zod) of the endpoint, for the web later.
- Dependencies: none new. `btree_gist` ships with Postgres (local `postgres:17`, Neon).
- Out of scope: client records and the per-client cap (no client table yet), holds with payment (rule 3, its expiry job), exceptions and blocks (NA-15, NA-22), per-service booking rules (NA-16: fixed defaults until then), resources (NA-10, F2), "any professional" (NA-18), rescheduling (NA-21), notifications on booking, and endpoints to manage professionals and services.
