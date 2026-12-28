#!/usr/bin/env bash
# Platform (super admin) features over HTTP: plans, versions and limits (SA-07), the tenant list (SA-01) and detail (SA-02), suspension (SA-03),
# modules (SA-14), templates (SA-13), default messages (SA-15), trials (SA-08), assisted business creation (SA-05), global providers (SA-17),
# subscription payments (SA-18).
# Needs apps/api on :3001 or API_BASE, Postgres migrated with saas_app (owner DATABASE_URL for db:superadmin), Mailpit.
# There are no endpoints to manage professionals or services yet, so a catalog is seeded directly in Postgres as the
# owner: PSQL overrides the client (default: the docker compose service). Exits non-zero if any expectation fails.
set -u
. "$(dirname "$0")/lib-auth.sh"
. "$(dirname "$0")/lib-staff.sh"
PSQL=${PSQL:-docker compose exec -T postgres psql -U saas -d saas -v ON_ERROR_STOP=1 -qtA}
S=$RANDOM$RANDOM; FAIL=0
expect(){ if [ "$2" = "$3" ]; then echo "ok   $1 ($2)"; else echo "FAIL $1: expected '$2', got '$3'"; FAIL=1; fi; }
# call METHOD PATH COOKIE [BODY] -> body, then the status on the last line.
call(){ curl -s -m 30 -w '\n%{http_code}' -X "$1" "$B$2" -H "$J" -H "$O" ${3:+-H "cookie: $3"} ${4:+-d "$4"}; }
code(){ tail -1; }
field(){ sed '$d' | python3 -c "import json,sys;d=json.load(sys.stdin);print(eval(sys.argv[1],{'d':d}))" "$1"; }

SA=$(staff_session "sa$S@t.co" superadmin)
SUP=$(staff_session "sup$S@t.co" soporte "$SA")
expect "superadmin session" superadmin "$(call GET /api/me "$SA" | field "d.get('platformRole')")"
expect "soporte session" soporte "$(call GET /api/me "$SUP" | field "d.get('platformRole')")"
NO2FA=$(verified_signup "no2fa$S@t.co"); pnpm --silent --filter @saas/db db:superadmin "no2fa$S@t.co" > /dev/null
NO2FA=$(staff_post sign-in/email "{\"email\":\"no2fa$S@t.co\",\"password\":\"$STAFF_PW\"}" | cookies)
OWNER=$(verified_signup "owner$S@t.co")
ORG=$(curl -s -m 30 -X POST "$B/api/auth/organization/create" -H "$J" -H "$O" -H "cookie: $OWNER" -d "{\"name\":\"platform\",\"slug\":\"p$S-platform\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
curl -s -m 30 -o /dev/null -X POST "$B/api/auth/organization/set-active" -H "$J" -H "$O" -H "cookie: $OWNER" -d "{\"organizationId\":\"$ORG\"}"

# --- SA-07: plans ---
# Bodies and responses are built outside quoted substitutions (macOS bash 3.2 brace-expands "{...,...}" there).
TERMS='{"priceCents":1900,"currency":"usd","maxProfessionals":null,"maxLocations":1,"maxBookingsPerMonth":1,"whatsappCredits":0,"smsCredits":0,"modules":[]}'
PLAN_BODY="{\"code\":\"e2e-$S\",\"name\":\"E2E\",\"terms\":$TERMS}"
BAD_BODY="{\"code\":\"e2e-x$S\",\"name\":\"E2E\",\"terms\":${TERMS/1900/-1}}"
R=$(call GET /api/platform/plans); expect "plans: no session" "401 Unauthorized" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call GET /api/platform/plans "$OWNER"); expect "plans: tenant owner is not staff" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call GET /api/platform/plans "$NO2FA"); expect "plans: staff without 2FA" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
expect "plans: soporte reads" 200 "$(call GET /api/platform/plans "$SUP" | code)"
R=$(call POST /api/platform/plans "$SUP" "$PLAN_BODY"); expect "plans: soporte cannot create" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call POST /api/platform/plans "$SA" "$PLAN_BODY")
expect "plans: superadmin creates" 201 "$(echo "$R" | code)"
expect "plans: currency normalized" USD "$(echo "$R" | field "d['current']['currency']")"
PLAN=$(echo "$R" | field "d['id']")
BAD_MODULES="{\"code\":\"x$S\",\"name\":\"X\",\"terms\":${TERMS/\"modules\":[]/\"modules\":[\"nope-$S\"]}}"
R=$(call POST /api/platform/plans "$SA" "$BAD_MODULES"); expect "plans: modules must be in the catalog" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'nope-$S' in d['message']")"
R=$(call POST /api/platform/plans "$SA" "$PLAN_BODY"); expect "plans: code is unique" "409 plan_code_taken" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
R=$(call POST /api/platform/plans "$SA" "$BAD_BODY"); expect "plans: invalid terms" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'priceCents' in d['message']")"
ASSIGN="{\"planId\":\"$PLAN\",\"reason\":\"sold\"}"
R=$(call PUT "/api/platform/tenants/nope-$S/plan" "$SA" "$ASSIGN"); expect "plans: tenant plan, unknown tenant" "404 Not found" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call PUT "/api/platform/tenants/$ORG/plan" "$SUP" "$ASSIGN"); expect "plans: soporte cannot move a tenant" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
NO_REASON="{\"planId\":\"$PLAN\",\"reason\":\" \"}"
R=$(call PUT "/api/platform/tenants/$ORG/plan" "$SA" "$NO_REASON"); expect "plans: reason required" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'reason' in d['message']")"
expect "plans: superadmin moves the tenant" 200 "$(call PUT "/api/platform/tenants/$ORG/plan" "$SA" "$ASSIGN" | code)"

