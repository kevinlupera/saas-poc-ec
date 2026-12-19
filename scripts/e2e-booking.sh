#!/usr/bin/env bash
# Booking smoke test (rule 2, T-03): two clients book the same slot at once over HTTP; exactly one gets it.
# Needs apps/api running on :3001 or API_BASE (NITRO_AUTH_SECRET set), Mailpit, and Postgres migrated with the
# saas_app role created. There are no endpoints to manage professionals or services yet, so the catalog is seeded
# directly in Postgres as the owner: PSQL overrides the client (default: the docker compose service).
# Creates a throwaway user, org and catalog. Exits non-zero if any expectation fails.
set -u
. "$(dirname "$0")/lib-auth.sh"
PSQL=${PSQL:-docker compose exec -T postgres psql -U saas -d saas -v ON_ERROR_STOP=1 -qtA}
S=$RANDOM; FAIL=0
expect(){ if [ "$2" = "$3" ]; then echo "ok   $1 ($2)"; else echo "FAIL $1: expected $2, got $3"; FAIL=1; fi; }
json(){ python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }
book(){ curl -s -m 30 -w '\n%{http_code}' -X POST "$B/api/tenants/$1/appointments" -H "$J" -H "$O" -H "cookie: $2" -d "$3"; }

C=$(verified_signup "booker$S@t.co")
ORG=$(curl -s -m 30 -X POST $B/api/auth/organization/create -H "$J" -H "$O" -H "cookie: $C" -d "{\"name\":\"booking\",\"slug\":\"booking$S\"}" | json "d['id']")
curl -s -m 30 -o /dev/null -X POST $B/api/auth/organization/set-active -H "$J" -H "$O" -H "cookie: $C" -d "{\"organizationId\":\"$ORG\"}"

# Catalog: open every day 08:00-18:00 in Guayaquil, one professional with the same hours, a 30-minute service.
IDS=$($PSQL <<SQL
WITH l AS (INSERT INTO location (tenant_id, name) VALUES ('$ORG', 'Main') RETURNING id),
     p AS (INSERT INTO professional (tenant_id, location_id, name) SELECT '$ORG', id, 'Ana' FROM l RETURNING id),
     s AS (INSERT INTO service (tenant_id, name, duration_min) VALUES ('$ORG', 'Cut', 30) RETURNING id),
     lh AS (INSERT INTO schedule_rule (tenant_id, location_id, weekday, start_time, end_time) SELECT '$ORG', l.id, d, '08:00', '18:00' FROM l, generate_series(0, 6) d),
     ph AS (INSERT INTO professional_hours (tenant_id, professional_id, weekday, start_time, end_time) SELECT '$ORG', p.id, d, '08:00', '18:00' FROM p, generate_series(0, 6) d)
SELECT p.id || ' ' || s.id FROM p, s;
SQL
)
read -r PRO SVC <<<"$IDS"
[ -n "${SVC:-}" ] || { echo "FAIL could not seed the catalog"; exit 1; }

# Tomorrow 10:00 in Guayaquil (UTC-5 all year) = 15:00 UTC.
START=$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone(d.timedelta(hours=-5))).date()+d.timedelta(days=1)).isoformat()+'T15:00:00Z')")
BODY="{\"professionalId\":\"$PRO\",\"serviceId\":\"$SVC\",\"startsAt\":\"$START\"}"

T=$(mktemp -d)
book "$ORG" "$C" "$BODY" > "$T/1" & book "$ORG" "$C" "$BODY" > "$T/2" & wait
CODES=$(for f in "$T/1" "$T/2"; do tail -1 "$f"; echo; done | sort | paste -sd' ' -)
expect "two simultaneous bookings of one slot" "201 409" "$CODES"
LOSER=$(grep -l '^409$' "$T/1" "$T/2" | head -1)
if [ -n "$LOSER" ]; then
  expect "the loser is told the time was just taken" slot_taken "$(sed '$d' "$LOSER" | json "d['code']")"
  expect "the loser gets alternatives" yes "$(sed '$d' "$LOSER" | json "'yes' if d['alternatives'] else 'no'")"
fi
expect "only one appointment stored" 1 "$($PSQL -c "SELECT count(*) FROM appointment WHERE tenant_id = '$ORG'")"
rm -rf "$T"

expect "off-grid start is unavailable" 409 "$(book "$ORG" "$C" "${BODY/15:00:00Z/15:05:00Z}" | tail -1)"
expect "unknown service is not found" 404 "$(book "$ORG" "$C" "${BODY/$SVC/00000000-0000-4000-8000-000000000000}" | tail -1)"
expect "start without a time zone is invalid" 400 "$(book "$ORG" "$C" "${BODY/$START/2026-12-14 10:00}" | tail -1)"
expect "no credentials" 401 "$(curl -s -m 30 -o /dev/null -w '%{http_code}' -X POST "$B/api/tenants/$ORG/appointments" -H "$J" -d "$BODY")"
exit $FAIL
