#!/usr/bin/env bash
# Weekly hours over HTTP (NA-14): opening hours, a professional's split shift inside them, both refusals, who reads and
# who writes, and a booking that only fits the hours set here. Needs apps/api on :3001 or API_BASE, migrated Postgres
# with saas_app, and Mailpit. Members, professionals and the suspension are seeded as the owner: PSQL overrides the client.
set -u
. "$(dirname "$0")/lib-auth.sh"
PSQL=${PSQL:-docker compose exec -T postgres psql -U saas -d saas -v ON_ERROR_STOP=1 -qtA}
S=$RANDOM$RANDOM; FAIL=0
expect(){ if [ "$2" = "$3" ]; then echo "ok   $1 ($2)"; else echo "FAIL $1: expected '$2', got '$3'"; FAIL=1; fi; }
call(){ curl -s -m 30 -w '\n%{http_code}' -X "$1" "$B$2" -H "$J" -H "$O" ${3:+-H "cookie: $3"} ${4:+-d "$4"}; }
code(){ tail -1; }
field(){ sed '$d' | python3 -c "import json,sys;d=json.load(sys.stdin);print(eval(sys.argv[1],{'d':d}))" "$1"; }

OWNER=$(verified_signup "sch$S@t.co"); PRO=$(verified_signup "schp$S@t.co"); OTHER=$(verified_signup "scho$S@t.co")
# Bodies are built outside quoted substitutions (macOS bash 3.2 brace-expands "{...,...}" there).
BODY="{\"name\":\"Sch\",\"slug\":\"sch-$S\",\"templateKey\":\"barberia\"}"
R=$(call POST /api/tenants "$OWNER" "$BODY"); ORG=$(echo "$R" | field "d['tenantId']")
U="/api/tenants/$ORG/schedule"
# The weekday of the day after tomorrow in Guayaquil (0 = Sunday), so the booking below is always ahead.
DAY=$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone(d.timedelta(hours=-5))).date()+d.timedelta(days=2)).isoformat())")
W=$(python3 -c "import datetime as d,sys; print(d.date.fromisoformat(sys.argv[1]).isoweekday()%7)" "$DAY")
week(){ python3 -c "
import json,sys
print(json.dumps({'blocks':[{'weekday':$W,'start':a.split('-')[0],'end':a.split('-')[1]} for a in sys.argv[1:]]}))" "$@"; }
OPEN=$(week 08:00-20:00); SPLIT=$(week 15:00-19:00 09:00-13:00); OVER=$(week 09:00-13:00 12:00-15:00); LATE=$(week 19:00-21:00); SHORT=$(week 08:00-18:00); CLOSED=$(week)

R=$(call GET "$U" "$OWNER"); expect "get: nothing set yet" "200 None [] []" "$(echo "$R" | code) $(echo "$R" | field "d['timeZone']") $(echo "$R" | field "d['blocks']") $(echo "$R" | field "d['professionals']")"
expect "opening: no session" 401 "$(call PUT "$U" "" "$OPEN" | code)"
expect "opening: another account" 403 "$(call PUT "$U" "$OTHER" "$OPEN" | code)"
R=$(call PUT "$U" "$OWNER" "$OVER"); expect "opening: an overlap is named" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'overlap' in d['message']")"
R=$(call PUT "$U" "$OWNER" "$OPEN"); expect "opening: set before anyone is in the agenda" "200 America/Guayaquil 08:00 20:00" "$(echo "$R" | code) $(echo "$R" | field "d['timeZone']") $(echo "$R" | field "d['blocks'][0]['start']") $(echo "$R" | field "d['blocks'][0]['end']")"

ID=$($PSQL <<SQL
INSERT INTO member (id, organization_id, user_id, role, created_at) SELECT 'm-$S', '$ORG', id, 'profesional', now() FROM "user" WHERE email = 'schp$S@t.co';
UPDATE session SET active_organization_id = '$ORG' WHERE user_id = (SELECT id FROM "user" WHERE email = 'schp$S@t.co');
DELETE FROM tenant_subscription WHERE organization_id = '$ORG'; -- the free plan has room for one professional only
INSERT INTO professional (tenant_id, location_id, name) SELECT '$ORG', id, 'Luis' FROM location WHERE tenant_id = '$ORG';
INSERT INTO professional (tenant_id, location_id, name, user_id) SELECT '$ORG', l.id, 'Ana', u.id FROM location l, "user" u WHERE l.tenant_id = '$ORG' AND u.email = 'schp$S@t.co' RETURNING id;
SQL
)
P="/api/tenants/$ORG/professionals/$ID/schedule"
SVC=$($PSQL -c "SELECT id FROM service WHERE tenant_id = '$ORG' AND duration_min <= 60 ORDER BY duration_min LIMIT 1")
AT(){ echo "{\"professionalId\":\"$ID\",\"serviceId\":\"$SVC\",\"startsAt\":\"${DAY}T$1:00Z\"}"; }
BOOK="/api/tenants/$ORG/appointments"; B1=$(AT 14:00); B2=$(AT 19:00)
R=$(call POST "$BOOK" "$OWNER" "$B1"); expect "book: refused while she has no hours" "409 slot_unavailable" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
R=$(call PUT "$P" "$OWNER" "$SPLIT"); expect "professional: a split shift, sorted" "200 09:00-13:00 15:00-19:00" "$(echo "$R" | code) $(echo "$R" | field "' '.join(b['start']+'-'+b['end'] for p in d['professionals'] if p['id'] == '$ID' for b in p['blocks'])")"
R=$(call PUT "$P" "$OWNER" "$LATE"); expect "professional: outside the opening hours, with the day" "409 outside_opening_hours [$W]" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']") $(echo "$R" | field "d['data']['weekdays']")"
R=$(call PUT "$U" "$OWNER" "$SHORT"); expect "opening: a cut that leaves her outside names her" "409 professionals_outside Ana [$W]" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']") $(echo "$R" | field "d['data']['professionals'][0]['name']") $(echo "$R" | field "d['data']['professionals'][0]['weekdays']")"
R=$(call GET "$U" "$OWNER"); expect "refused changes left everything as it was" "20:00 2" "$(echo "$R" | field "d['blocks'][0]['end']") $(echo "$R" | field "[len(p['blocks']) for p in d['professionals'] if p['id'] == '$ID'][0]")"
R=$(call GET "$U" "$PRO"); expect "get: a professional sees only their own" "200 ['Ana']" "$(echo "$R" | code) $(echo "$R" | field "[p['name'] for p in d['professionals']]")"
expect "professional: cannot set their own hours" 403 "$(call PUT "$P" "$PRO" "$SPLIT" | code)"
expect "get: another account" 403 "$(call GET "$U" "$OTHER" | code)"
expect "professional: an unknown one" 404 "$(call PUT "/api/tenants/$ORG/professionals/00000000-0000-4000-8000-000000000000/schedule" "$OWNER" "$SPLIT" | code)"
expect "professional: a malformed id" 404 "$(call PUT "/api/tenants/$ORG/professionals/nope/schedule" "$OWNER" "$SPLIT" | code)"

# 14:00Z is 09:00 in Guayaquil, when her morning starts; 19:00Z is 14:00, her break.
expect "book: inside the shift" 201 "$(call POST "$BOOK" "$OWNER" "$B1" | code)"
R=$(call POST "$BOOK" "$OWNER" "$B2"); expect "book: refused in the break of the split shift" "409 slot_unavailable" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
expect "professional: no hours at all" 200 "$(call PUT "$P" "$OWNER" "$CLOSED" | code)"
expect "opening: closed all week once nobody is outside" 200 "$(call PUT "$U" "$OWNER" "$CLOSED" | code)"

$PSQL -c "UPDATE tenant_account SET suspended_at = now() WHERE organization_id = '$ORG'"
R=$(call PUT "$U" "$OWNER" "$OPEN"); expect "suspended: opening" "423 tenant_suspended" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
expect "suspended: professional" 423 "$(call PUT "$P" "$OWNER" "$CLOSED" | code)"
exit $FAIL