# Monthly booking limit 1, enforced on the tenant's own booking route.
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
DAY=$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone(d.timedelta(hours=-5))).date()+d.timedelta(days=1)).isoformat())")
book(){ local body="{\"professionalId\":\"$PRO\",\"serviceId\":\"$SVC\",\"startsAt\":\"${DAY}T$1:00:00Z\"}"; call POST "/api/tenants/$ORG/appointments" "$OWNER" "$body"; }
R=$(book 15); expect "limit: first booking of the month" 201 "$(echo "$R" | code)"
R=$(book 16)
expect "limit: second booking over the plan" "402 plan_limit_reached" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
expect "limit: names the limit" maxBookingsPerMonth "$(echo "$R" | field "d['limit']")"
expect "limit: a second location is over the plan" 1 "$($PSQL -c "INSERT INTO location (tenant_id, name) VALUES ('$ORG', 'Second')" 2>&1 | grep -c "plan limit reached: locations")"

# A new version does not touch the tenant until it is migrated.
V2_BODY="{\"name\":\"E2E 2\",\"terms\":${TERMS/\"maxBookingsPerMonth\":1/\"maxBookingsPerMonth\":5}}"
R=$(call PUT "/api/platform/plans/$PLAN" "$SA" "$V2_BODY")
expect "versions: new version published" 2 "$(echo "$R" | field "d['current']['version']")"
expect "versions: the tenant stays on version 1" 1 "$(echo "$R" | field "d['subscribers']['outdated']")"
R=$(book 16); expect "versions: still over the old limit" "402 plan_limit_reached" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
R=$(call POST /api/platform/plans/00000000-0000-4000-8000-000000000000/migrations "$SA" '{"reason":"r"}'); expect "versions: unknown plan" "404 Not found" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call POST "/api/platform/plans/$PLAN/migrations" "$SA" '{"reason":"price change"}'); expect "versions: migrate subscribers" "1 2" "$(echo "$R" | field "d['migrated']") $(echo "$R" | field "d['version']")"
R=$(book 16); expect "versions: new limit applies after the migration" 201 "$(echo "$R" | code)"

# --- SA-01: tenant list ---
R=$(call GET "/api/platform/tenants?query=p$S-platform" "$SUP"); expect "tenants: soporte searches by slug" "200 1" "$(echo "$R" | code) $(echo "$R" | field "d['total']")"
expect "tenants: shows the plan" "e2e-$S 2" "$(echo "$R" | field "d['items'][0]['plan']['code']") $(echo "$R" | field "d['items'][0]['plan']['version']")"
expect "tenants: shows the owner" "owner$S@t.co" "$(echo "$R" | field "d['items'][0]['ownerEmail']")"
R=$(call GET "/api/platform/tenants?query=OWNER$S@T.CO" "$SUP"); expect "tenants: search by owner email, any case" 1 "$(echo "$R" | field "d['total']")"
R=$(call GET "/api/platform/tenants?plan=$PLAN&status=active" "$SA"); expect "tenants: plan and status filters" True "$(echo "$R" | field "any(t['id'] == '$ORG' for t in d['items'])")"
R=$(call GET "/api/platform/tenants?query=p$S-platform&status=trial" "$SA"); expect "tenants: another status excludes it" 0 "$(echo "$R" | field "d['total']")"
R=$(call GET "/api/platform/tenants?status=moroso" "$SA"); expect "tenants: unknown status" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'status' in d['message']")"
R=$(call GET "/api/platform/tenants?pageSize=101" "$SA"); expect "tenants: page size over 100" 400 "$(echo "$R" | code)"
R=$(call GET /api/platform/tenants "$OWNER"); expect "tenants: tenant owner is not staff" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call GET /api/platform/tenants); expect "tenants: no session" "401 Unauthorized" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"

# --- SA-02: tenant detail ---
R=$(call GET "/api/platform/tenants/$ORG" "$SUP")
expect "detail: soporte reads it" 200 "$(echo "$R" | code)"
expect "detail: bookings this month against the plan" "2 5" "$(echo "$R" | field "d['usage']['bookingsThisMonth']['used']") $(echo "$R" | field "d['usage']['bookingsThisMonth']['limit']")"
expect "detail: the month's time zone is the first location's" America/Guayaquil "$(echo "$R" | field "d['usage']['timeZone']")"
expect "detail: locations against the plan" "1 1" "$(echo "$R" | field "d['usage']['locations']['used']") $(echo "$R" | field "d['usage']['locations']['limit']")"
expect "detail: the owner is staff" "owner$S@t.co owner" "$(echo "$R" | field "d['staff'][0]['email']") $(echo "$R" | field "d['staff'][0]['role']")"
expect "detail: last access from the owner's session" True "$(echo "$R" | field "d['lastAccessAt'] is not None")"
expect "detail: plan history, newest first" "migrated price change sa$S@t.co" "$(echo "$R" | field "d['subscriptionHistory'][0]['kind']") $(echo "$R" | field "d['subscriptionHistory'][0]['reason']") $(echo "$R" | field "d['subscriptionHistory'][0]['actor']")"
R=$(call GET "/api/platform/tenants/nope-$S" "$SA"); expect "detail: unknown tenant" "404 Not found" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call GET "/api/platform/tenants/$ORG" "$OWNER"); expect "detail: the tenant's own owner is not staff" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"

