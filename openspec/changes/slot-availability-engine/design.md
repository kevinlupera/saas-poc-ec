# Design

## Context

See proposal.md (Why). What exists today and shapes the approach:

- `packages/core` is the hexagonal core: no framework imports, `node --test` with `.ts` files. Pure domain rules live in `src/domain` (`time.ts`, `appointment-status.ts`, `retry-policy.ts`), each with a sibling `*.test.ts`.
- `time.ts` (T-04) already converts between a location's local wall time and UTC: `localToUtc({ date, time }, zone)` (DST gap moves forward, overlap takes the later instant, same as Postgres `at time zone`), `utcToLocal(instant, zone)` (returns date, time and weekday), `isValidTimeZone`.
- `appointment-status.ts` (T-05) defines the eight statuses. `held` has no expiry column yet; rule 3 (timed holds) is not implemented.
- The database only has `location` (with `time_zone`) and `schedule_rule` (weekly location hours, local `time`, weekday 0 = Sunday). There are no professionals, services, exceptions, blocks, resources or booking rules yet.

## Goals / Non-Goals

**Goals:**
- One pure function that every future caller (public page, panel, MCP tool, atomic booking re-check) uses, so they never disagree on a slot.
- Input shaped like the data the upcoming stories will store, so wiring later is a read plus a call, not a rewrite.
- Every rule-1 condition covered by a unit test; month-per-professional under 300 ms p95.

**Non-Goals:**
- Persistence, repositories (ports) or HTTP/MCP exposure.
- Assigning "any professional" (NA-18): the engine returns per-professional slots; picking one is a policy on top.
- Holding or creating appointments (rule 2, T-03). The engine is also what T-03 re-runs inside its transaction, but the lock and constraint are T-03's.

## Decisions

### 1. A pure domain function, not a use case with ports
`availableSlots(request)` in `packages/core/src/domain/availability.ts`, exported from `src/index.ts`. The caller loads the data and passes it in; the function does no I/O and reads no clock (`now` is an input).
- Why: rule 1 is pure computation over data; deterministic input → output makes it trivially testable and lets T-03 re-run it inside a transaction with the rows it just locked.
- Alternative: a use case with `ScheduleRepository`/`AppointmentRepository` ports. Rejected for now: there is no table to implement the ports against, and the ports would be guessed. A thin use case can wrap the function when CL-03 adds the route.

### 2. Input shape
```ts
type LocalBlock = { start: string; end: string }            // 'HH:MM' (or 'HH:MM:SS', as Postgres `time` reads) local wall time, start < end
type WeeklyHours = readonly (readonly LocalBlock[])[]        // index 0 = Sunday ... 6 = Saturday
type DateException = { date: string; blocks: LocalBlock[] }  // 'YYYY-MM-DD'; [] = closed / absent all day
type Interval = { start: Date; end: Date }                   // UTC, half-open [start, end)

interface ExistingAppointment {
  start: Date; end: Date; status: AppointmentStatus
  bufferBeforeMin: number; bufferAfterMin: number            // of that appointment's service
  holdExpiresAt?: Date                                        // only meaningful for 'held'
}

interface AvailabilityRequest {
  timeZone: string                                            // location's IANA zone
  range: Interval                                             // slots must start inside it
  now: Date
  location: { hours: WeeklyHours; exceptions: DateException[] }
  service: {
    durationMin: number; bufferBeforeMin: number; bufferAfterMin: number
    requiredResources?: { kind: string; resources: { id: string; busy: Interval[] }[] }[]
  }
  professionals: {
    id: string; hours: WeeklyHours; exceptions: DateException[]
    busy: Interval[]                                          // blocks (NA-22) + external events (NA-46)
    appointments: ExistingAppointment[]
  }[]
  rules: { slotIntervalMin: number; minNoticeMin: number; maxDaysAhead: number; maxPerDay?: number; maxPerClient?: number }
  client?: { upcomingAppointments: number }
}

type Slot = { professionalId: string; start: Date; end: Date }
```
- Weekly hours mirror `schedule_rule` (weekday 0-6, local `time`), so the location's rows map directly; NA-14 will add the same shape per professional.
- Blocks and external events arrive as plain busy intervals: the engine never needs their details (the spec forbids revealing them), and NA-46 can add sources without touching the engine.
- Existing appointments carry status, buffers and hold expiry so the engine, not each caller, decides what occupies time (cancelled, no_show and expired holds do not). `completed` and the in-flight statuses occupy.
- Resource occupation (other appointments using a room) is expanded by the caller into each resource's `busy`, with buffers: resources have no working hours in this change.
- `maxPerDay` is per professional per local date (team decision, 2026-12-09): NA-16's "máximo de citas por día" does not say of what, and a per-business or per-service cap is not needed for the MVP.
- Defaults (e.g. a 15-minute interval) belong to NA-16's stored configuration, not to the engine: every rule is a required input except the optional caps.

