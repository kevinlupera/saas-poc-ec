# Proposal

## Why

NA-14 (issue #21, `docs/historias-de-usuario-2.md` §4): an admin needs to define each professional's weekly hours, with several blocks per day, to reflect split shifts. The slot engine and the booking already read `schedule_rule` and `professional_hours`, but nothing writes them, so no real business offers a single slot.

## What Changes

- An owner or admin sets the opening hours of the business and each professional's weekly hours, with several blocks per day.
- A professional's hours never leave the opening hours. Opening hours that would leave a professional outside are refused, naming who and on which days.
- Members read the hours: reception everyone's, a professional only their own.
- Every endpoint ships with OpenAPI docs and an MCP tool; the web panel gets an hours section.

Out of scope: exceptions and holidays, and warning about appointments left outside new hours (NA-15); changing the time zone (NA-03); blocked time (NA-22); several locations.

## Capabilities

### New Capabilities
- `business/schedule`: the weekly opening hours of a business and the weekly hours of its professionals.

## Impact

- `packages/core`: week validation, the containment rule, use cases, port. `packages/db`: schedule repository; the first-location step is shared with the team repository. No migration.
- `packages/shared`, `apps/api`: contracts, three routes and three MCP tools. `apps/web`: hours section in `/negocio`.