# --- SA-03: suspend and reactivate ---
BEFORE=$($PSQL -c "SELECT count(*) FROM appointment WHERE tenant_id = '$ORG'")
R=$(call POST "/api/platform/tenants/$ORG/suspension" "$SUP" '{"reason":"abuse"}'); expect "suspend: soporte cannot" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call POST "/api/platform/tenants/$ORG/suspension" "$SA" '{"reason":" "}'); expect "suspend: reason required" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'reason' in d['message']")"
R=$(call POST "/api/platform/tenants/$ORG/suspension" "$SA" '{"reason":"unpaid"}'); expect "suspend: superadmin suspends" "200 suspended" "$(echo "$R" | code) $(echo "$R" | field "d['status']")"
R=$(call POST "/api/platform/tenants/$ORG/suspension" "$SA" '{"reason":"again"}'); expect "suspend: twice is a conflict" "409 already_suspended" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
R=$(book 17); expect "suspended: booking refused" "423 tenant_suspended" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
KEY_BODY='{"name":"k","scopes":["agenda:own"]}'
R=$(call POST "/api/tenants/$ORG/api-keys" "$OWNER" "$KEY_BODY"); expect "suspended: no new API keys" "423 tenant_suspended" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
AUTH_KEY_BODY="{\"name\":\"k\",\"configId\":\"org-keys\",\"organizationId\":\"$ORG\"}"
R=$(call POST /api/auth/api-key/create "$OWNER" "$AUTH_KEY_BODY"); expect "suspended: no new API keys through Better Auth either" "423 tenant_suspended" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
R=$(call POST /api/auth/api-key/create "" "$AUTH_KEY_BODY"); expect "suspended: not readable without a session" "401 UNAUTHORIZED_SESSION" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
# Deleting the business would drop its suspension (tenant_account cascades) while its data and keys stay: refused.
DELETE_ORG_BODY="{\"organizationId\":\"$ORG\"}"
R=$(call POST /api/auth/organization/delete "$OWNER" "$DELETE_ORG_BODY"); expect "suspended: the owner cannot delete the business" "404 ORGANIZATION_DELETION_DISABLED" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
expect "suspended: still suspended after the delete attempt" "1" "$($PSQL -c "SELECT count(*) FROM tenant_account WHERE organization_id = '$ORG' AND suspended_at IS NOT NULL")"
expect "suspended: data kept" "$BEFORE" "$($PSQL -c "SELECT count(*) FROM appointment WHERE tenant_id = '$ORG'")"
R=$(call GET "/api/platform/tenants?query=p$S-platform&status=suspended" "$SUP"); expect "suspended: listed as suspended" 1 "$(echo "$R" | field "d['total']")"
R=$(call GET "/api/platform/tenants/$ORG" "$SUP"); expect "suspended: audited with its reason" "suspended unpaid sa$S@t.co" "$(echo "$R" | field "d['statusHistory'][0]['kind']") $(echo "$R" | field "d['statusHistory'][0]['reason']") $(echo "$R" | field "d['statusHistory'][0]['actor']")"
R=$(call POST "/api/platform/tenants/$ORG/reactivation" "$SA" '{"reason":"paid"}'); expect "reactivate: superadmin reactivates" "200 reactivated" "$(echo "$R" | code) $(echo "$R" | field "d['status']")"
R=$(call POST "/api/platform/tenants/$ORG/reactivation" "$SA" '{"reason":"again"}'); expect "reactivate: twice is a conflict" "409 not_suspended" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
R=$(book 17); expect "reactivated: booking works again" 201 "$(echo "$R" | code)"
R=$(call POST "/api/platform/tenants/nope-$S/suspension" "$SA" '{"reason":"r"}'); expect "suspend: unknown tenant" "404 Not found" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"

# SA-14: module catalog with flags per plan and per business. The tenant's plan lists no modules.
R=$(call GET /api/platform/modules "$SUP"); expect "modules: soporte reads the catalog" "200 general" "$(echo "$R" | code) $(echo "$R" | field "[m['stage'] for m in d if m['key'] == 'api-access'][0]")"
MOD="m$S"
MOD_BODY="{\"key\":\"$MOD\",\"name\":\"Lista de espera\",\"stage\":\"beta\"}"
R=$(call POST /api/platform/modules "$SUP" "$MOD_BODY"); expect "modules: soporte cannot add one" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
expect "modules: superadmin adds a beta" 201 "$(call POST /api/platform/modules "$SA" "$MOD_BODY" | code)"
R=$(call POST /api/platform/modules "$SA" "$MOD_BODY"); expect "modules: a taken key is a conflict" "409 module_key_taken" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
R=$(call GET "/api/tenants/$ORG/modules" "$OWNER"); expect "modules: not in the plan, a beta without access: none on" "200 []" "$(echo "$R" | code) $(echo "$R" | field "d['modules']")"
R=$(call POST "/api/tenants/$ORG/api-keys" "$OWNER" "$KEY_BODY"); expect "modules: no api-access, no API key" "403 module_disabled api-access" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']") $(echo "$R" | field "d['data']['module']")"
R=$(call POST /api/auth/api-key/create "$OWNER" "$AUTH_KEY_BODY"); expect "modules: nor through Better Auth" "403 module_disabled api-access" "$(echo "$R" | code) $(echo "$R" | field "d['code']") $(echo "$R" | field "d['module']")"
R=$(call POST /api/auth/api-key/create "$OWNER" "{\"name\":\"k\",\"configId\":\"org-keys\",\"organizationId\":[\"$ORG\"]}"); expect "modules: an id sent as a list is checked too" "403 module_disabled" "$(echo "$R" | code) $(echo "$R" | field "d['code']")"
R=$(call PUT "/api/platform/tenants/$ORG/modules/$MOD" "$SUP" '{"enabled":true,"reason":"piloto"}'); expect "modules: soporte cannot give beta access" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call PUT "/api/platform/tenants/$ORG/modules/$MOD" "$SA" '{"enabled":true,"reason":" "}'); expect "modules: reason required" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'reason' in d['message']")"
R=$(call PUT "/api/platform/tenants/$ORG/modules/$MOD" "$SA" '{"enabled":true,"reason":"piloto"}'); expect "modules: beta access for this business" "200 True override" "$(echo "$R" | code) $(echo "$R" | field "[m['enabled'] for m in d if m['key'] == '$MOD'][0]") $(echo "$R" | field "[m['source'] for m in d if m['key'] == '$MOD'][0]")"
R=$(call PUT "/api/platform/tenants/$ORG/modules/api-access" "$SA" '{"enabled":true,"reason":"integración"}'); expect "modules: api-access outside the plan" 200 "$(echo "$R" | code)"
R=$(call GET "/api/tenants/$ORG/modules" "$OWNER"); expect "modules: the business sees both" "['api-access', '$MOD']" "$(echo "$R" | field "d['modules']")"
R=$(call POST "/api/tenants/$ORG/api-keys" "$OWNER" "$KEY_BODY"); expect "modules: now it can create a key" 200 "$(echo "$R" | code)"
APIKEY=$(echo "$R" | field "d['key']")
R=$(curl -s -m 30 -w '\n%{http_code}' -H "x-api-key: $APIKEY" "$B/api/tenants/$ORG/modules"); expect "modules: the key reads them" 200 "$(echo "$R" | code)"
R=$(call PUT "/api/platform/modules/$MOD" "$SA" '{"name":"Lista de espera","description":"Avisa si se libera un turno","stage":"beta"}'); expect "modules: describe it" 200 "$(echo "$R" | code)"
R=$(call PUT "/api/platform/modules/$MOD" "$SA" '{"name":"Lista de espera","stage":"disabled"}'); expect "modules: disable for everyone, description kept" "200 disabled Avisa si se libera un turno" "$(echo "$R" | code) $(echo "$R" | field "d['stage']") $(echo "$R" | field "d['description']")"
R=$(call PUT "/api/platform/modules/$MOD" "$SA" '{"description":"Avisa si se libera una hora"}'); expect "modules: a description change keeps the stage someone else set" "200 disabled" "$(echo "$R" | code) $(echo "$R" | field "d['stage']")"
R=$(call GET "/api/tenants/$ORG/modules" "$OWNER"); expect "modules: disabled wins over the business's access" "['api-access']" "$(echo "$R" | field "d['modules']")"
R=$(call PUT "/api/platform/tenants/$ORG/modules/api-access" "$SA" '{"enabled":null,"reason":"fin"}'); expect "modules: back to the plan" "200 False not_in_plan" "$(echo "$R" | code) $(echo "$R" | field "[m['enabled'] for m in d if m['key'] == 'api-access'][0]") $(echo "$R" | field "[m['source'] for m in d if m['key'] == 'api-access'][0]")"
R=$(curl -s -m 30 -w '\n%{http_code}' -H "x-api-key: $APIKEY" "$B/api/tenants/$ORG/modules"); expect "modules: without api-access the existing key stops working" "403 module_disabled api-access" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']") $(echo "$R" | field "d['data']['module']")"
R=$(call PUT "/api/platform/tenants/$ORG/modules/api-access" "$SA" '{"enabled":null,"reason":"again"}'); expect "modules: back to the plan twice: no change" 200 "$(echo "$R" | code)"
R=$(call PUT "/api/platform/tenants/$ORG/modules/nope-$S" "$SA" '{"enabled":true,"reason":"r"}'); expect "modules: unknown module" "404 Not found" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
expect "modules: every change audited, a no-op is not" 3 "$($PSQL -c "SELECT count(*) FROM tenant_module_event WHERE organization_id = '$ORG'")"

