# Design

## Context

Better Auth's organization plugin owns `member` and `invitation` and ships endpoints for both, already limited to owner and admin by `auth.ts`. No invitation email is configured, so they are unused, but they answer today. Role and membership are read again on every request and tool call (`betterAuthIdentity`, `mcpPrincipal`), so a change takes effect at once. `professional.user_id` links a member to an agenda and booking with `agenda:own` relies on it, but nothing sets it. `professional.location_id` is required and registering a business creates no location. `plan_limit_check` counts every `professional` row on insert. Motivation: see proposal.md - Why.

## Goals / Non-Goals

**Goals:** membership, professional record and plan limit change in one transaction; one write path for the team; the last-owner rule holds under concurrency.

**Non-Goals:** custom roles, several roles per member, an audit of team changes, moving a professional between locations.

## Decisions

- **Own use cases over Better Auth's tables, not its endpoints.** Accepting has to create the member, the professional and maybe the location together. Better Auth's hooks run outside such a transaction, so a full plan would leave a member without an agenda. Its last-owner check also counts and then writes without a lock, so two owners demoting each other leave none. As in NA-01 (`makeBusinessOnboarding`), a db adapter writes `member` and `invitation` directly. Alternative: the plugin's endpoints plus `organizationHooks`; rejected for both reasons.
- **Close the plugin's endpoints.** The `before` hook answers 404 for every `/organization/*` path except an allowlist: `create`, `set-active`, `get-active-member` (used by `betterAuthIdentity`), `list`, `check-slug`, `update` and `delete`, which stay as they are. None of those returns another member. The rest includes reads such as `list-members` and `get-full-organization`, which ask only for membership and give names and emails. An allowlist, so an upgrade cannot open a new way in.
- **One lock.** Every team write takes the organization row `FOR NO KEY UPDATE`, the lock a suspension and a type change take. That serializes the last-owner rule, the single pending invitation, the daily limit of the business and the creation of the first location. Every write also reads, under the lock, whether the business is suspended (no trigger guards `member` or `invitation`) and the caller's own membership. It comes before any lock on `professional`, the order AGENTS.md requires for `service`. Inviting locks the inviter's `user` row first (`FOR NO KEY UPDATE`), then the organization, so the personal limit holds across businesses.
- **Every query names the business.** `member` and `invitation` have no RLS, so each lookup and write filters by `organization_id` as well as id; a foreign id reads as not found.
- **`professional.archived_at`** (migration `0019`), like `service.archived_at`. Removing a member archives the record and keeps `user_id`, so rejoining restores it. Booking's `loadContext` and the staff tenant detail's count ignore archived rows. The booking's `insert` runs in a later transaction, so it first takes the organization row `FOR SHARE`, before its advisory lock, and checks the professional again: a booking either precedes the removal and is counted, or is refused. `plan_limit_check` counts active professionals only, and a second trigger runs it when `archived_at` goes back to null, so restoring cannot exceed the limit. Alternative: delete the row; impossible with appointments. Alternative: only unlink it; it would stay bookable and keep using a place.
- **Role and agenda.** Becoming `profesional` creates or restores the record. Becoming `recepcion`, or leaving the business, archives it. Becoming `admin` or `owner` leaves it alone: in small businesses they often attend too, and archiving would silently stop their bookings.
- **First location.** Created when a professional needs one and there is none: named "Principal", default time zone. The plan's limit of locations still applies and answers the same 402. A professional with an empty name (sign-up allows one, the table does not) takes the part of the email before the `@`.
- **Accepting needs the emailed link and the verified email.** Matching the email alone is not enough: someone can sign up with Ana's address and their own password, and once Ana clicks the verification email, sign in and accept. The secret is the invitation's id, a random UUID, so no new column. It travels in the email as `/negocio#invitacion=<id>` (a fragment never reaches a server) and in the body when accepting, since paths are logged. `my_invitations` never returns it; `list_team` does, to cancel, only to someone who may cancel that invitation (null otherwise), and it is useless there without the invited email's account. Cancelling carries it in the path, which is logged: after a cancellation it is dead, and after a refused one it still needs that account. After signing up, the person opens the link again: the web carries no return URL through verification. Alternative: listing and accepting without the link, more convenient; rejected for the case above.
- **Rights end with the person.** Removing or demoting a member cancels the pending invitations they could no longer make, or a removed admin could return through one sent to another address of theirs.
- **Sent at once, not queued.** As in SA-05, the inviter waits and learns the result (`sent`, `failed`, `uncertain`), within the 20 s request limit, after the transaction commits. The notification queue has no scheduled worker yet, so a queued invitation would never leave. Sending again is inviting again.
- **Inviting again cancels the pending row and inserts a new one**, so the 24-hour limits are counts of rows by `created_at`, per business and per `inviter_id`. Replacing requires the right to manage the pending invitation's role too. Both timestamp columns have no time zone: they are written and compared with JS dates, never with SQL `now()`.
- **Permissions.** Everything on a business's team requires `members:invite` (owner, admin). API keys are refused, also to read: a key with only that scope could otherwise make its holder an admin, and an invitation needs a person as inviter. Rules about owners live in core (`mayManageRole`), and are checked again against the row read under the lock.
- **Endpoints and tools.**

