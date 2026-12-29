# Tasks

## 1. Core

- [x] 1.1 Team domain: `validateInvitation` (email trimmed and lowercased, known role) and `mayManageRole` (only an owner manages owners), with failing tests first; verify `pnpm --filter @saas/core test` covers "Invalid input" and "Only owners manage owners"
- [x] 1.2 Team ports and use cases (team, invite, cancel, change role, remove, my invitations, accept), refusing API keys and mapping every refusal to its error; verify unit tests for each role, another tenant, an API key with every scope, and the email result reaching the inviter

## 2. Database

- [x] 2.1 Migration `0019`: `professional.archived_at`, `plan_limit_check` counting active professionals, and the trigger on restore; verify on a fresh and an existing database, and a `plans.test.ts` case where archiving frees a place and restoring over the limit is refused
- [x] 2.2 Booking and the staff tenant detail ignore archived professionals, and `insert` checks the professional again under the organization lock; verify `booking.test.ts` answers not found for one, races a booking against a removal, and `tenant-admin.test.ts` counts active ones
- [x] 2.3 Team repository, invitations: invite, invite again, cancel, daily limits, list, all under the organization lock with the caller's membership read again; verify `team.test.ts` covers one live invitation per email in any case, an admin replacing an owner's, the 21st in 24 hours per business and per person across two, an invitation of another business, a caller removed meanwhile, expiry with a database session outside UTC, and suspension
- [x] 2.4 Team repository, joining: accept with the member, professional and first location in one transaction; verify `team.test.ts` covers the wrong or unverified email, suspension, an empty name, a plan without locations, two simultaneous acceptances, the last place taken by two people, a full plan leaving the invitation pending, and a returning professional
- [x] 2.5 Team repository, members: change role and remove, with the last-owner rule, archiving, the count of upcoming appointments, the invitations they can no longer make and the move of their sessions; verify `team.test.ts` races two owners demoting each other and covers each role change of the spec, a member of another business, a member of two, cancelled invitations and suspension
- [x] 2.6 Document team rules, archived professionals, the lock order and the gap of deleted users in `AGENTS.md`; verify by reading it against design.md

## 3. Identity

- [x] 3.1 Invitation email naming the business and the role, linking to `/negocio#invitacion=<id>`, with values escaped, a long business name cut and its result returned; verify a unit test of the text and of the three results, and that nothing logs the link
- [x] 3.2 Close every Better Auth `/organization/*` endpoint outside the allowlist; verify a test that `list-members`, `get-full-organization`, `invite-member`, `remove-member` and `leave` answer 404 to an owner and a receptionist, and that `pnpm e2e:tenant`, `e2e:onboarding` and `e2e:platform` still pass

## 4. API and agents

- [x] 4.1 Shared contracts, seven routes with `defineRouteMeta` and every status, and their seven tools with the confirmations of design.md; verify `pnpm check`, and `mcp-tools.test.ts` including that `my_invitations` returns no id
- [x] 4.2 `scripts/e2e-team.sh` (`pnpm e2e:team`, also in CI and `AGENTS.md`): invite, read the email, sign up with it, accept with its link and not without it, permissions of each role, plan limit, removal ending access, suspension, closed endpoints; verify it passes against the running API

## 5. Web

- [x] 5.1 Notice of pending invitations in `/negocio`, for a person with or without a business, acceptance from the email's link, and a way to sign up when signed out that says to open the link again; verify a Playwright `team.spec.ts`
- [x] 5.2 Team section: members, invitations, places left, invite, change role, and removal with a confirmation that gives upcoming appointments and the API key notice; verify `team.spec.ts`
- [x] 5.3 Configuration summary only for owner and admin; verify `business.spec.ts` with the role reception

## Workflow follow-up

- Leave issue #20 open, with a comment on what its criteria still lack (proposal.md).
- Archive the change once the work is merged, after `na-01-onboarding` and `na-06-services`.
