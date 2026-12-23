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
fails clearly (never after `DeliveryUncertainError`), and it brings back D6 and D7 for that chain, including the case
where a message is sent twice. SMTP counts as uncertain when the connection drops or times out while or after the
message is sent (`smtpMayHaveDelivered`); only a server refusal or a failure before the message is a clear failure.
An uncertain delivery pins the message to that provider (`notification.pinned_provider`, the provider's stable
`<kind>:<id>:<credentials version>` name): later attempts go to it alone, even if staff reorder or turn off providers
meanwhile, and the mail config stays on standby for messages pinned to it. Changing a provider's settings or
credentials changes its version, so pinned messages do not go to the new account or server. Messages already being
retried when this shipped were pinned to the provider of their last attempt. A pinned provider that is gone gets no substitute: the message
fails after its retries rather than arrive twice. With one provider enabled, or none, the guarantee above holds.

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
| D6 | Resend fails clearly (5xx, 4xx other than 409, network error before an answer) | Production: retried on Resend with backoff (`test-db` wiring). With a fallback chain: SMTP in the same attempt | 1 | `test-db` wiring, D6 |
| D7 | With a fallback chain only: dies after SMTP accepted, before `recordAttempt` | Next attempt tries Resend first; the key was never used there, so it sends again. Not reachable through `createNotifications` | **2** | `test-db` D7 (todo: known gap) |
| D8 | A provider hangs longer than the lease (5 min) | Another run reclaims and sends while the first may still deliver. Bounded: Resend times out at 30 s, SMTP at 30 s per connect, greeting and idle socket | 1 | `test` smtp timeout |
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
