# Proposal

## Why

Rule 1 of `docs/historias-de-usuario-2.md` (§7, "Cálculo de slot") decides which times a client can book, and it sits at the root of the MVP critical path: atomic booking (T-03, #4), services (NA-06, #19) and the public availability view (CL-03, #48) all depend on it (issue #3, T-02). The §7 notes name availability, double booking and time zones as what fails most in this kind of product, so the calculation needs automated tests before any table, route or screen depends on it. The foundations it needs are already in place: tenant isolation (T-01) and the time-zone helpers `localToUtc` / `utcToLocal` (T-04).

## What Changes

- A pure availability engine in `@saas/core` that, given everything rule 1 talks about as input, returns the bookable slots of one service for each professional in a UTC range:
  - inside the location's opening hours and the professional's working hours (several blocks per day, NA-14), both in the location's local wall time and converted with its IANA zone (DST safe);
  - date exceptions for the location and the professional (holidays, vacations, a special schedule for one day, NA-15) replace the weekly hours of that date;
  - no overlap with blocks (NA-22), external calendar events (NA-46, passed in as busy intervals) or existing appointments, each appointment occupying its time plus its own buffers; cancelled, no-show and expired holds free their time;
  - the new appointment's buffers before and after (NA-06) must fit as well, but are not part of the slot the client sees;
  - when the service needs resources (NA-10), at least one resource of each required kind must be free for the whole occupied time;
  - minimum notice, maximum days ahead, slot interval, maximum appointments per professional per day and per client (NA-16).
- Unit tests for every condition, DST days included, and a performance test: one month for one professional in under 300 ms (p95).
- No database tables, API routes, MCP tools or UI. Those come with the stories that own the data (NA-06, NA-14, NA-15, NA-16, NA-22) and with CL-03, and they only feed this engine.

Out of scope: choosing a professional for "cualquier profesional disponible" (NA-18), holding or creating the appointment (rule 2, T-03), group classes and capacity (NA-09), add-ons and multi-service bookings (NA-08, CL-08), and reading external calendars (NA-46).

## Capabilities

### New Capabilities
- `scheduling/slot-availability`: which start times are offered for a service with a professional at a location: the working-time, exception, conflict, buffer, resource and booking-rule conditions of rule 1, how local schedules map to UTC slots, and the response-time target.

### Modified Capabilities
<!-- None: no existing spec covers scheduling. -->

## Impact

- Code: new `packages/core/src/domain/availability.ts` (+ tests), exported from `packages/core/src/index.ts`. Reuses `localToUtc` / `utcToLocal` and `AppointmentStatus` from core.
- No new dependencies, migrations, endpoints or config. `pnpm check:boundaries` is unaffected (core stays framework-free).
- Closes issue #3 (T-02) once merged. Unblocks #4 (T-03), #19 (NA-06) and #48 (CL-03).
