# Proposal

## Why

NA-06 (issue #19, `docs/historias-de-usuario-2.md` §4): an admin needs to create the services the business sells, with their real duration, price and buffers, so that the slots the engine offers match how the business works. Today `service` only holds a name, a duration and buffers, it is filled only from a template's samples (NA-01), and nobody can create, edit or retire a service; the template's sample prices are dropped because there is no column for them.

## What Changes

- A business admin can create, list and edit services with name, description, category, duration, price and buffers before and after.
- Price is one of three kinds: fixed, "from" (a starting price) or free; a service may also have no price yet (a template sample without one). Amounts are in the business's currency, USD until NA-03.
- A service can be **hidden**: staff and agents can still book it, but it is never offered to clients.
- A service is **archived** instead of deleted: it is no longer bookable or listed by default, its past appointments keep it, and it can be restored.
- Buffers keep occupying agenda time and are never part of what a client sees (slot and appointment times, client-facing service data).
- Template samples are copied with their price, and a type change (NA-01) removes only samples nobody has edited, whatever field was edited.
- Every new endpoint ships with OpenAPI docs and an MCP tool, as the API contract requires; the web panel gets a services page.

Out of scope: photos (no upload pipeline yet; SA-17 storage has no send path), per-professional assignment and variants (NA-07), add-ons (NA-08), group services (NA-09), required resources (NA-10), virtual services (NA-12), per-service booking rules (NA-16), a category catalog, the public booking page (CL-01).

## Capabilities

### New Capabilities
- `business/service-catalog`: the services a business offers, their duration, price, buffers, visibility and archiving, and how they are managed.

### Modified Capabilities
- None in `openspec/specs/`. The type-change rule of `business/onboarding` (an unmerged change, `na-01-onboarding`) is restated in this change's spec as the catalog's own requirement, so the two stay consistent once both are archived.

## Impact

- `packages/core`: service validation and client view, use cases with authorization, port. `packages/db`: migration adding the new columns, the sample marker and its backfill; service repository; sample copy and type change in `business-setup.ts` / `business-onboarding.ts`; booking refuses archived services.
- `packages/shared`: service request and response contracts.
- `apps/api`: three routes and three MCP tools, container wiring; `business_profile` keeps listing active services.
- `apps/web`: services page in the business panel.
- `AGENTS.md`: the note about extending the type-change comparison is replaced by the marker rule.
