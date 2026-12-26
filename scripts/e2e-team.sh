#!/usr/bin/env bash
# The team of a business over HTTP (NA-13): invite -> email -> sign up with it -> accept with its link -> what each role
# may do -> plan limit -> removal ends access -> suspension, and Better Auth's own team endpoints stay closed.
# Needs apps/api on :3001 or API_BASE, migrated Postgres with saas_app, and Mailpit. Hours, a service and the suspension
# are seeded as the owner of the database: PSQL overrides the client.
set -u
. "$(dirname "$0")/lib-auth.sh"
PSQL=${PSQL:-docker compose exec -T postgres psql -U saas -d saas -v ON_ERROR_STOP=1 -qtA}
S=$RANDOM$RANDOM; FAIL=0
expect(){ if [ "$2" = "$3" ]; then echo "ok   $1 ($2)"; else echo "FAIL $1: expected '$2', got '$3'"; FAIL=1; fi; }
call(){ curl -s -m 30 -w '\n%{http_code}' -X "$1" "$B$2" -H "$J" -H "$O" ${3:+-H "cookie: $3"} ${4:+-d "$4"}; }
code(){ tail -1; }
field(){ sed '$d' | python3 -c "import json,sys;d=json.load(sys.stdin);print(eval(sys.argv[1],{'d':d}))" "$1"; }
# The id in the link of the newest invitation mailed to $1 (waits ~10s).
mail_invitation(){ python3 - "$MAILPIT" "$1" <<'PY'
import json, re, sys, time, urllib.parse, urllib.request
base, to = sys.argv[1:]
get = lambda path: json.load(urllib.request.urlopen(base + path, timeout=10))
for _ in range(50):
    for m in get('/api/v1/search?query=' + urllib.parse.quote(f'to:"{to}"'))['messages']:
        link = re.search(r'/negocio#invitacion=(\S+)', get('/api/v1/message/' + m['ID'])['Text'])
        if link: print(link.group(1)); sys.exit(0)
    time.sleep(0.2)
sys.exit(1)
PY
}
# Bodies are built outside quoted substitutions (macOS bash 3.2 brace-expands "{...,...}" there).
inv(){ echo "{\"email\":\"$1\",\"role\":\"$2\"}"; }
acc(){ echo "{\"invitationId\":\"$1\"}"; }
member(){ $PSQL -c "SELECT m.id FROM member m JOIN \"user\" u ON u.id = m.user_id WHERE m.organization_id = '$ORG' AND u.email = '$1'"; }

OWNER=$(verified_signup "tmo$S@t.co"); OTHER=$(verified_signup "tmx$S@t.co")
BODY="{\"name\":\"Team $S\",\"slug\":\"tm-$S\",\"templateKey\":\"barberia\"}"
R=$(call POST /api/tenants "$OWNER" "$BODY"); ORG=$(echo "$R" | field "d['tenantId']")
T="/api/tenants/$ORG"; REC="tmr$S@t.co"; PRO="tmp$S@t.co"; ADM="tma$S@t.co"
B_REC=$(inv "$REC" recepcion); B_PRO=$(inv "$PRO" profesional); B_ADM=$(inv "$ADM" admin); B_BAD=$(inv "$REC" member); B_OWNER=$(inv "z$S@t.co" owner)

expect "invite: no session" 401 "$(call POST "$T/invitations" "" "$B_REC" | code)"
expect "invite: another account" 403 "$(call POST "$T/invitations" "$OTHER" "$B_REC" | code)"
R=$(call POST "$T/invitations" "$OWNER" "$B_BAD"); expect "invite: an unknown role is named" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'role' in d['message']")"
R=$(call POST "$T/invitations" "$OWNER" "$B_REC"); expect "invite: emailed" "201 sent False" "$(echo "$R" | code) $(echo "$R" | field "d['email']") $(echo "$R" | field "d['professionalsFull']")"
ID=$(mail_invitation "$REC"); expect "the email carries the invitation's id" "$(echo "$R" | field "d['id']")" "$ID"
A=$(acc "$ID"); expect "accept: another account with the link" 404 "$(call POST /api/invitations/acceptance "$OTHER" "$A" | code)"
expect "accept: no session" 401 "$(call POST /api/invitations/acceptance "" "$A" | code)"

