#!/usr/bin/env bash
# Service catalog over HTTP (NA-06): the owner creates, edits, hides, archives and restores; a receptionist lists and
# books but cannot write; buffers occupy the agenda. Needs apps/api on :3001 or API_BASE, migrated Postgres with
# saas_app, and Mailpit. Staff and a professional are seeded as the owner of the database: PSQL overrides the client.
set -u
. "$(dirname "$0")/lib-auth.sh"
PSQL=${PSQL:-docker compose exec -T postgres psql -U saas -d saas -v ON_ERROR_STOP=1 -qtA}
S=$RANDOM$RANDOM; FAIL=0
expect(){ if [ "$2" = "$3" ]; then echo "ok   $1 ($2)"; else echo "FAIL $1: expected '$2', got '$3'"; FAIL=1; fi; }
call(){ curl -s -m 30 -w '\n%{http_code}' -X "$1" "$B$2" -H "$J" -H "$O" ${3:+-H "cookie: $3"} ${4:+-d "$4"}; }
code(){ tail -1; }
field(){ sed '$d' | python3 -c "import json,sys;d=json.load(sys.stdin);print(eval(sys.argv[1],{'d':d}))" "$1"; }

OWNER=$(verified_signup "svc$S@t.co"); FRONT=$(verified_signup "svcf$S@t.co"); OTHER=$(verified_signup "svco$S@t.co")
# Bodies are built outside quoted substitutions (macOS bash 3.2 brace-expands "{...,...}" there).
BODY="{\"name\":\"Svc\",\"slug\":\"svc-$S\",\"templateKey\":\"barberia\"}"
R=$(call POST /api/tenants "$OWNER" "$BODY"); ORG=$(echo "$R" | field "d['tenantId']")
$PSQL <<SQL
INSERT INTO member (id, organization_id, user_id, role, created_at) SELECT 'm-$S', '$ORG', id, 'recepcion', now() FROM "user" WHERE email = 'svcf$S@t.co';
UPDATE session SET active_organization_id = '$ORG' WHERE user_id = (SELECT id FROM "user" WHERE email = 'svcf$S@t.co');
SQL
U="/api/tenants/$ORG/services"

NEW='{"name":"  Tinte  ","durationMin":30,"bufferAfterMin":10,"price":{"kind":"from","amountCents":1500}}'
SHORT='{"name":"Tinte","durationMin":2}'
FREE='{"name":"Tinte","durationMin":30,"price":{"kind":"free","amountCents":500}}'
expect "create: no session" 401 "$(call POST "$U" "" "$NEW" | code)"
expect "create: another account" 403 "$(call POST "$U" "$OTHER" "$NEW" | code)"
expect "create: a receptionist" 403 "$(call POST "$U" "$FRONT" "$NEW" | code)"
R=$(call POST "$U" "$OWNER" "$SHORT"); expect "create: a short duration is named" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'durationMin' in d['message']")"
R=$(call POST "$U" "$OWNER" "$FREE"); expect "create: free with an amount names the price" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'price' in d['message']")"
R=$(call POST "$U" "$OWNER" "$NEW"); expect "create: the owner" "201 Tinte from 1500 False None" "$(echo "$R" | code) $(echo "$R" | field "d['name']") $(echo "$R" | field "d['price']['kind']") $(echo "$R" | field "d['price']['amountCents']") $(echo "$R" | field "d['hidden']") $(echo "$R" | field "d['archivedAt']")"
ID=$(echo "$R" | field "d['id']")