### 3. Algorithm (per professional, per local date)
1. Validate the request before any conversion: zone, positive whole-minute duration and interval, non-negative buffers/notice/caps, `range.start < range.end`, every `hours` array with exactly 7 entries, every block `HH:MM` (or `HH:MM:SS`) with `00:00 <= start < end <= 24:00` (compared as minutes, not strings), every exception date a real `YYYY-MM-DD` and unique per location/professional. Throw `InvalidAvailabilityRequestError` naming the field. Without this, a missing weekday would crash with a `TypeError` and a malformed time would surface as `localToUtc`'s generic `RangeError`. An empty `resources` list for a required kind is valid (it just yields no slots).
2. Effective window: `max(range.start, now + minNotice)` to `min(range.end, L)`, where `L` is the end of the local date `utcToLocal(now).date + maxDaysAhead` (the instant after the last second of that date, i.e. its earliest following midnight: `localToUtc` of the next date's 00:00 would take the later pass where a zone falls back at midnight), so the limit is a whole local day, not a 24-hour multiple from `now`. `maxDaysAhead` is at most 365, so every date walked is a valid `Date`. Empty → `[]`. If a `client` is given and `client.upcomingAppointments >= maxPerClient` → `[]`; without `client` the per-client cap is skipped.
3. Sort and merge once, before the date loop: the professional's occupied intervals (`busy` plus each occupying appointment widened by its buffers) and each resource unit's `busy`.
4. For each local date from `utcToLocal(window.start).date` to `utcToLocal(new Date(window.end - 1 ms)).date` (the window is half-open, so an end at local midnight does not add a date):
   - Location blocks = the date's exception if any, else `hours[weekday]`; same for the professional. Convert each block to UTC with `localToUtc({ date, time }, zone)`, except that an edge inside a spring-forward gap is clamped to the transition instant and an ambiguous start takes its earlier pass, so a block covers exactly the wall-clock time it names.
   - Working windows = pairwise intersection of location and professional UTC blocks.
   - Daily cap: count the professional's occupying appointments (same rule as conflicts: every status except cancelled, no_show and expired holds) whose start falls on this local date; at the cap, skip the date.
   - For each working window, step candidate starts from the window start by `slotIntervalMin` in real (UTC) minutes. A rejected candidate never shifts the grid. A candidate is kept when `[start - bufferBefore, start + duration + bufferAfter)` lies inside the working window, does not overlap the merged occupied list, has a free resource of every required kind, and `window.start <= start < window.end`.
5. Concatenate per professional, sort by start then professional id.

- Grid anchored at each working window's start (intersection of location and professional blocks): slots line up with when the professional starts, and a buffer-before pushes the first slot to the next grid step (spec scenario "Buffer before at opening time").
- Stepping in UTC minutes means a spring-forward day naturally skips the missing hour and a fall-back day offers the repeated hour once per real instant; no instant is ever produced twice.
- Overlap check: the occupied list (and each resource unit's) is sorted and merged once, so each candidate is checked with a binary search, O(log occupied). A month (≈30 dates × 2 blocks × ~40 candidates, ~200 appointments) is a few thousand comparisons, far below the 300 ms budget, so no indexing structure is needed.

### 4. Interval semantics
Half-open `[start, end)`: touching intervals do not overlap, so back-to-back appointments are allowed (spec scenario). Instants are compared as epoch milliseconds; minutes are converted once.

### 5. Errors
`InvalidAvailabilityRequestError extends Error` in `availability.ts`, like `InvalidTransitionError` in `appointment-status.ts`. Callers map it to a 400 when a route exists. No partial results.

### 6. Performance test
A `node --test` case builds a realistic month (two blocks a day, two holidays, a weekly lunch block, ~200 appointments with buffers), runs the calculation 50 times after a warm-up, and asserts the p95 is under 300 ms. It runs with the rest of `pnpm test`, so a regression fails CI.

## Risks / Trade-offs

- [The input shape guesses what NA-06/NA-14/NA-15/NA-16/NA-22 will store] → it mirrors the existing `schedule_rule` columns and the story wording; if a story stores something richer, an adapter maps it to this input and the engine stays.
- [A fall-back day offers the repeated local hour twice (two real instants with the same wall time)] → correct by elapsed time, and spelled out in the spec's DST requirement; the UI shows the offset only if this ever matters (no DST in Ecuador).
- [Working windows that cross midnight (e.g. 22:00-02:00) are not representable] → the DB already forbids them (`start_time < end_time`); a night shift is two blocks on two dates.
- [p95 timing on a shared CI runner can be noisy] → the budget is ~100x the expected time; if it ever flakes, the fix is the code, not the threshold.
- [Daily cap counts by appointment start date] → an appointment crossing midnight counts on its start date; documented in the test.

## Migration Plan

None: new code only, no schema or API change. Rollback is reverting the commit.