# Signing up with the invited email: the verification is its second mail.
signup_req "$REC" > /dev/null; LINK=$(mail_link "$REC" 2); FRONT=$(curl -s -m 30 -i "$LINK" | cookies)
R=$(call GET /api/invitations "$FRONT"); expect "the new account is told, without the id" "200 recepcion False" "$(echo "$R" | code) $(echo "$R" | field "d['invitations'][0]['role']") $(echo "$R" | field "'$ID' in str(d)")"
R=$(call POST /api/invitations/acceptance "$FRONT" "$A"); expect "accept: joined" "200 $ORG" "$(echo "$R" | code) $(echo "$R" | field "d['tenantId']")"
R=$(call GET /api/me "$FRONT"); expect "the same session is in the business, as reception" "$ORG recepcion" "$(echo "$R" | field "d['tenantId']") $(echo "$R" | field "d['role']")"
expect "accept: only once" 404 "$(call POST /api/invitations/acceptance "$FRONT" "$A" | code)"
R=$(call POST "$T/invitations" "$OWNER" "$B_REC"); expect "invite: already in the team" "409 already_member" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
expect "reception: does not see the team" 403 "$(call GET "$T/team" "$FRONT" | code)"
expect "reception: does not change settings" 403 "$(call POST "$T/services" "$FRONT" '{"name":"X","durationMin":30}' | code)"

ADMIN=$(verified_signup "$ADM"); call POST "$T/invitations" "$OWNER" "$B_ADM" > /dev/null; A=$(acc "$(mail_invitation "$ADM")")
expect "admin: joined" 200 "$(call POST /api/invitations/acceptance "$ADMIN" "$A" | code)"
expect "admin: cannot name an owner" 403 "$(call POST "$T/invitations" "$ADMIN" "$B_OWNER" | code)"
expect "admin: cannot remove the owner" 403 "$(call DELETE "$T/members/$(member "tmo$S@t.co")" "$ADMIN" | code)"
R=$(call DELETE "$T/members/$(member "tmo$S@t.co")" "$OWNER"); expect "the last owner stays" "409 last_owner" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"

# The free plan has one place for a professional.
PROF=$(verified_signup "$PRO"); call POST "$T/invitations" "$ADMIN" "$B_PRO" > /dev/null; A=$(acc "$(mail_invitation "$PRO")")
expect "professional: joined" 200 "$(call POST /api/invitations/acceptance "$PROF" "$A" | code)"
R=$(call GET "$T/team" "$ADMIN"); expect "team: the professional is in the agenda, without hours yet" "200 True False 1 1" "$(echo "$R" | code) $(echo "$R" | field "[m['professional'] is not None for m in d['members'] if m['email'] == '$PRO'][0]") $(echo "$R" | field "[m['professional']['hasHours'] for m in d['members'] if m['email'] == '$PRO'][0]") $(echo "$R" | field "d['professionals']['used']") $(echo "$R" | field "d['professionals']['limit']")"
R=$(call PATCH "$T/members/$(member "$REC")" "$ADMIN" '{"role":"profesional"}'); expect "no place for a second professional" "402 maxProfessionals" "$(echo "$R" | code) $(echo "$R" | field "d['limit']")"

