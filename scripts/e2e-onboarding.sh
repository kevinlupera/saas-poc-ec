#!/usr/bin/env bash
# Owner onboarding over HTTP (NA-01): sign-up -> register a business from a type -> its configuration -> change the
# type -> first booking locks it. Needs apps/api on :3001 or API_BASE, migrated Postgres with saas_app, and Mailpit.
# A professional is seeded as the owner of the database (no endpoint yet): PSQL overrides the client.
set -u
. "$(dirname "$0")/lib-auth.sh"
PSQL=${PSQL:-docker compose exec -T postgres psql -U saas -d saas -v ON_ERROR_STOP=1 -qtA}
S=$RANDOM$RANDOM; FAIL=0
expect(){ if [ "$2" = "$3" ]; then echo "ok   $1 ($2)"; else echo "FAIL $1: expected '$2', got '$3'"; FAIL=1; fi; }
call(){ curl -s -m 30 -w '\n%{http_code}' -X "$1" "$B$2" -H "$J" -H "$O" ${3:+-H "cookie: $3"} ${4:+-d "$4"}; }
code(){ tail -1; }
field(){ sed '$d' | python3 -c "import json,sys;d=json.load(sys.stdin);print(eval(sys.argv[1],{'d':d}))" "$1"; }

OWNER=$(verified_signup "onb$S@t.co"); OTHER=$(verified_signup "onb2$S@t.co")
expect "types: no session" 401 "$(call GET /api/business-types | code)"
R=$(call GET /api/business-types "$OWNER"); expect "types: barberia and consultorio are offered" "200 True" "$(echo "$R" | code) $(echo "$R" | field "set(['barberia', 'consultorio']) <= set(t['key'] for t in d['types'])")"

# Bodies are built outside quoted substitutions (macOS bash 3.2 brace-expands "{...,...}" there).
BODY="{\"name\":\"Onb\",\"slug\":\"onb-$S\",\"templateKey\":\"barberia\"}"
BAD_TYPE="{\"name\":\"Onb\",\"slug\":\"onb-$S\",\"templateKey\":\"nope\"}"
BAD_SLUG="{\"name\":\"Onb\",\"slug\":\"-\",\"templateKey\":\"barberia\"}"
AGAIN="{\"name\":\"Onb\",\"slug\":\"onb-again-$S\",\"templateKey\":\"barberia\"}"
expect "register: no session" 401 "$(call POST /api/tenants "" "$BODY" | code)"
expect "register: unknown type" 404 "$(call POST /api/tenants "$OWNER" "$BAD_TYPE" | code)"
R=$(call POST /api/tenants "$OWNER" "$BAD_SLUG"); expect "register: a bad slug is named" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'slug' in d['message']")"
R=$(call POST /api/tenants "$OWNER" "$BODY"); expect "register: created" 201 "$(echo "$R" | code)"
ORG=$(echo "$R" | field "d['tenantId']")
R=$(call POST /api/tenants "$OWNER" "$AGAIN"); expect "register: one business per owner" "409 already_owner" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
R=$(call POST /api/tenants "$OTHER" "$BODY"); expect "register: a taken slug" "409 slug_taken" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
R=$(call GET /api/me "$OWNER"); expect "the same session is already in the business, as owner" "$ORG owner" "$(echo "$R" | field "d['tenantId']") $(echo "$R" | field "d['role']")"
expect "it is on the free plan" 0 "$($PSQL -c "SELECT v.price_cents FROM tenant_subscription s JOIN plan_version v ON v.id = s.plan_version_id WHERE s.organization_id = '$ORG'")"

