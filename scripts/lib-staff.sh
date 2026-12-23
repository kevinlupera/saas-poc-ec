# Sourced by e2e scripts that need platform staff (after lib-auth.sh). Staff sessions need TOTP 2FA (issue #17).
# Needs the owner DATABASE_URL for `db:superadmin`. Forges client IPs (dev trusts x-forwarded-for): /two-factor/*
# allows 3 tries per 10 s per IP.
STAFF_PW=password1234
staff_post(){ curl -s -m 30 -i -X POST "$B/api/auth/$1" -H "$J" -H "$O" -H "x-forwarded-for: 10.8.$((RANDOM % 250)).$((RANDOM % 250))" ${3:+-H "cookie: $3"} -d "$2"; }
# Current TOTP code (RFC 6238, SHA-1, 6 digits, 30 s) for a base32 secret; $2 = step offset.
totp(){ python3 - "$1" "${2:-0}" <<'PY'
import base64, hmac, struct, sys, time
key = base64.b32decode(sys.argv[1].upper() + '=' * (-len(sys.argv[1]) % 8))
mac = hmac.digest(key, struct.pack('>Q', int(time.time()) // 30 + int(sys.argv[2])), 'sha1')
o = mac[-1] & 15
print('%06d' % ((struct.unpack('>I', mac[o:o + 4])[0] & 0x7fffffff) % 1000000))
PY
}
# Session cookie of a new staff member with 2FA enrolled. $1 email, $2 role, $3 superadmin cookie (not for superadmin).
staff_session(){
  local email=$1 role=$2 admin=${3:-} c r secret uid
  c=$(verified_signup "$email") || return 1
  if [ "$role" = superadmin ]; then
    pnpm --silent --filter @saas/db db:superadmin "$email" > /dev/null || return 1
  else
    uid=$(curl -s -m 30 "$B/api/me" -H "$O" -H "cookie: $c" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
    staff_post admin/set-role "{\"userId\":\"$uid\",\"role\":\"$role\"}" "$admin" > /dev/null
  fi
  c=$(staff_post sign-in/email "{\"email\":\"$email\",\"password\":\"$STAFF_PW\"}" | cookies)
  r=$(staff_post two-factor/enable "{\"password\":\"$STAFF_PW\"}" "$c")
  secret=$(echo "$r" | python3 -c "import json,sys,urllib.parse as u;d=json.loads(sys.stdin.read().split('\r\n\r\n',1)[-1]);print(u.parse_qs(u.urlparse(d['totpURI']).query)['secret'][0])") || return 1
  r=$(staff_post two-factor/verify-totp "{\"code\":\"$(totp "$secret")\"}" "$c")
  echo "$r" | cookies
}
