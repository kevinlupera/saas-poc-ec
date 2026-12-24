# Design

## Context

The specs were written from issue #18 and `docs/historias-de-usuario-2.md` before reading the implementation. This document was written afterwards and records the decisions found in it (branch `feat/na-01-onboarding`). Motivation: see proposal.md - Why.

## Goals / Non-Goals

**Goals:** one creation path for owners and staff; a business configuration that belongs to the business; a type change that cannot race the first booking.

**Non-Goals:** editing the copied configuration, copying prices (the catalog has no price column), copying template modules or messages.

## Decisions

- **Copy, do not reference.** Terminology, fields and policies are copied into `business_profile` (one row per tenant, RLS, suspension trigger) and services into `service`. Reading the template version instead would need no table, but the business could never edit its values (NA-05, NA-16). Migration `0016` backfills businesses created by SA-05.
- **Shared setup.** `business-setup.ts` serves both self-service and assisted creation, so both start the same.
- **Free plan at registration.** A business without a plan has no limits, so registration assigns the free plan. The issue does not mention plans.
- **One self-registered business per owner.** The user row is locked, so simultaneous requests create one. The issue does not state this rule; it was confirmed on 2026-12-23. It stops an owner from collecting free businesses to avoid plan limits, and does not limit locations: branches are `location` rows inside one business.
- **"First booking" means any appointment row**, cancelled ones included. The change locks the organization row, which every booking locks FOR SHARE.
- **An untouched sample** is a service whose name, duration and zero buffers still equal the previous template's. The alternative, a marker column on `service`, is exact but needs every future edit path to clear it.

## Risks / Trade-offs

- [A service the owner creates identical to a sample is deleted on a type change] → Accepted: the values are the same, and no endpoint creates services yet.
- [NA-06 adds price, photo and visibility to `service`; a sample edited only there would still look untouched and be deleted] → NA-06 must extend the comparison or add a marker.
- [A booking that read a sample service just before the change removed it fails its foreign key] → The booking repository answers "service not found" (404).
- [An employee of another business who registers their own starts later sign-ins in the older one] → Accepted until there is a business picker.
- [`POST /api/auth/organization/create` still skips type, plan and the one-per-owner rule] → Documented in `AGENTS.md`; close before production.

## Migration Plan

Apply `0016` before deploying the API. Rollback: deploy the previous API; the new table is ignored by it.