# SA-13: vertical templates, versioned; a business keeps the version it was created from.
R=$(call GET /api/platform/templates "$SUP"); expect "templates: the MVP ships barbería and consultorio" "200 True" "$(echo "$R" | code) $(echo "$R" | field "set(['barberia', 'consultorio']) <= set(t['key'] for t in d)")"
TPL_CONTENT='{"terminology":{"professional":{"singular":"Estilista","plural":"Estilistas"},"client":{"singular":"Clienta","plural":"Clientas"},"appointment":{"singular":"Cita","plural":"Citas"},"service":{"singular":"Servicio","plural":"Servicios"}},"services":[{"name":"Manicure","durationMin":45,"priceCents":1500}],"fields":[{"key":"alergias","label":"Alergias","entity":"client","type":"text","required":false}],"policies":{"minNoticeMin":60,"maxAdvanceDays":30,"slotIntervalMin":15,"manualApproval":false,"cancellationNoticeHours":24,"noShowAfterMin":15,"reminderHoursBefore":[2,24]},"modules":[],"messages":{}}'
TPL_BODY="{\"key\":\"t$S\",\"name\":\"Uñas\",\"content\":$TPL_CONTENT}"
R=$(call POST /api/platform/templates "$SUP" "$TPL_BODY"); expect "templates: soporte cannot create one" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call POST /api/platform/templates "$SA" "$TPL_BODY"); expect "templates: superadmin creates version 1, reminders sorted" "201 1 [24, 2]" "$(echo "$R" | code) $(echo "$R" | field "d['current']['version']") $(echo "$R" | field "d['current']['content']['policies']['reminderHoursBefore']")"
TPL=$(echo "$R" | field "d['id']")
TPL_V1=$(echo "$R" | field "d['current']['id']")
R=$(call POST /api/platform/templates "$SA" "$TPL_BODY"); expect "templates: one per business type" "409 template_key_taken" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
BAD_TPL="{\"baseVersionId\":\"$TPL_V1\",\"name\":\"Uñas\",\"content\":${TPL_CONTENT/\"durationMin\":45/\"durationMin\":1}}"
R=$(call PUT "/api/platform/templates/$TPL" "$SA" "$BAD_TPL"); expect "templates: the message names the field" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'services[0].durationMin' in d['message']")"
NOPE_MOD="{\"baseVersionId\":\"$TPL_V1\",\"name\":\"Uñas\",\"content\":${TPL_CONTENT/\"modules\":[]/\"modules\":[\"nope-$S\"]}}"
R=$(call PUT "/api/platform/templates/$TPL" "$SA" "$NOPE_MOD"); expect "templates: modules must be in the catalog" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'nope-$S' in d['message']")"
# No business creation flow uses templates yet (SA-05, NA-01): mark the e2e business as created from version 1.
$PSQL -c "INSERT INTO tenant_account (organization_id, template_version_id) VALUES ('$ORG', '$TPL_V1') ON CONFLICT (organization_id) DO UPDATE SET template_version_id = EXCLUDED.template_version_id" >/dev/null
V2_TPL="{\"baseVersionId\":\"$TPL_V1\",\"name\":\"Uñas y spa\",\"content\":${TPL_CONTENT/Manicure/Pedicure}}"
R=$(call PUT "/api/platform/templates/$TPL" "$SA" "$V2_TPL"); expect "templates: version 2 published, the business stays on 1" "200 2 0 1" "$(echo "$R" | code) $(echo "$R" | field "d['current']['version']") $(echo "$R" | field "d['businesses']['current']") $(echo "$R" | field "d['businesses']['outdated']")"
expect "templates: the business still points to version 1" "$TPL_V1" "$($PSQL -c "SELECT template_version_id FROM tenant_account WHERE organization_id = '$ORG'")"
R=$(call PUT "/api/platform/templates/$TPL" "$SA" "$V2_TPL"); expect "templates: an edit from version 1 after version 2 is refused, not overwritten" "409 template_version_stale" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
R=$(call GET "/api/platform/templates/$TPL" "$SUP"); expect "templates: soporte reads the versions, newest first" "200 [2, 1] Pedicure" "$(echo "$R" | code) $(echo "$R" | field "[v['version'] for v in d['versions']]") $(echo "$R" | field "d['current']['content']['services'][0]['name']")"
R=$(call GET "/api/platform/templates/00000000-0000-0000-0000-000000000000" "$SUP"); expect "templates: unknown template" "404 Not found" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"

