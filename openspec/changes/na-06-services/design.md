# Design

## Context

`service` (`packages/db/src/scheduling-schema.ts`) is a business table with RLS and the suspension trigger, holding name, duration and buffers. It is written only by `copyTemplate` (`business-setup.ts`), which drops the samples' `priceCents`, and pruned by the type change (`business-onboarding.ts`), which deletes rows still matching a sample's name and duration with zero buffers. `availableSlots` already treats buffers as occupied time outside the slot, and booking stores `occupied_from`/`occupied_to` at booking time, so editing a service never moves existing appointments. Roles: `business:settings` is held by owner and admin; `agenda:own` by every member. Motivation: see proposal.md - Why.

## Goals / Non-Goals

**Goals:** one write path for services in core, the same validation for HTTP and MCP, a type change that is exact about untouched samples.

**Non-Goals:** a client-facing route (CL-01 will call the client view), per-professional prices (NA-07), a currency column (NA-03).

## Decisions

- **Columns on `service`** (one migration): `description text`, `category text`, `price_kind text` (`fixed`, `from`, `free`, null = not set), `price_cents integer`, `hidden boolean not null default false`, `archived_at timestamptz`, `from_template boolean not null default false`. Checks: price amount present exactly for `fixed`/`from`, amount ≥ 0, lengths as in the spec. Limits that Postgres checks (lengths, ranges) mirror core's validation so no write path skips them. Alternative: a price table or jsonb; rejected, one price per service until NA-07 variants.
- **Category as free text.** A `service_category` table would need its own CRUD and RLS for no rule that needs it yet. The panel can suggest existing values from the list it already has.
- **Untouched samples by marker, not comparison.** `copyTemplate` inserts samples with `from_template = true`; a `BEFORE UPDATE` trigger on `service` sets it false on any update. The type change deletes `from_template` rows. Alternative kept by NA-01: compare every editable column with the earlier version's samples; rejected because every new column (photo, NA-07 variants) must remember to join the comparison, which NA-01's design already flagged as the risk. The trigger makes every write path, present or future, clear it. An edit locks the organization row before the service's, the order the type change uses, so the two cannot deadlock. Backfill (with the suspension trigger off and before `service_touched` exists, or it would fail or undo itself): rows matching today's comparison (sample name and duration, zero buffers) get `true`.
- **Archive with `archived_at`**, restored by setting it null through the same edit. No DELETE route: appointments reference the service by FK, and a deleted service would erase what was booked.
- **Booking refuses archived services** in `loadContext` (`archived_at is null`), answering the existing "service not found" (404). Hidden services are not filtered there: every booking path today is staff, a key or an agent. The booking's insert reads the service again `FOR SHARE`, after the organization row, so one archived in between is refused the same way.
- **Permissions.** Create and edit require `business:settings` (owner, admin); list requires `agenda:own` or, for an API key holding only that scope, `agenda:all` or `business:settings`: whoever can book needs the services. Prices are what clients pay, not business revenue (`business:revenue`), so receptionists see them. No new action.
- **Client view in core.** `clientServices(services)` drops hidden and archived services and returns only name, description, category, duration and price. Like `presentPayment`, it is the only shape that may leave toward clients; CL-01 uses it. It is tested now so the acceptance criterion holds before the page exists.
- **Endpoints and tools.** `GET /api/tenants/{tenantId}/services` (`?archived=true` to include archived; tool `list_services`, read-only), `POST /api/tenants/{tenantId}/services` (tool `create_service`), `PATCH /api/tenants/{tenantId}/services/{serviceId}` (tool `update_service`, also archives and restores). Archiving is reversible and needs no extra confirmation. Errors: 400 with the field, 403 forbidden, 404 unknown or other tenant's service, 423 suspended. `business_profile` keeps returning active services, hidden ones marked `hidden` so an agent never offers them to a client.
- **Web.** A services section reachable from `/negocio`: list with archived filter, create and edit form; buttons hidden for members without `business:settings`, the API still decides.

## Risks / Trade-offs

- [Trigger clears the marker on any UPDATE, including one that changes nothing] → Accepted: such a service is kept on a type change, the safe side.
- [A sample the owner edited and then restored by hand is kept on a type change] → Accepted, same safe side.
- [Postgres and core both check lengths and ranges] → The migration's checks are the floor; core gives the field name. Tests cover both.
- [The free-text category gets near-duplicates ("Corte", "corte")] → Accepted until a catalog is needed; trimming only.

## Migration Plan

Apply the migration before deploying the API (new columns have defaults or are nullable; the old API keeps working). Rollback: deploy the previous API; the columns are ignored. The backfill only sets the marker, so rerunning the old type-change code stays correct.