R=$(call PATCH "$U/$ID" "$OWNER" '{"hidden":true}'); expect "hide: only that changes" "200 True 30" "$(echo "$R" | code) $(echo "$R" | field "d['hidden']") $(echo "$R" | field "d['durationMin']")"
R=$(call GET "$U" "$FRONT"); expect "list: a receptionist sees hidden ones, buffers, and the samples' prices" "200 True True" "$(echo "$R" | code) $(echo "$R" | field "any(s['id'] == '$ID' and s['hidden'] and s['bufferAfterMin'] == 10 for s in d['services'])") $(echo "$R" | field "any(s['price'] and s['price']['kind'] == 'fixed' for s in d['services'])")"
expect "list: another account" 403 "$(call GET "$U" "$OTHER" | code)"
expect "edit: a receptionist" 403 "$(call PATCH "$U/$ID" "$FRONT" '{"hidden":false}' | code)"
expect "edit: nothing to change" 400 "$(call PATCH "$U/$ID" "$OWNER" '{}' | code)"
expect "edit: an unknown service" 404 "$(call PATCH "$U/00000000-0000-4000-8000-000000000000" "$OWNER" '{"hidden":true}' | code)"
expect "edit: a malformed id" 404 "$(call PATCH "$U/nope" "$OWNER" '{"hidden":true}' | code)"

PRO=$($PSQL <<SQL
WITH l AS (INSERT INTO location (tenant_id, name) VALUES ('$ORG', 'Main') RETURNING id),
     p AS (INSERT INTO professional (tenant_id, location_id, name) SELECT '$ORG', id, 'Ana' FROM l RETURNING id),
     lh AS (INSERT INTO schedule_rule (tenant_id, location_id, weekday, start_time, end_time) SELECT '$ORG', l.id, d, '08:00', '18:00' FROM l, generate_series(0, 6) d),
     ph AS (INSERT INTO professional_hours (tenant_id, professional_id, weekday, start_time, end_time) SELECT '$ORG', p.id, d, '08:00', '18:00' FROM p, generate_series(0, 6) d)
SELECT p.id FROM p;
SQL
)
DAY=$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone(d.timedelta(hours=-5))).date()+d.timedelta(days=1)).isoformat())")
AT(){ echo "{\"professionalId\":\"$PRO\",\"serviceId\":\"$ID\",\"startsAt\":\"${DAY}T$1:00Z\"}"; }
BOOK="/api/tenants/$ORG/appointments"
B1=$(AT 15:00); B2=$(AT 15:30); B3=$(AT 17:00)
R=$(call POST "$BOOK" "$FRONT" "$B1"); expect "book: staff book a hidden service; the buffer is not in its times" "201 ${DAY}T15:30:00.000Z" "$(echo "$R" | code) $(echo "$R" | field "d['endsAt']")"
expect "book: the buffer keeps the next half hour busy" 409 "$(call POST "$BOOK" "$FRONT" "$B2" | code)"

R=$(call PATCH "$U/$ID" "$OWNER" '{"archived":true}'); expect "archive" "200 True" "$(echo "$R" | code) $(echo "$R" | field "d['archivedAt'] is not None")"
R=$(call GET "$U" "$OWNER"); expect "archived: not listed" False "$(echo "$R" | field "any(s['id'] == '$ID' for s in d['services'])")"
R=$(call GET "$U?archived=true" "$OWNER"); expect "archived: listed when asked" True "$(echo "$R" | field "any(s['id'] == '$ID' for s in d['services'])")"
expect "archived: not bookable" 404 "$(call POST "$BOOK" "$FRONT" "$B3" | code)"
R=$(call PATCH "$U/$ID" "$OWNER" '{"archived":false}'); expect "restore" "200 None" "$(echo "$R" | code) $(echo "$R" | field "d['archivedAt']")"
expect "restored: bookable again" 201 "$(call POST "$BOOK" "$FRONT" "$B3" | code)"

$PSQL -c "UPDATE tenant_account SET suspended_at = now() WHERE organization_id = '$ORG'"
R=$(call POST "$U" "$OWNER" "$NEW"); expect "suspended: create" "423 tenant_suspended" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
expect "suspended: edit" 423 "$(call PATCH "$U/$ID" "$OWNER" '{"hidden":false}' | code)"
exit $FAIL