# SA-15: default messages in Spanish and English, with variables; every change audited.
R=$(call GET /api/platform/messages "$SUP"); expect "messages: four kinds in Spanish and English" "200 8 True" "$(echo "$R" | code) $(echo "$R" | field "len(d)") $(echo "$R" | field "all('{cliente}' in m['body'] for m in d)")"
ORIGINAL=$(echo "$R" | sed '$d' | python3 -c "import json,sys;print(json.dumps([{'subject': m['subject'], 'body': m['body']} for m in json.load(sys.stdin) if m['kind'] == 'reminder' and m['locale'] == 'en'][0]))")
MSG='{"subject":"Reminder","body":"Hi {cliente}, see you at {hora}."}'
R=$(call PUT /api/platform/messages/reminder/en "$SUP" "$MSG"); expect "messages: soporte cannot change one" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call PUT /api/platform/messages/reminder/en "$SA" '{"subject":"Reminder","body":"Hi {nombre}"}'); expect "messages: an unknown variable is refused, named" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'{nombre}' in d['message']")"
R=$(call PUT /api/platform/messages/reminder/fr "$SA" "$MSG"); expect "messages: unknown language" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'locale' in d['message']")"
R=$(call PUT /api/platform/messages/reminder/en "$SA" "$MSG"); expect "messages: superadmin changes one" "200 sa$S@t.co" "$(echo "$R" | code) $(echo "$R" | field "d['updatedBy']")"
R=$(call GET /api/platform/messages/reminder/en/history "$SUP"); expect "messages: audited, newest first" "200 Hi {cliente}, see you at {hora}. sa$S@t.co" "$(echo "$R" | code) $(echo "$R" | field "d[0]['body']") $(echo "$R" | field "d[0]['actor']")"
expect "messages: put back the seeded text" 200 "$(call PUT /api/platform/messages/reminder/en "$SA" "$ORIGINAL" | code)"

# SA-08: free plan and trial. The owner is told 7, 3 and 1 days before the end; then the business moves to the free
# plan or turns read-only, as the policy says. The job is run by hand here (POST /api/platform/trials/run).
mk_org(){ curl -s -m 30 -X POST "$B/api/auth/organization/create" -H "$J" -H "$O" -H "cookie: $OWNER" -d "{\"name\":\"$1\",\"slug\":\"p$S-$1\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])"; }
TRIAL=$(mk_org trial); TRIAL2=$(mk_org trialblock)
R=$(call GET /api/platform/trial-policy "$SUP"); expect "trial: soporte reads the seeded policy" "200 14 free Gratis" "$(echo "$R" | code) $(echo "$R" | field "d['days']") $(echo "$R" | field "d['onExpiry']") $(echo "$R" | field "d['freePlanName']")"
FREE=$(echo "$R" | field "d['freePlanId']")
SEEDED="{\"days\":14,\"onExpiry\":\"free\",\"freePlanId\":\"$FREE\"}"
R=$(call PUT /api/platform/trial-policy "$SUP" "$SEEDED"); expect "trial: soporte cannot change the policy" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
ZERO_DAYS="{\"days\":0,\"onExpiry\":\"block\",\"freePlanId\":\"$FREE\"}"
R=$(call PUT /api/platform/trial-policy "$SA" "$ZERO_DAYS"); expect "trial: days 1 to 90" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'days' in d['message']")"
PAID_FREE="{\"days\":14,\"onExpiry\":\"free\",\"freePlanId\":\"$PLAN\"}"
R=$(call PUT /api/platform/trial-policy "$SA" "$PAID_FREE"); expect "trial: the free plan must cost 0" "409 plan_not_free" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
START="{\"planId\":\"$PLAN\",\"reason\":\"demo\"}"
R=$(call POST "/api/platform/tenants/$TRIAL/trial" "$SUP" "$START"); expect "trial: soporte cannot start one" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call POST "/api/platform/tenants/$TRIAL/trial" "$SA" "$START"); expect "trial: superadmin starts a 14-day trial" "200 14" "$(echo "$R" | code) $(echo "$R" | field "round((__import__('datetime').datetime.fromisoformat(d['endsAt'].replace('Z','+00:00')) - __import__('datetime').datetime.now(__import__('datetime').timezone.utc)).total_seconds() / 86400)")"
R=$(call POST "/api/platform/tenants/$TRIAL/trial" "$SA" "$START"); expect "trial: one per business" "409 trial_already_used" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
R=$(call POST "/api/platform/tenants/$ORG/trial" "$SA" "$START"); expect "trial: never over a paid plan" "409 paid_plan" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
R=$(call GET "/api/platform/tenants/$TRIAL" "$SUP"); expect "trial: the detail shows it" "trial True True" "$(echo "$R" | field "d['status']") $(echo "$R" | field "d['trial']['endsAt'] is not None") $(echo "$R" | field "d['trial']['used']")"
# Two days left: the 3-day notice is due, once.
$PSQL -c "UPDATE tenant_subscription SET trial_ends_at = date_trunc('milliseconds', now() + interval '2 days') WHERE organization_id = '$TRIAL'" > /dev/null
R=$(call POST /api/platform/trials/run "$SUP"); expect "trial: soporte cannot run the job" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call POST /api/platform/trials/run "$SA"); expect "trial: superadmin runs the job, nothing fails" "200 0" "$(echo "$R" | code) $(echo "$R" | field "d['failed']")"
call POST /api/platform/trials/run "$SA" > /dev/null
expect "trial: the 3-day notice is queued once, to the owner" "1 owner$S@t.co" "$($PSQL -c "SELECT count(*) || ' ' || max(recipient) FROM notification WHERE tenant_id = '$TRIAL' AND idempotency_key LIKE 'trial:%:notice-3d'")"
expect "trial: the notice says the days actually left" 1 "$($PSQL -c "SELECT count(*) FROM notification WHERE tenant_id = '$TRIAL' AND subject = 'Tu prueba de trial termina en 2 días'")"
# Ended: moved to the free plan, with the job in its history.
$PSQL -c "UPDATE tenant_subscription SET trial_ends_at = date_trunc('milliseconds', now() - interval '1 minute') WHERE organization_id = '$TRIAL'" > /dev/null
call POST /api/platform/trials/run "$SA" > /dev/null
R=$(call GET "/api/platform/tenants/$TRIAL" "$SUP"); expect "trial: ended on the free plan" "active gratis None True system:trials" "$(echo "$R" | field "d['status']") $(echo "$R" | field "d['plan']['code']") $(echo "$R" | field "d['trial']['endsAt']") $(echo "$R" | field "d['trial']['used']") $(echo "$R" | field "d['subscriptionHistory'][0]['actor']")"
# With `block`, an ended trial turns read-only instead.
BLOCK="{\"days\":7,\"onExpiry\":\"block\",\"freePlanId\":\"$FREE\"}"
R=$(call PUT /api/platform/trial-policy "$SA" "$BLOCK"); expect "trial: policy set to block" 200 "$(echo "$R" | code)"
expect "trial: second business on trial" 200 "$(call POST "/api/platform/tenants/$TRIAL2/trial" "$SA" "$START" | code)"
$PSQL -c "UPDATE tenant_subscription SET trial_ends_at = date_trunc('milliseconds', now() - interval '1 minute') WHERE organization_id = '$TRIAL2'" > /dev/null
call POST /api/platform/trials/run "$SA" > /dev/null
R=$(call GET "/api/platform/tenants/$TRIAL2" "$SUP"); expect "trial: ended read-only on the free plan, audited" "suspended gratis system:trials" "$(echo "$R" | field "d['status']") $(echo "$R" | field "d['plan']['code']") $(echo "$R" | field "d['statusHistory'][0]['actor']")"
expect "trial: put back the seeded policy" 200 "$(call PUT /api/platform/trial-policy "$SA" "$SEEDED" | code)"

