# Tasks

Test first in every group: write the failing scenario in `packages/core/src/domain/availability.test.ts`, watch it fail for the right reason, then implement. Run with `pnpm --filter @saas/core test`.

## 1. Request shape and validation

- [x] 1.1 Add `packages/core/src/domain/availability.ts` with the request/slot types from design.md §2, `InvalidAvailabilityRequestError` and an `availableSlots` that validates and returns `[]`; export it from `packages/core/src/index.ts`. Verify `pnpm --filter @saas/core typecheck` passes.
- [x] 1.2 Reject invalid input (spec "Invalid input is rejected"): unknown zone, non-positive or fractional duration/interval, negative buffers/notice/caps, range end before start, weekly hours without 7 days, malformed `HH:MM` / `YYYY-MM-DD` (`25:00`, `2026-02-30`), a block whose start is not before its end (`24:00` end accepted), duplicate exception dates. Verify one test per case, each asserting `InvalidAvailabilityRequestError` (not `TypeError`/`RangeError`) and that it names the field, plus "Weekly hours missing a day", "Malformed time or date" and "Duplicate exception date".

## 2. Working time and grid

- [x] 2.1 Weekly hours of location ∩ professional, converted per local date with `localToUtc`, candidates stepped by the slot interval from each working window's start; slot end = start + duration. Verify the spec scenarios "Open day with one professional", "Split shift", "Professional hours wider than the location", "Closed weekday", "Slot interval", "Grid anchor with buffer before" and "Range edges" pass.
- [x] 2.2 Several professionals: slots per professional, sorted by start instant then professional id (ascending). Verify the "Several professionals" scenario and a test that the same input twice gives equal output.
- [x] 2.3 Date exceptions replace weekly hours for location and professional (`[]` = closed). Verify "Holiday closes the location", "Professional on vacation" and "Special schedule for one day".
- [x] 2.4 Daylight saving: verify "Spring-forward day" (e.g. `America/New_York` on 2026-03-08, 01:00-05:00 → six slots, no duplicates), a fall-back day test (2026-11-01, repeated hour gives distinct instants, none duplicated) and "Zone without daylight saving" (`America/Guayaquil`, fixed -05:00).

## 3. Occupation and buffers

- [x] 3.1 Merge the professional's busy intervals and occupying appointments widened by their buffers; drop cancelled, no_show and held-with-expired-hold; half-open overlap check with a binary search. Verify "Existing appointment with buffers", "Back-to-back appointments", "Cancelled appointment frees its time", "Expired hold frees its time" and "Block or external event".
- [x] 3.2 Requested service buffers occupy agenda time without moving the slot. Verify "Buffer before at opening time" and "Buffer after at closing time".
- [x] 3.3 Required resources: each unit evaluated with its own occupied intervals; each required kind needs one unit free over the full occupied interval. Pre-sort and merge each unit's busy once. Verify "One room free", "No resource free" and "No resource of the required kind exists" (empty list: no slots, no error).

## 4. Booking rules

- [x] 4.1 Effective window from `now`, minimum notice and maximum days ahead cut at the end of the local date; nothing before `now`; the last local date iterated is the one of `window.end - 1 ms`. Verify a test that a range ending at local midnight yields no slots on the next date, and "Minimum notice", "Maximum days ahead uses local end of day" and "Past times".
- [x] 4.2 Caps: per professional per local date (counted by appointment start date, occupying statuses only) and per client upcoming appointments, skipped without a client context. Verify "Daily cap per professional", "Cancelled appointments do not count toward the daily cap", "Cap per client" and "No client context".

## 5. Performance and integration

- [x] 5.1 Performance test (design.md §6): realistic month for one professional, warm-up then 50 runs, assert p95 < 300 ms. Verify it passes in `pnpm --filter @saas/core test` and print the measured p95 in the test name or log.
- [x] 5.2 Run `pnpm check` and `pnpm test` from the root and verify both pass (boundaries: core still imports no framework).
- [x] 5.3 Document rule 1 in AGENTS.md (one bullet under "Time" or a short "Availability" section: use `availableSlots` from core for every slot calculation, never recompute slots elsewhere) and verify `pnpm check` still passes.

## Workflow follow-up

- Comment progress on issue #3 (T-02); close it once the change is merged.
- Archive the change after review.
