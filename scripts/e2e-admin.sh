#!/usr/bin/env bash
# Platform staff over HTTP (issue #17): superadmin bootstrap, mandatory TOTP 2FA, Better Auth /admin/* gated on 2FA,
# role changes revoke sessions, soporte has no staff management.
# Needs apps/api on :3001 or API_BASE, migrated Postgres (owner DATABASE_URL for db:superadmin) and Mailpit.
set -u
. "$(dirname "$0")/lib-auth.sh"
S=$RANDOM$RANDOM; ADMIN="admin$S@t.co"; STAFF="staff$S@t.co"; PW=password1234; FAIL=0
expect(){ if [ "$2" = "$3" ]; then echo "ok   $1 ($2)"; else echo "FAIL $1: expected '$2', got '$3'"; FAIL=1; fi; }
status(){ head -1 | awk '{print $2}'; }
body(){ python3 -c "import sys;print(sys.stdin.read().split('\r\n\r\n',1)[-1])"; }
field(){ python3 -c "import json,sys;d=json.loads(sys.stdin.read().split('\r\n\r\n',1)[-1] or 'null');print(eval(sys.argv[1],{'d':d}))" "$1"; }
# Each call from its own forged client IP (dev trusts x-forwarded-for): /two-factor/* allows 3 tries per 10 s per IP.
post(){ curl -s -m 30 -i -X POST "$B/api/auth/$1" -H "$J" -H "$O" -H "x-forwarded-for: 10.9.$((RANDOM % 250)).$((RANDOM % 250))" ${3:+-H "cookie: $3"} -d "$2"; }
get(){ curl -s -m 30 -i "$B$1" -H "$O" ${2:+-H "cookie: $2"}; }
me(){ get /api/me "$1" | field "(d or {}).get('$2')"; }
signin(){ post sign-in/email "{\"email\":\"$1\",\"password\":\"$PW\"}"; }
# Current TOTP code (RFC 6238, SHA-1, 6 digits, 30 s) for a base32 secret; $2 = step offset.
totp(){ python3 - "$1" "${2:-0}" <<'PY'
import base64, hmac, struct, sys, time
key = base64.b32decode(sys.argv[1].upper() + '=' * (-len(sys.argv[1]) % 8))
mac = hmac.digest(key, struct.pack('>Q', int(time.time()) // 30 + int(sys.argv[2])), 'sha1')
o = mac[-1] & 15
print('%06d' % ((struct.unpack('>I', mac[o:o + 4])[0] & 0x7fffffff) % 1000000))
PY
}
superadmin(){ pnpm --silent --filter @saas/db db:superadmin "$1" > /dev/null; }

# Bootstrap: a verified account becomes superadmin; its open sessions die.
C=$(verified_signup "$ADMIN")
superadmin "$ADMIN"; expect "db:superadmin succeeds" 0 $?
expect "bootstrap revokes existing sessions" 401 "$(get /api/me "$C" | status)"

# Staff without 2FA: a session, but no platform access and no /admin/*.
C=$(signin "$ADMIN" | cookies)
expect "staff without 2FA: 2FA required" True "$(me "$C" twoFactorRequired)"
expect "staff without 2FA: no platform role" None "$(me "$C" platformRole)"
R=$(get /api/auth/admin/list-users "$C"); expect "staff without 2FA: /admin/list-users forbidden" "403 PLATFORM_STAFF_ONLY" "$(echo "$R" | status) $(echo "$R" | field "(d or {}).get('code')")"
OTHER=$(signin "$ADMIN" | cookies)  # e.g. another device, opened before enrollment

# Enroll TOTP: enable (password), then the first code verifies it.
R=$(post two-factor/enable "{\"password\":\"$PW\"}" "$C")
expect "enable 2FA" 200 "$(echo "$R" | status)"
SECRET=$(echo "$R" | field "__import__('urllib.parse').parse.parse_qs(__import__('urllib.parse').parse.urlparse(d['totpURI']).query)['secret'][0]")
BACKUP=$(echo "$R" | field "d['backupCodes'][0]")
BACKUP2=$(echo "$R" | field "d['backupCodes'][1]")
R=$(post two-factor/verify-totp '{"code":"000000"}' "$C"); expect "wrong code rejected" "401 INVALID_CODE" "$(echo "$R" | status) $(echo "$R" | field "(d or {}).get('code')")"
R=$(post two-factor/verify-totp "{\"code\":\"$(totp "$SECRET")\"}" "$C")
expect "first code verifies 2FA" 200 "$(echo "$R" | status)"
N=$(echo "$R" | cookies); [ -n "$N" ] && C="$N"
expect "after 2FA: superadmin" superadmin "$(me "$C" platformRole)"
expect "enrollment signs out sessions that never passed 2FA" 401 "$(get /api/me "$OTHER" | status)"
expect "after 2FA: /admin/list-users allowed" 200 "$(get /api/auth/admin/list-users "$C" | status)"

# Sign-in now stops at the second factor.
R=$(signin "$ADMIN")
expect "sign-in asks for 2FA" True "$(echo "$R" | field "d.get('twoFactorRedirect')")"
P=$(echo "$R" | cookies)
expect "password alone gives no platform access" 401 "$(get /api/me "$P" | status)"
R=$(post two-factor/verify-totp "{\"code\":\"$(totp "$SECRET" 1)\"}" "$P")
expect "code completes sign-in" 200 "$(echo "$R" | status)"
C=$(echo "$R" | cookies)
expect "2FA session is superadmin" superadmin "$(me "$C" platformRole)"
# Lost authenticator: a backup code completes the sign-in once.
P=$(signin "$ADMIN" | cookies)
R=$(post two-factor/verify-backup-code "{\"code\":\"$BACKUP\"}" "$P")
expect "backup code completes sign-in" 200 "$(echo "$R" | status)"
expect "backup-code session is superadmin" superadmin "$(me "$(echo "$R" | cookies)" platformRole)"
P=$(signin "$ADMIN" | cookies)
R=$(post two-factor/verify-backup-code "{\"code\":\"$BACKUP\"}" "$P"); expect "a backup code works only once" "401 INVALID_BACKUP_CODE" "$(echo "$R" | status) $(echo "$R" | field "(d or {}).get('code')")"
# "Trust this device" never skips the second factor for staff.
P=$(signin "$ADMIN" | cookies)
R=$(post two-factor/verify-backup-code "{\"code\":\"$BACKUP2\",\"trustDevice\":true}" "$P")
expect "staff 2FA with trustDevice completes sign-in" 200 "$(echo "$R" | status)"
T=$(echo "$R" | cookies)
R=$(post sign-in/email "{\"email\":\"$ADMIN\",\"password\":\"$PW\"}" "$T")
expect "staff trusted device still asks for 2FA" True "$(echo "$R" | field "d.get('twoFactorRedirect')")"
# A device a user trusted before db:superadmin promoted them stops skipping the second factor.
PROMOTED="promoted$S@t.co"
U=$(verified_signup "$PROMOTED")
R=$(post two-factor/enable "{\"password\":\"$PW\"}" "$U")
USECRET=$(echo "$R" | field "__import__('urllib.parse').parse.parse_qs(__import__('urllib.parse').parse.urlparse(d['totpURI']).query)['secret'][0]")
post two-factor/verify-totp "{\"code\":\"$(totp "$USECRET")\"}" "$U" > /dev/null
P=$(signin "$PROMOTED" | cookies)
T=$(post two-factor/verify-totp "{\"code\":\"$(totp "$USECRET" 1)\",\"trustDevice\":true}" "$P" | cookies)
R=$(post sign-in/email "{\"email\":\"$PROMOTED\",\"password\":\"$PW\"}" "$T")
expect "a user's trusted device skips 2FA (before promotion)" None "$(echo "$R" | field "d.get('twoFactorRedirect')")"
# A sign-in through a trusted device renews its cookie: keep the new one.
T=$(echo "$R" | cookies)
superadmin "$PROMOTED"
R=$(post sign-in/email "{\"email\":\"$PROMOTED\",\"password\":\"$PW\"}" "$T")
expect "db:superadmin forgets the devices the user trusted" True "$(echo "$R" | field "d.get('twoFactorRedirect')")"

# Staff management with Better Auth's admin endpoints.
SC=$(verified_signup "$STAFF")
SID=$(get /api/me "$SC" | field "d['id']")
# "Añadir al equipo" looks the account up by exact email, so a longer email that contains it is never taken instead.
verified_signup "x$STAFF" > /dev/null
R=$(get "/api/auth/admin/list-users?filterField=email&filterOperator=eq&filterValue=$STAFF&limit=1" "$C")
expect "staff lookup by exact email" "200 1 $SID" "$(echo "$R" | status) $(echo "$R" | field "d['total']") $(echo "$R" | field "d['users'][0]['id']")"
R=$(post admin/set-role "{\"userId\":\"$SID\",\"role\":\"owner\"}" "$C")
expect "unknown role rejected" "400 YOU_ARE_NOT_ALLOWED_TO_SET_NON_EXISTENT_VALUE" "$(echo "$R" | status) $(echo "$R" | field "d['code']")"
ME=$(get /api/me "$C" | field "d['id']")
R=$(post admin/set-role "{\"userId\":\"$ME\",\"role\":\"user\"}" "$C")
expect "nobody changes their own role" "400 CANNOT_CHANGE_OWN_ROLE" "$(echo "$R" | status) $(echo "$R" | field "d['code']")"
R=$(post admin/update-user "{\"userId\":\"$ME\",\"data\":{\"role\":\"user\"}}" "$C")
expect "nor through update-user" "400 CANNOT_CHANGE_OWN_ROLE" "$(echo "$R" | status) $(echo "$R" | field "d['code']")"
# Better Auth coerces userId to a string, so the own id inside a list is the own id too.
R=$(post admin/set-role "{\"userId\":[\"$ME\"],\"role\":\"user\"}" "$C")
expect "nor with the own id in a list" "400 CANNOT_CHANGE_OWN_ROLE" "$(echo "$R" | status) $(echo "$R" | field "d['code']")"
R=$(post admin/update-user "{\"userId\":[\"$ME\"],\"data\":{\"role\":\"user\"}}" "$C")
expect "nor through update-user with a list" "400 CANNOT_CHANGE_OWN_ROLE" "$(echo "$R" | status) $(echo "$R" | field "d['code']")"
expect "still superadmin" superadmin "$(me "$C" platformRole)"
expect "a rejected role change signs nobody out" 200 "$(get /api/me "$SC" | status)"
R=$(post admin/set-role "{\"userId\":\"$SID\",\"role\":\"soporte\"}" "$C"); expect "set role soporte" 200 "$(echo "$R" | status)"
expect "role change revokes the user's sessions" 401 "$(get /api/me "$SC" | status)"
SC=$(signin "$STAFF" | cookies)
expect "new soporte must enroll 2FA" True "$(me "$SC" twoFactorRequired)"
R=$(post admin/update-user "{\"userId\":\"$SID\",\"data\":{\"role\":\"finanzas\"}}" "$C"); [ "$(echo "$R" | status)" = 200 ] || echo "$R" | body; expect "role change through update-user" 200 "$(echo "$R" | status)"
expect "update-user role change signs the user out" 401 "$(get /api/me "$SC" | status)"
# The 2FA flag only changes through enrollment: true would skip TOTP, false would undo another staff member's.
R=$(post admin/update-user "{\"userId\":\"$SID\",\"data\":{\"twoFactorEnabled\":true}}" "$C")
expect "update-user cannot set twoFactorEnabled" "400 TWO_FACTOR_FLAG_READ_ONLY" "$(echo "$R" | status) $(echo "$R" | field "d['code']")"
R=$(post admin/update-user "{\"userId\":\"$ME\",\"data\":{\"twoFactorEnabled\":false}}" "$C")
expect "nor clear it" "400 TWO_FACTOR_FLAG_READ_ONLY" "$(echo "$R" | status) $(echo "$R" | field "d['code']")"
R=$(post admin/create-user "{\"email\":\"new$S@t.co\",\"name\":\"n\",\"role\":\"soporte\",\"data\":{\"twoFactorEnabled\":true}}" "$C")
expect "create-user cannot set twoFactorEnabled" "400 TWO_FACTOR_FLAG_READ_ONLY" "$(echo "$R" | status) $(echo "$R" | field "d['code']")"
expect "still superadmin with 2FA" superadmin "$(me "$C" platformRole)"
# Staff can change their password and sign out their other sessions: the call replaces their own session.
R=$(post change-password "{\"currentPassword\":\"$PW\",\"newPassword\":\"${PW}9\",\"revokeOtherSessions\":true}" "$C")
expect "staff change their password, signing out other sessions" 200 "$(echo "$R" | status)"
C=$(echo "$R" | cookies)
expect "and stay superadmin on the new session" superadmin "$(me "$C" platformRole)"
R=$(get /api/auth/admin/list-users "$(verified_signup "user$S@t.co")"); expect "non-staff cannot use /admin/*" "403 PLATFORM_STAFF_ONLY" "$(echo "$R" | status) $(echo "$R" | field "(d or {}).get('code')")"
R=$(get /api/auth/admin/list-users); expect "no session cannot use /admin/*" "403 PLATFORM_STAFF_ONLY" "$(echo "$R" | status) $(echo "$R" | field "(d or {}).get('code')")"

[ "$FAIL" = 0 ] && echo "e2e-admin: all passed" || { echo "e2e-admin: FAILED"; exit 1; }