# SA-05: assisted business creation from a template and a plan; the new owner sets a password from the emailed link.
biz(){ python3 -c "import json,sys;print(json.dumps(dict(name=sys.argv[1],slug=sys.argv[2],ownerEmail=sys.argv[3],ownerName='Dueña',templateKey=sys.argv[4],planId=sys.argv[5],trial=sys.argv[6]=='1',reason='vendido')))" "$@"; }
NEW_OWNER="biz$S@t.co"
BIZ=$(biz "Barbería $S" "biz-$S" "$NEW_OWNER" barberia "$PLAN" 0)
R=$(call POST /api/platform/tenants "$SUP" "$BIZ"); expect "business: soporte cannot create one" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call POST /api/platform/tenants "$SA" "$BIZ"); expect "business: superadmin creates it, the owner is new and emailed" "201 False sent" "$(echo "$R" | code) $(echo "$R" | field "d['ownerHasPassword']") $(echo "$R" | field "d['email']")"
BIZ_ID=$(echo "$R" | field "d['tenantId']")
R=$(call POST /api/platform/tenants "$SA" "$BIZ"); expect "business: the slug is unique" "409 slug_taken" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
NO_TPL=$(biz X "biz2-$S" "x$S@t.co" "nope-$S" "$PLAN" 0)
R=$(call POST /api/platform/tenants "$SA" "$NO_TPL"); expect "business: unknown template" 404 "$(echo "$R" | code)"
BAD_EMAIL=$(biz X "biz2-$S" not-an-email barberia "$PLAN" 0)
R=$(call POST /api/platform/tenants "$SA" "$BAD_EMAIL"); expect "business: a bad email is named" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'ownerEmail' in d['message']")"
R=$(call GET "/api/platform/tenants/$BIZ_ID" "$SUP"); expect "business: type, plan and owner as chosen" "barberia e2e-$S biz$S@t.co owner active" "$(echo "$R" | field "d['vertical']") $(echo "$R" | field "d['plan']['code']") $(echo "$R" | field "d['staff'][0]['email']") $(echo "$R" | field "d['staff'][0]['role']") $(echo "$R" | field "d['status']")"
expect "business: the template's services are in its catalog" True "$($PSQL -c "SELECT count(*) > 0 FROM service WHERE tenant_id = '$BIZ_ID'" | sed 's/t/True/;s/f/False/')"
expect "business: it points to the template's current version" 1 "$($PSQL -c "SELECT count(*) FROM tenant_account a JOIN vertical_template t ON t.current_version_id = a.template_version_id WHERE a.organization_id = '$BIZ_ID'")"
expect "business: the owner got the invitation" 1 "$(mail_count_subject "$NEW_OWNER" "está listo en CitasSaaS")"
ILINK=$(mail_reset_link "$NEW_OWNER") || ILINK=''
R=$(curl -s -m 30 -i "$ILINK")
ITOKEN=$(echo "$R" | grep -i '^location:' | python3 -c "import sys,urllib.parse;print(urllib.parse.parse_qs(urllib.parse.urlparse(sys.stdin.read().split(':',1)[1].strip()).query).get('token',[''])[0])")
expect "business: the link opens the web page to set the password" 1 "$(echo "$R" | grep -ic "^location: $WEB/restablecer-contrasena?token=")"
SETPW="{\"newPassword\":\"ownerpass1234\",\"token\":\"$ITOKEN\"}"
expect "business: the owner sets a password" 200 "$(curl -s -m 30 -o /dev/null -w '%{http_code}' -X POST "$B/api/auth/reset-password" -H "$J" -H "$O" -d "$SETPW")"
SIGNIN="{\"email\":\"$NEW_OWNER\",\"password\":\"ownerpass1234\"}"
expect "business: and signs in" 200 "$(curl -s -m 30 -o /dev/null -w '%{http_code}' -X POST "$B/api/auth/sign-in/email" -H "$J" -H "$O" -d "$SIGNIN")"
expect "business: the used link no longer works" 400 "$(curl -s -m 30 -o /dev/null -w '%{http_code}' -X POST "$B/api/auth/reset-password" -H "$J" -H "$O" -d "$SETPW")"
R=$(call POST "/api/platform/tenants/$BIZ_ID/owner-invitation" "$SUP"); expect "business: soporte cannot email the owner again" 403 "$(echo "$R" | code)"
R=$(call POST "/api/platform/tenants/$BIZ_ID/owner-invitation" "$SA"); expect "business: emailed again, now to sign in" "200 True sent" "$(echo "$R" | code) $(echo "$R" | field "d['ownerHasPassword']") $(echo "$R" | field "d['email']")"
expect "business: the email sent again does not say staff created it" 1 "$(mail_count_subject "$NEW_OWNER" "Tu acceso a")"
R=$(call POST "/api/platform/tenants/nope-$S/owner-invitation" "$SA"); expect "business: unknown tenant" 404 "$(echo "$R" | code)"
# An account nobody verified is not made owner; nothing is created.
curl -s -m 30 -o /dev/null -X POST "$B/api/auth/sign-up/email" -H "$J" -H "$O" -d "{\"email\":\"unverified$S@t.co\",\"password\":\"password1234\",\"name\":\"x\"}"
UNVERIFIED=$(biz "Otro $S" "biz5-$S" "unverified$S@t.co" barberia "$PLAN" 0)
R=$(call POST /api/platform/tenants "$SA" "$UNVERIFIED"); expect "business: an unverified account is not made owner" "409 owner_unverified 0" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']") $($PSQL -c "SELECT count(*) FROM organization WHERE slug = 'biz5-$S'")"
# An owner who already has an account, and a business that starts on trial.
EXISTING=$(biz "Consultorio $S" "biz3-$S" "OWNER$S@t.co" consultorio "$PLAN" 1)
R=$(call POST /api/platform/tenants "$SA" "$EXISTING"); expect "business: an existing account becomes owner" "201 True" "$(echo "$R" | code) $(echo "$R" | field "d['ownerHasPassword']")"
R=$(call GET "/api/platform/tenants/$(echo "$R" | field "d['tenantId']")" "$SUP"); expect "business: started on trial" "trial True owner$S@t.co" "$(echo "$R" | field "d['status']") $(echo "$R" | field "d['trial']['used']") $(echo "$R" | field "d['staff'][0]['email']")"

