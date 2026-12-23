# Notification delivery: what we guarantee

**Guarantee.** Every queued notification is attempted until it is `sent` or it runs out of attempts
(`DEFAULT_RETRY_POLICY`: 6 attempts, about 31 minutes). Through Resend, a notification produces **at most
one email**: every attempt sends the same `Idempotency-Key` (`notification/<tenantId>/<id>`) and Resend drops
repeats for 24 hours.

**Decision (2026-12-01): no SMTP fallback.** `createNotifications` takes the API mail config and builds one
sender: Resend when configured (always in production), SMTP (Mailpit) only for local development. A Resend
outage is retried on Resend with backoff instead. A fallback chain would break the guarantee, because SMTP
has no idempotency (D7). The worker in core still supports a chain; D6 and D7 describe what it would do.

**Update (SA-17): global providers.** Staff can configure the email providers in the console (`platform_provider`).
When any is enabled, `createNotifications` uses the enabled ones in their order instead of the API mail config, read at
the start of each run. Enabling a second provider is an explicit opt-in to a fallback: it is used only when the first
fails clearly (never after `DeliveryUncertainError`), which brings back D6 for that chain. With the pinning below it
does not send a message twice: where a send may have gone out through a provider that cannot tell a repeat (SMTP),
the message ends `failed` (not confirmed) instead. SMTP has no idempotency key, so an uncertain SMTP delivery is not retried at all: the message ends `failed`
(not confirmed) rather than risk a second copy, also with SMTP as the only provider. SMTP counts as uncertain only when the connection drops or times out after the
server took the message (a 2xx or 3xx answer to DATA, `smtpMayHaveDelivered`); a server refusal or any failure before that is a
clear failure. An uncertain delivery pins the message to that provider (`notification.pinned_provider`, the
provider's `<kind>:<id>:<credentials version>` name): later attempts go to it alone, even if staff reorder or turn
off providers meanwhile, as turned-off providers and the mail config stay on standby for messages pinned to them.
Changing a provider's credentials or server settings (not the sender address) changes its version, so pinned
messages never go to the new account or server: like a provider whose credentials cannot be read, it gets no substitute, and the message fails after its
retries rather than arrive twice. The worker also notes the provider it is about to try (`notification.sending_provider`, cleared when the attempt is
recorded): if the worker dies mid-send, the next claim pins the message to that provider, so a crash never moves a
message to another one either. Messages already being retried when this shipped were pinned to the provider of
their latest attempt that may have delivered (anything but a Resend 4xx other than 409), and messages whose worker
had died mid-attempt (lease run out) were marked as sending through their last provider, or Resend on a first attempt. The server's own mail config is pinned by name only (`resend` or `smtp`):
while messages are pinned to it, change `NITRO_RESEND_API_KEY` only to a key of the same Resend account. When the
provider list cannot be read, the run sends nothing and the queue waits for the next one. With one provider enabled, or none, the guarantee above holds.

`failed` means "not confirmed", not "not delivered": when the last attempt ends uncertain, the email may have
gone out (D9). The delivery log (`notification_delivery`) records every provider try, so an operator can tell.

## Send path

One worker run, per message: `claimDue` (commit: `processing`, `attempts + 1`, lease) → `renewLease` →
provider send(s) → `recordAttempt` (commit: delivery rows + new status, only if this attempt still holds the
message). A worker can die (Lambda timeout, crash) between any two steps; the lease then expires and another
run reclaims the message as the next attempt.

| # | Where it fails | What happens | Emails | Test |
|---|---|---|---|---|
| D1 | Dies after the claim, before any send | Lease expires, next attempt sends | 1 | `test-db` D1 |
| D2 | Dies while the Resend request is in flight; Resend sent it | Next attempt, same key: Resend replays (`idempotent-replayed: true`) | 1 | `test-db` D2 |
| D3 | Next attempt starts while the first request is still running at Resend | `409 concurrent_idempotent_requests` → `DeliveryUncertainError`: no fallback, retried later, then replayed | 1 | `test-db` D3 |
| D4 | Dies after Resend accepted, before `recordAttempt` | Same as D2 | 1 | `test-db` D4 |
| D5 | Resend does not answer in 30 s (it may have sent) | `DeliveryUncertainError`: retried on Resend with the same key, never on SMTP | 1 | `test-db` D5 |
| D6 | Resend fails clearly (4xx other than 409, or it cannot be reached); a 5xx or a connection lost once the request went out is uncertain, like D5 | Production: retried on Resend with backoff (`test-db` wiring). With a fallback chain: SMTP in the same attempt | 1 | `test-db` wiring, D6 |
| D7 | Dies after SMTP accepted, before `recordAttempt` | The next attempt is pinned to that SMTP provider (`sending_provider`); SMTP cannot tell a repeat, so the message ends `failed` (not confirmed) instead of being sent again | 1 | `test-db` D7 |
| D8 | A provider hangs longer than the lease (5 min) | Another run reclaims and sends while the first may still deliver. Bounded: Resend times out at 30 s, SMTP at 30 s per connect, greeting and idle socket, and a global SMTP provider's whole send at 90 s | 1 | `test` smtp timeout |
| D9 | The last allowed attempt ends uncertain (D3/D5, or the worker dies in flight) | Message ends `failed`; the log shows the uncertain error | 0 or 1 | `test-db` D9 |
| D10 | Two runs overlap, or a batch outlives its lease | `SKIP LOCKED` claims + `renewLease` right before each send: only the attempt that holds the message sends | 1 | `test-db` D10 |

Notes:
- Resend's window (24 h) covers the whole retry span (~31 min plus up to one lease per attempt).
- A key reused with a different body gets `409 invalid_idempotent_request` (e.g. `from` changed between
  attempts by a deploy). It is treated as uncertain and ends as D9: the email was already sent with the old body.

## Not done (yet)

- **Resend webhooks** (`email.sent`, `email.delivered`, `email.bounced`) to settle D9 messages: not for now
  (decided 2026-12-01). Until then, a `failed` message whose log ends with an uncertain error may have gone out.
- Alert when `DeliveryUncertainError` attempts pile up: it means Resend is slow or a key is stuck.
