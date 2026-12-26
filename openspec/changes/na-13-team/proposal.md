# Proposal

## Why

NA-13 (issue #20, `docs/historias-de-usuario-2.md` §4): an owner needs to give their team access with a role, so they can delegate without losing control. The four roles and their permissions exist in core, but nobody can join a business: no invitation email is sent, there is no screen, and nothing links a member to the professional who takes appointments.

## What Changes

- An owner or admin invites a person by email with a role (`owner`, `admin`, `recepcion`, `profesional`), and can cancel the invitation or send it again. It lasts 7 days.
- The invited person signs in or signs up with that email and accepts through the link in the invitation email. `/negocio` tells them an invitation is waiting.
- An owner or admin sees the team, changes roles and removes members. Only an owner names, changes or removes an owner, and a business always keeps at least one.
- A member with the role `profesional` gets a professional record in the agenda, linked to their account. The plan's limit of professionals applies when they join, not when they are invited; the inviter is told when there is no place left.
- A business with no location gets a first one when its first professional joins, since every professional belongs to one.
- Removing a professional ends their access and takes them out of new bookings and out of the plan's count. Their record and appointments stay, and come back if they rejoin.
- `/negocio` shows the business's configuration only to those who manage it.
- **BREAKING** Better Auth's own endpoints for invitations and members stop answering, reads included: they skip these rules, and let any member list the team. Nothing in the repository calls them.

Out of scope: clients and their management by reception (no client records yet), the professional's agenda view (PR-01, #42), weekly hours (NA-14, #21), assigning services (NA-07, #25), an owner or admin who also takes appointments from the start (NA-02), choosing between several businesses at sign-in, leaving a business on one's own, declining an invitation.

### Issue #20 stays open

This change does not complete the issue's criteria:

1. *Reception manages agenda and clients but does not see revenue or settings*: partial. There are no client records or revenue figures yet. The configuration summary leaves reception's screen, but the API and its MCP tool still return the business's words, fields and policies to any member.
2. *The professional sees only their agenda*: partial. They can only book their own; the agenda view is PR-01 (#42).
3. *The number of professionals respects the plan*: complete.

## Capabilities

### New Capabilities
- `business/team`: who belongs to a business and with which role, how people are invited and join, and how members relate to the professionals of the agenda.

### Modified Capabilities
- None in `openspec/specs/`. `/negocio` comes from the unmerged change `na-01-onboarding`; what this change alters there is stated in the new spec.

## Impact

- `packages/core`: team rules, use cases and ports. `packages/db`: migration `0019` (`professional.archived_at`, plan limit counting active professionals only), team repository, booking and the staff tenant detail ignore archived professionals.
- `packages/auth`: invitation email; the closed Better Auth endpoints.
- `packages/shared`, `apps/api`: seven routes, each with its MCP tool.
- `apps/web`: team section and pending invitations in `/negocio`.
- `AGENTS.md`, CI: team rules and `e2e:team`.