# SA-17: global providers, credentials sealed, and a real test send (SMTP to Mailpit). Left disabled: no queue uses them.
MAILPIT_PROVIDER="{\"kind\":\"smtp\",\"name\":\"Mailpit $S\",\"settings\":{\"host\":\"localhost\",\"port\":\"1025\",\"from\":\"pruebas@citas.test\"},\"secrets\":{},\"priority\":9,\"enabled\":false}"
R=$(call POST /api/platform/providers "$SUP" "$MAILPIT_PROVIDER"); expect "providers: soporte cannot add one" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call POST /api/platform/providers "$SA" "$MAILPIT_PROVIDER"); expect "providers: superadmin adds SMTP" "201 email" "$(echo "$R" | code) $(echo "$R" | field "d['channel']")"
SMTP_ID=$(echo "$R" | field "d['id']")
TEST_TO="{\"to\":\"provider$S@t.co\"}"
R=$(call POST "/api/platform/providers/$SMTP_ID/test" "$SA" "$TEST_TO"); expect "providers: the test send goes through" "200 True" "$(echo "$R" | code) $(echo "$R" | field "d['ok']")"
expect "providers: and arrives" 1 "$(mail_count_subject "provider$S@t.co" "Prueba de CitasSaaS")"
R=$(call POST "/api/platform/providers/$SMTP_ID/test" "$SUP" "$TEST_TO"); expect "providers: soporte cannot test" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
SECRET="e2e-secret-$S-password"
WITH_SECRET="{\"kind\":\"smtp\",\"name\":\"Auth $S\",\"settings\":{\"host\":\"localhost\",\"port\":\"1025\",\"from\":\"a@b.test\"},\"secrets\":{\"user\":\"mailer\",\"password\":\"$SECRET\"},\"priority\":9,\"enabled\":false}"
R=$(call POST /api/platform/providers "$SA" "$WITH_SECRET"); expect "providers: credentials come back as a hint only, none of a password" "201 ••• False" "$(echo "$R" | code) $(echo "$R" | field "d['secretHints']['password']") $(echo "$R" | sed '$d' | python3 -c "import sys;print('$SECRET' in sys.stdin.read())")"
AUTH_ID=$(echo "$R" | field "d['id']")
expect "providers: stored sealed, never in clear" "0 1" "$($PSQL -c "SELECT count(*) FROM platform_provider WHERE secrets LIKE '%$SECRET%'") $($PSQL -c "SELECT count(*) FROM platform_provider WHERE id = '$AUTH_ID' AND secrets LIKE 'v1.%'")"
R=$(call GET /api/platform/providers "$SUP"); expect "providers: soporte lists them, no credential in the answer" "200 False" "$(echo "$R" | code) $(echo "$R" | sed '$d' | python3 -c "import sys;print('$SECRET' in sys.stdin.read())")"
KEEP="{\"kind\":\"smtp\",\"name\":\"Auth $S\",\"settings\":{\"host\":\"localhost\",\"port\":\"1025\",\"from\":\"a@b.test\"},\"priority\":8,\"enabled\":false}"
R=$(call PUT "/api/platform/providers/$AUTH_ID" "$SA" "$KEEP"); expect "providers: a change without credentials keeps them" "200 8 •••" "$(echo "$R" | code) $(echo "$R" | field "d['priority']") $(echo "$R" | field "d['secretHints']['password']")"
MOVE="{\"kind\":\"smtp\",\"name\":\"Auth $S\",\"settings\":{\"host\":\"evil.example\",\"port\":\"1025\",\"from\":\"a@b.test\"},\"priority\":8,\"enabled\":false}"
R=$(call PUT "/api/platform/providers/$AUTH_ID" "$SA" "$MOVE"); expect "providers: another server without the credentials is refused, the stored ones stay put" "400 True localhost" "$(echo "$R" | code) $(echo "$R" | field "'secrets are required' in d['message']") $($PSQL -c "SELECT settings->>'host' FROM platform_provider WHERE id = '$AUTH_ID'")"
R=$(call GET "/api/platform/providers/$AUTH_ID/history" "$SUP"); expect "providers: every change recorded" "200 2 sa$S@t.co" "$(echo "$R" | code) $(echo "$R" | field "len(d)") $(echo "$R" | field "d[0]['actor']")"
SMS="{\"kind\":\"twilio\",\"name\":\"SMS $S\",\"settings\":{\"accountSid\":\"AC123\",\"from\":\"+15005550006\"},\"secrets\":{\"authToken\":\"token-$S\"},\"priority\":9,\"enabled\":false}"
SMS_ID=$(call POST /api/platform/providers "$SA" "$SMS" | field "d['id']")
LOCAL_NUMBER='{"to":"0991234567"}'
R=$(call POST "/api/platform/providers/$SMS_ID/test" "$SA" "$LOCAL_NUMBER"); expect "providers: an SMS test needs an international number" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'international' in d['message']")"
S3="{\"kind\":\"s3\",\"name\":\"S3 $S\",\"settings\":{\"bucket\":\"b\",\"region\":\"us-east-1\"},\"secrets\":{\"accessKeyId\":\"AK\",\"secretAccessKey\":\"SK\"},\"priority\":9,\"enabled\":false}"
S3_ID=$(call POST /api/platform/providers "$SA" "$S3" | field "d['id']")
R=$(call POST "/api/platform/providers/$S3_ID/test" "$SA" "$TEST_TO"); expect "providers: storage has no test send yet" "409 not_testable" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
BAD="{\"kind\":\"resend\",\"name\":\"R\",\"settings\":{},\"secrets\":{\"apiKey\":\"re_x\"},\"priority\":1,\"enabled\":false}"
R=$(call POST /api/platform/providers "$SA" "$BAD"); expect "providers: a missing field is named" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'settings.from' in d['message']")"

