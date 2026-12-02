# Notification delivery: what we guarantee

**Guarantee.** Every queued notification is attempted until it is `sent` or it runs out of attempts
(`DEFAULT_RETRY_POLICY`: 6 attempts, about 31 minutes). Through Resend, a notification produces **at most
one email**: every attempt sends the same `Idempotency-Key` (`notification/<tenantId>/<id>`) and Resend drops
repeats for 24 hours. **The SMTP fallback breaks that**: SMTP has no idempotency (D7).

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
| D6 | Resend fails clearly (5xx, 4xx other than 409, network error before an answer) | SMTP fallback in the same attempt | 1 | `test-db` D6 |
| D7 | Dies after SMTP accepted, before `recordAttempt` | Next attempt tries Resend first; the key was never used there, so it sends again | **2** | `test-db` D7 (todo: known gap) |
| D8 | A provider hangs longer than the lease (5 min) | Another run reclaims and sends while the first may still deliver. Bounded: Resend times out at 30 s, SMTP at 30 s per connect, greeting and idle socket | 1 | `test` smtp timeout |
| D9 | The last allowed attempt ends uncertain (D3/D5, or the worker dies in flight) | Message ends `failed`; the log shows the uncertain error | 0 or 1 | `test-db` D9 |
| D10 | Two runs overlap, or a batch outlives its lease | `SKIP LOCKED` claims + `renewLease` right before each send: only the attempt that holds the message sends | 1 | `test-db` D10 |

Notes:
- Resend's window (24 h) covers the whole retry span (~31 min plus up to one lease per attempt).
- A key reused with a different body gets `409 invalid_idempotent_request` (e.g. `from` changed between
  attempts by a deploy). It is treated as uncertain and ends as D9: the email was already sent with the old body.

## Recommendations (not implemented)

1. **No SMTP fallback in production.** Resend only, retried with backoff: D7 disappears and the guarantee
   becomes "at most one email". Keep SMTP for local development (Mailpit).
2. **Reconcile with Resend webhooks** (`email.sent`, `email.delivered`, `email.bounced`): store the Resend email
   id from the send response in the delivery log, and let the webhook settle D9 messages instead of trusting
   the HTTP answer alone.
3. Alert when `DeliveryUncertainError` attempts pile up: it means Resend is slow or a key is stuck.
