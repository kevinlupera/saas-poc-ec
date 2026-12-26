# Tasks

## 1. Core

- [x] 1.1 `validateService` (trim, lengths, duration 5-1440, buffers 0-240, price kind and amount rules) with failing tests first; verify `pnpm --filter @saas/core test` passes with a case per spec scenario of "Service input is validated" and "Price kinds"
- [x] 1.2 `clientServices` client view (drops hidden, archived and buffers); verify its unit test
- [x] 1.3 Service catalog port and use cases (list, create, update) authorizing with `authorizeAction` (`agenda:own` to list, `business:settings` to write), mapping not found and suspension; verify unit tests for forbidden, other tenant, unknown service and suspended

## 2. Database

- [x] 2.1 Migration: new `service` columns and checks, `from_template` with its `BEFORE UPDATE` trigger, backfill of untouched samples; verify `pnpm --filter @saas/db db:migrate` on a fresh and an existing database and `pnpm test:db` (RLS and suspension guards still pass)
- [x] 2.2 Service repository (list with archived filter, insert, update by id under `withTenant`, 23514 `tenant_suspended` → suspended); verify a `services.test.ts` in `pnpm test:db`, including another tenant's id reading as not found
- [x] 2.3 `copyTemplate` copies sample prices (`fixed` with amount, not set without) and marks samples `from_template`; the type change deletes `from_template` rows only; verify `business-onboarding.test.ts` covers an edited price, an archived sample and an untouched sample
- [x] 2.4 Booking `loadContext` ignores archived services; verify `booking.test.ts` gets "service not found" for an archived one and books a hidden one
- [x] 2.5 Replace the AGENTS.md note about extending the type-change comparison with the `from_template` rule and document services (columns, archive, hidden, client view); verify by reading it

## 3. API and agents

- [x] 3.1 Shared zod contracts for service, create and update requests; three routes with `defineRouteMeta` (every status: 400, 401, 403, 404, 423) and three MCP tools calling the same `endpoints.ts` functions, registered in `server/mcp/server.ts`; verify `pnpm check` (incl. `check:api`) and `mcp-tools.test.ts`
- [x] 3.2 Profile keeps listing active services only; verify the profile test
- [x] 3.3 `scripts/e2e-services.sh` (`pnpm e2e:services`): owner creates, edits, hides, archives and restores; receptionist lists but cannot create; archived service cannot be booked; add the command to AGENTS.md; verify it passes against the running API

## 4. Web

- [x] 4.1 Services section from `/negocio`: list with archived filter, create and edit form with price kind, buffers and hidden toggle, write buttons only with `business:settings`; verify a Playwright `services.spec.ts`

## Workflow follow-up

- Archive the change once the work is merged (after `na-01-onboarding`, whose spec it builds on).