# --- SA-18: subscription payments, masked for soporte ---
FIN=$(staff_session "fin$S@t.co" finanzas "$SA")
# The letter before 7654 splits the digits: $S7654 alone is 13+ digits and passes Luhn one time in ten, so it is refused as a card number.
PAY="{\"amountCents\":1900,\"currency\":\"usd\",\"method\":\"transfer\",\"paidOn\":\"2026-12-01\",\"reference\":\"TRX-$S-A7654\",\"payerName\":\"Payer $S\",\"note\":\"from Payer $S\"}"
R=$(call POST "/api/platform/tenants/$ORG/payments" "$SUP" "$PAY"); expect "payments: soporte cannot record" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call POST "/api/platform/tenants/$ORG/payments" "$OWNER" "$PAY"); expect "payments: tenant owner is not staff" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
R=$(call POST "/api/platform/tenants/$ORG/payments" "$FIN" "$PAY"); expect "payments: finanzas records" "201 USD Payer $S" "$(echo "$R" | code) $(echo "$R" | field "d['currency']") $(echo "$R" | field "d['payerName']")"
PAY_ID=$(echo "$R" | field "d['id']")
R=$(call POST "/api/platform/tenants/$ORG/payments" "$SA" "${PAY/TRX-$S-A7654/trx $S a7654}"); expect "payments: the same transfer twice, typed another way" "409 payment_reference_taken" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
R=$(call POST "/api/platform/tenants/$ORG/payments" "$FIN" "${PAY/TRX-$S-A7654/4111 1111 1111 1111}"); expect "payments: a card number is refused" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'card number' in d['message']")"
R=$(call POST "/api/platform/tenants/$ORG/payments" "$FIN" "${PAY/1900/0}"); expect "payments: invalid amount is named" "400 True" "$(echo "$R" | code) $(echo "$R" | field "'amountCents' in d['message']")"
R=$(call POST "/api/platform/tenants/nope-$S/payments" "$FIN" "$PAY"); expect "payments: unknown tenant" "404 Not found" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
VOID="{\"reason\":\"Payer $S typo\"}"
R=$(call POST "/api/platform/tenants/$ORG/payments/$PAY_ID/void" "$SUP" "$VOID"); expect "payments: soporte cannot void" "403 Forbidden" "$(echo "$R" | code) $(echo "$R" | field "d['statusMessage']")"
expect "payments: finanzas voids" 200 "$(call POST "/api/platform/tenants/$ORG/payments/$PAY_ID/void" "$FIN" "$VOID" | code)"
R=$(call POST "/api/platform/tenants/$ORG/payments/$PAY_ID/void" "$FIN" "$VOID"); expect "payments: voided once" "409 payment_already_voided" "$(echo "$R" | code) $(echo "$R" | field "d['data']['code']")"
R=$(call GET "/api/platform/tenants/$ORG/payments" "$SUP")
expect "payments: soporte sees them masked" "200 masked 1900 7654" "$(echo "$R" | code) $(echo "$R" | field "d['visibility']") $(echo "$R" | field "d['items'][0]['amountCents']") $(echo "$R" | field "d['items'][0]['referenceLast4']")"
expect "payments: no payer or full reference anywhere in soporte's answer" 0 "$(echo "$R" | grep -c "Payer $S\|TRX$S")"
R=$(call GET "/api/platform/tenants/$ORG/payments" "$FIN"); expect "payments: finanzas sees the full reference" "full TRX${S}A7654" "$(echo "$R" | field "d['visibility']") $(echo "$R" | field "d['items'][0]['reference']")"
R=$(call GET "/api/platform/tenants/$ORG/payments" "$OWNER"); expect "payments: the owner cannot list them" 403 "$(echo "$R" | code)"
R=$(call GET "/api/platform/tenants/$ORG/payments"); expect "payments: no session" 401 "$(echo "$R" | code)"

[ "$FAIL" = 0 ] && echo "e2e-platform: all passed" || { echo "e2e-platform: FAILED"; exit 1; }