IDS=$($PSQL <<SQL
WITH p AS (SELECT id, location_id FROM professional WHERE tenant_id = '$ORG'),
     lh AS (INSERT INTO schedule_rule (tenant_id, location_id, weekday, start_time, end_time) SELECT '$ORG', p.location_id, d, '08:00', '18:00' FROM p, generate_series(0, 6) d),
     ph AS (INSERT INTO professional_hours (tenant_id, professional_id, weekday, start_time, end_time) SELECT '$ORG', p.id, d, '08:00', '18:00' FROM p, generate_series(0, 6) d)
SELECT p.id || ' ' || (SELECT id FROM service WHERE tenant_id = '$ORG' ORDER BY name LIMIT 1) FROM p;
SQL
)
PID=${IDS% *}; SVC=${IDS#* }
DAY=$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone(d.timedelta(hours=-5))).date()+d.timedelta(days=1)).isoformat())")
AT(){ echo "{\"professionalId\":\"$PID\",\"serviceId\":\"$SVC\",\"startsAt\":\"${DAY}T$1:00Z\"}"; }
B1=$(AT 15:00); B2=$(AT 19:00)
expect "the professional books their own agenda" 201 "$(call POST "$T/appointments" "$PROF" "$B1" | code)"

B_BA="{\"email\":\"y$S@t.co\",\"role\":\"admin\",\"organizationId\":\"$ORG\"}"; B_LEAVE="{\"organizationId\":\"$ORG\"}"
B_RM="{\"memberIdOrEmail\":\"$ADM\",\"organizationId\":\"$ORG\"}"
for WHO in owner reception; do
  if [ $WHO = owner ]; then C=$OWNER; else C=$FRONT; fi
  for P in list-members get-full-organization list-invitations; do expect "closed: $P, for the $WHO" 404 "$(call GET "/api/auth/organization/$P?organizationId=$ORG" "$C" | code)"; done
  expect "closed: invite-member, for the $WHO" 404 "$(call POST /api/auth/organization/invite-member "$C" "$B_BA" | code)"
  expect "closed: remove-member, for the $WHO" 404 "$(call POST /api/auth/organization/remove-member "$C" "$B_RM" | code)"
  expect "closed: leave, for the $WHO" 404 "$(call POST /api/auth/organization/leave "$C" "$B_LEAVE" | code)"
done

expect "admin: sees the team" 200 "$(call GET "$T/team" "$ADMIN" | code)"
expect "the admin becomes reception" 200 "$(call PATCH "$T/members/$(member "$ADM")" "$OWNER" '{"role":"recepcion"}' | code)"
expect "the new role holds in the session already open" 403 "$(call GET "$T/team" "$ADMIN" | code)"

M_PRO=$(member "$PRO")
R=$(call DELETE "$T/members/$M_PRO" "$OWNER"); expect "remove the professional: their appointment is counted" "200 1" "$(echo "$R" | code) $(echo "$R" | field "d['upcomingAppointments']")"
expect "removed: no access with the same session" 403 "$(call GET "$T/services" "$PROF" | code)"
expect "removed: not bookable" 404 "$(call POST "$T/appointments" "$FRONT" "$B2" | code)"
expect "remove: again" 404 "$(call DELETE "$T/members/$M_PRO" "$OWNER" | code)"
expect "the place is free" 200 "$(call PATCH "$T/members/$(member "$REC")" "$OWNER" '{"role":"profesional"}' | code)"

R=$(call POST "$T/invitations" "$OWNER" "$B_PRO"); PENDING=$(echo "$R" | field "d['id']"); expect "invite again, without a place: says so" "201 True" "$(echo "$R" | code) $(echo "$R" | field "d['professionalsFull']")"
$PSQL -c "UPDATE tenant_account SET suspended_at = now() WHERE organization_id = '$ORG'"
R=$(call POST "$T/invitations" "$OWNER" "$B_OWNER"); expect "suspended: invite" "423 tenant_suspended" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
A=$(acc "$PENDING"); expect "suspended: accept" 423 "$(call POST /api/invitations/acceptance "$PROF" "$A" | code)"
expect "suspended: the team is still shown" 200 "$(call GET "$T/team" "$OWNER" | code)"
$PSQL -c "UPDATE tenant_account SET suspended_at = NULL WHERE organization_id = '$ORG'"
expect "cancel" 200 "$(call DELETE "$T/invitations/$PENDING" "$OWNER" | code)"
expect "cancelled: not accepted" 404 "$(call POST /api/invitations/acceptance "$PROF" "$A" | code)"
exit $FAIL
