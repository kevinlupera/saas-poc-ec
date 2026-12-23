#!/usr/bin/env bash
# Browser auth contract over HTTP (spec identity/auth-api): sign-up -> verification mail (Mailpit) -> session, sign-in, sign-out, Google start.
# Needs apps/api on :3001 or API_BASE (its NITRO_AUTH_BASE_URL must match), migrated Postgres and Mailpit (docker compose up -d).
# EXPECT_GOOGLE=1 requires Google to be configured; otherwise both modes are accepted and reported.
set -u
. "$(dirname "$0")/lib-auth.sh"
S=$RANDOM$RANDOM; E="auth$S@t.co"; FAIL=0
expect(){ if [ "$2" = "$3" ]; then echo "ok   $1 ($2)"; else echo "FAIL $1: expected '$2', got '$3'"; FAIL=1; fi; }
status(){ head -1 | awk '{print $2}'; }
field(){ python3 -c "import json,sys;d=json.loads(sys.stdin.read().split('\r\n\r\n',1)[-1] or 'null');v=eval(sys.argv[1],{'d':d});print(' '.join(map(str,v)) if isinstance(v,tuple) else v)" "$1"; }
post(){ curl -s -m 30 -i -X POST "$B/api/auth/$1" -H "$J" -H "${3:-$O}" ${4:+-H "cookie: $4"} -d "$2"; }
session(){ curl -s -m 30 "$B/api/auth/get-session" -H "cookie: $1"; }
signin(){ post sign-in/email "{\"email\":\"$1\",\"password\":\"$2\"}"; }

R=$(signup_req "$E")
expect "sign-up accepted" 200 "$(echo "$R" | status)"
expect "sign-up sets no session cookie" "" "$(echo "$R" | cookies)"
expect "sign-up sends one verification mail" 1 "$(mail_link "$E" >/dev/null && mail_count "$E")"

R=$(signup_req "$E")
expect "duplicate email: same status" 200 "$(echo "$R" | status)"
expect "duplicate email: same shape, no token" "['token', 'user'] None" "$(echo "$R" | field "sorted(d), d['token']")"
expect "duplicate email: no session cookie" "" "$(echo "$R" | cookies)"
expect "duplicate email: owner gets one notice (same work as a new sign-up)" 1 "$(mail_count_subject "$E" 'Ya tienes una cuenta')"

R=$(signup_req "short$S@t.co" "1234567")
expect "short password rejected" 400 "$(echo "$R" | status)"
sleep 1; expect "short password sends no mail" 0 "$(mail_count "short$S@t.co")"

R=$(signin "$E" password1234)
expect "unverified sign-in refused" "403 EMAIL_NOT_VERIFIED" "$(echo "$R" | status) $(echo "$R" | field "d['code']")"
expect "unverified sign-in sets no cookie" "" "$(echo "$R" | cookies)"
LINK=$(mail_link "$E" 3) || LINK=''
expect "unverified sign-in resends the mail" 3 "$(mail_count "$E")"

R=$(curl -s -m 30 -i "$(echo "$LINK" | sed 's/token=[^&]*/token=tampered/')")
expect "tampered token: error redirect" 1 "$(echo "$R" | grep -ic '^location:.*error=')"
expect "tampered token: no session" "" "$(echo "$R" | cookies)"

R=$(curl -s -m 30 -i "$LINK"); C=$(echo "$R" | cookies)
expect "verification redirects to the web" 1 "$(echo "$R" | grep -ic "^location: $WEB/verificar-email")"
expect "verification starts a verified session" "$E True" "$(session "$C" | field "d['user']['email'], d['user']['emailVerified']")"

R=$(signin "$E" password1234); C=$(echo "$R" | cookies)
expect "verified sign-in" 200 "$(echo "$R" | status)"
expect "verified sign-in session" "$E" "$(session "$C" | field "d['user']['email']")"