R=$(call GET "/api/tenants/$ORG/profile" "$OWNER")
expect "profile: the type's words, services, fields and rules" "200 Barbero True True 15 True" "$(echo "$R" | code) $(echo "$R" | field "d['terminology']['professional']['singular']") $(echo "$R" | field "len(d['services']) > 0") $(echo "$R" | field "len(d['fields']) > 0") $(echo "$R" | field "d['policies']['slotIntervalMin']") $(echo "$R" | field "d['canChangeTemplate']")"
expect "profile: another account" 403 "$(call GET "/api/tenants/$ORG/profile" "$OTHER" | code)"
expect "change type: another account" 403 "$(call PUT "/api/tenants/$ORG/template" "$OTHER" '{"templateKey":"consultorio"}' | code)"
R=$(call PUT "/api/tenants/$ORG/template" "$OWNER" '{"templateKey":"consultorio"}')
expect "change type: the new type's words and services only" "200 Doctor False" "$(echo "$R" | code) $(echo "$R" | field "d['terminology']['professional']['singular']") $(echo "$R" | field "any(s['name'] == 'Barba' for s in d['services'])")"
SVC=$(echo "$R" | field "d['services'][0]['id']")

SUSPEND(){ $PSQL -c "UPDATE tenant_account SET suspended_at = $1 WHERE organization_id = '$ORG'"; }
SUSPEND "now()"; R=$(call PUT "/api/tenants/$ORG/template" "$OWNER" '{"templateKey":"barberia"}'); SUSPEND NULL
expect "change type: refused while suspended" "423 tenant_suspended" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"

PRO=$($PSQL <<SQL
WITH l AS (INSERT INTO location (tenant_id, name) VALUES ('$ORG', 'Main') RETURNING id),
     p AS (INSERT INTO professional (tenant_id, location_id, name) SELECT '$ORG', id, 'Ana' FROM l RETURNING id),
     lh AS (INSERT INTO schedule_rule (tenant_id, location_id, weekday, start_time, end_time) SELECT '$ORG', l.id, d, '08:00', '18:00' FROM l, generate_series(0, 6) d),
     ph AS (INSERT INTO professional_hours (tenant_id, professional_id, weekday, start_time, end_time) SELECT '$ORG', p.id, d, '08:00', '18:00' FROM p, generate_series(0, 6) d)
SELECT p.id FROM p;
SQL
)
DAY=$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone(d.timedelta(hours=-5))).date()+d.timedelta(days=1)).isoformat())")
BOOK="{\"professionalId\":\"$PRO\",\"serviceId\":\"$SVC\",\"startsAt\":\"${DAY}T15:00:00Z\"}"
expect "first booking, on a preloaded service" 201 "$(call POST "/api/tenants/$ORG/appointments" "$OWNER" "$BOOK" | code)"
R=$(call PUT "/api/tenants/$ORG/template" "$OWNER" '{"templateKey":"barberia"}'); expect "change type: refused after the first booking" "409 has_appointments" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
R=$(call GET "/api/tenants/$ORG/profile" "$OWNER"); expect "the type stays, and says it can no longer change" "consultorio False" "$(echo "$R" | field "d['templateKey']") $(echo "$R" | field "d['canChangeTemplate']")"

# A session left in a business the user was removed from moves to the one they register.
$PSQL -c "UPDATE session SET active_organization_id = 'left-$S' WHERE user_id = (SELECT id FROM \"user\" WHERE email = 'onb2$S@t.co')"
MINE="{\"name\":\"Onb2\",\"slug\":\"onb2-$S\",\"templateKey\":\"barberia\"}"
R=$(call POST /api/tenants "$OTHER" "$MINE"); ORG2=$(echo "$R" | field "d['tenantId']")
R=$(call GET /api/me "$OTHER"); expect "a session left in a former business moves to the new one" "$ORG2 False" "$(echo "$R" | field "d['tenantId']") $(echo "$R" | field "'sessionId' in d")"
# Staff created the business while its owner was signed in: registering is refused, and the session gets it.
$PSQL -c "UPDATE session SET active_organization_id = NULL WHERE user_id = (SELECT id FROM \"user\" WHERE email = 'onb2$S@t.co')"
expect "an owner without an active business: refused" 409 "$(call POST /api/tenants "$OTHER" "$MINE" | code)"
expect "and the session is in the business they own" "$ORG2" "$(call GET /api/me "$OTHER" | field "d['tenantId']")"
exit $FAIL