| Route | Tool |
|---|---|
| `GET /api/tenants/{tenantId}/team` | `list_team` (read-only) |
| `POST /api/tenants/{tenantId}/invitations` | `invite_member` (confirm) |
| `DELETE /api/tenants/{tenantId}/invitations/{invitationId}` | `cancel_invitation` |
| `PATCH /api/tenants/{tenantId}/members/{memberId}` | `change_member_role` (confirm) |
| `DELETE /api/tenants/{tenantId}/members/{memberId}` | `remove_member` (confirm, destructive) |
| `GET /api/invitations` | `my_invitations` (read-only) |
| `POST /api/invitations/acceptance` (id in the body) | `accept_invitation` (confirm) |

  Refusals: 400 with the field; 402 `plan_limit_reached`; 403; 404; 409 `already_member` or `last_owner`; 423 `tenant_suspended`; 429 `too_many_invitations`. `list_team` returns members, pending invitations and professional places used and allowed.
- **Sessions.** Accepting reuses NA-01's `activate`. Removing moves the member's sessions in that business to their oldest remaining membership, the order of `findFirstTenantId`, or to none; clearing them always would show someone with another job the form to register a business.
- **Web.** A team section in `/negocio`, next to Services, and a notice of the caller's invitations above everything else, with the button to accept only when the page was opened from the email. The configuration summary shows only to owner and admin; the profile endpoint still answers any member, because every screen needs the business's words.

## Risks / Trade-offs

- [If Ana accepts with an account someone else signed up with her address, that person still knows its password] → Accepted for now. Closing it means making her set a new password from her own mailbox; it affects every sign-up, not only invitations, and is worth deciding before production.
- [`/organization/create` stays open, so anyone can make a business with any name and invite from it] → The limit per person bounds the emails, and the business's name is cut to 80 characters in them. Closing it is already listed in AGENTS.md as due before production.
- [Deleting a user from platform administration unlinks their professional, which stays active with no member to remove, and can take the last owner] → Known gap, written in AGENTS.md; staff fix it by hand.
- [An invited co-owner counts as an owner, so they cannot register a business of their own; an owner who gives the role away can register another] → Intended: the rule is one owned business per person, and staff create further ones.
- [A new professional has no weekly hours, so no slots, until NA-14 (#21)] → The team section says so next to them.
- [A removed admin may have copied an API key, which belongs to the business and keeps working] → The removal dialog tells the owner to review keys when an owner or admin leaves.
- [Upcoming appointments of a removed professional stay with nobody to attend them] → The answer and the screen give the number; moving them is NA-15.
- [A removed professional's own booking page data could still offer them] → Nothing client-facing exists; CL-01 and CL-02 must leave archived professionals out, stated in AGENTS.md.
- [Someone in several businesses starts later sign-ins in the oldest one] → Known gap since NA-01; there is no picker yet.
- [Writing Better Auth's tables directly ties us to its schema] → Already so in NA-01; the schema is generated in this repository and the tests run against it.
- [An owner invites a wrong address as admin] → The person must accept with that verified email, and the invitation can be cancelled.

## Migration Plan

Apply `0019` before deploying the API: the new column is nullable and every existing professional stays active. Rollback: the previous API ignores the column, so professionals archived meanwhile become bookable again; list them first with `archived_at is not null`.