W=$(signin "$E" wrong-password1); U=$(signin "nobody$S@t.co" password1234)
expect "wrong password and unknown email look the same" "$(echo "$W" | status) $(echo "$W" | field "d['code']")" "$(echo "$U" | status) $(echo "$U" | field "d['code']")"

expect "foreign origin with cookies is rejected" 403 "$(post sign-out '{}' 'origin: http://evil.example' "$C" | status)"
expect "session survives the foreign request" "$E" "$(session "$C" | field "d['user']['email']")"
expect "sign-out" 200 "$(post sign-out '{}' "$O" "$C" | status)"
expect "no session after sign-out" None "$(session "$C" | field "d")"

# Password reset: the emailed link lands on the web page with a one-time token.
reset_req(){ post request-password-reset "{\"email\":\"$1\",\"redirectTo\":\"$WEB/restablecer-contrasena\"}"; }
expect "reset request accepted" 200 "$(reset_req "$E" | status)"
expect "unknown email: same answer" 200 "$(reset_req "nobody$S@t.co" | status)"
sleep 1; expect "unknown email: no mail" 0 "$(mail_count "nobody$S@t.co")"
RLINK=$(mail_reset_link "$E") || RLINK=''
expect "reset mail sent" 1 "$([ -n "$RLINK" ] && echo 1 || echo 0)"
R=$(curl -s -m 30 -i "$RLINK")
TOKEN=$(echo "$R" | grep -i '^location:' | python3 -c "import sys,urllib.parse;print(urllib.parse.parse_qs(urllib.parse.urlparse(sys.stdin.read().split(':',1)[1].strip()).query).get('token',[''])[0])")
expect "reset link redirects to the web reset page with a token" 1 "$(echo "$R" | grep -ic "^location: $WEB/restablecer-contrasena?token=")"
C=$(signin "$E" password1234 | cookies)
R=$(post reset-password "{\"newPassword\":\"newpassword123\",\"token\":\"$TOKEN\"}"); [ "$(echo "$R" | status)" = 200 ] || echo "$R" | tail -1; expect "reset with the token" 200 "$(echo "$R" | status)"
expect "reset signs out existing sessions" None "$(session "$C" | field "d")"
expect "old password stops working" 401 "$(signin "$E" password1234 | status)"
expect "new password works" 200 "$(signin "$E" newpassword123 | status)"
R=$(post reset-password "{\"newPassword\":\"another12345\",\"token\":\"$TOKEN\"}")
expect "a reset token works once" "400 INVALID_TOKEN" "$(echo "$R" | status) $(echo "$R" | field "d['code']")"

R=$(post sign-in/social "{\"provider\":\"google\",\"callbackURL\":\"http://evil.example/x\"}")
expect "foreign callback URL rejected" 403 "$(echo "$R" | status)"
R=$(post sign-in/social "{\"provider\":\"google\",\"callbackURL\":\"$WEB/auth/complete\",\"errorCallbackURL\":\"$WEB/login?error=oauth\"}")
if [ "$(echo "$R" | status)" = 200 ]; then
  U=$(echo "$R" | field "d['url']")
  expect "google: authorization URL" accounts.google.com "$(python3 -c "import sys,urllib.parse;print(urllib.parse.urlparse(sys.argv[1]).hostname)" "$U")"
  expect "google: redirect_uri is the API callback" "$B/api/auth/callback/google" "$(python3 -c "import sys,urllib.parse;print(urllib.parse.parse_qs(urllib.parse.urlparse(sys.argv[1]).query)['redirect_uri'][0])" "$U")"
else
  [ "${EXPECT_GOOGLE:-0}" = 1 ] && expect "google configured" 200 "$(echo "$R" | status)"
  expect "google disabled: client error" 4 "$(echo "$R" | status | cut -c1)"
  expect "google disabled: no redirect" None "$(echo "$R" | field "d.get('url')")"
fi
exit $FAIL
