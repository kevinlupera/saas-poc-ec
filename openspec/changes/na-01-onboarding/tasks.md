# Tasks

Checked tasks were already implemented; each was verified on 2026-12-23 with the evidence named in it.

## 1. Core and database

- [x] 1.1 Registration, profile and type-change use cases with authorization; verified by `onboarding.test.ts` (`pnpm test`)
- [x] 1.2 `business_profile` with RLS, suspension trigger and backfill (migration `0016`); verified by `rls.test.ts` and `suspension.test.ts` (`pnpm test:db`)
- [x] 1.3 Atomic registration, one per owner under a race; verified by `business-onboarding.test.ts`
- [x] 1.4 Type change that keeps added and edited services and waits for a booking in flight; verified by `business-onboarding.test.ts`
- [x] 1.5 Assisted creation copies the same configuration; verified by `businesses.test.ts`
- [ ] 1.6 Add a test that publishing a new template version leaves an existing `business_profile` unchanged, and verify it passes in `pnpm test:db`
- [x] 1.7 Map `23503` on the service in the booking repository to "service not found"; verified by `booking.test.ts` and `book-appointment.test.ts`
- [x] 1.8 Activate the business in the calling session, and in sessions with none or a former one, also on `already_owner`; verified by `business-onboarding.test.ts`

## 2. API and agents

- [x] 2.1 Four endpoints with OpenAPI docs and MCP tools; verified by `pnpm check` and `mcp-tools.test.ts`
- [x] 2.2 The flow over HTTP up to the lock after the first booking; verified by `pnpm e2e:onboarding` (21 checks)
- [x] 2.3 Update the onboarding notes in `AGENTS.md`; verified by reading them

## 3. Web

- [x] 3.1 `/negocio` registers, shows and changes the type; verified by `business.spec.ts`
- [x] 3.2 Session and verification screens lead to `/negocio`; verified by reading `Session.client.vue` and `EmailRequest.client.vue`
- [ ] 3.3 Add an e2e assertion that the authenticated return, including after Google, links to `/negocio`, and verify it passes

## Workflow follow-up

- Archive the change once the work is merged.
