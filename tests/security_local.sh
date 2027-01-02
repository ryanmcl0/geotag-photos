#!/bin/zsh
# Local attack suite for the site's access rules (functions/). Runs the real
# Functions under `wrangler pages dev` on 127.0.0.1 with a throwaway, simulated
# R2 bucket seeded with one dummy object per privacy class (picked from
# functions/photos/private_index.json and web/trips/index.json), then tries to
# reach each class the way an outsider would: no cookie, forged and old-style
# cookies, other host names, See All, posts. Finally restarts without
# CF_COOKIE_SECRET and checks nobody can sign in at all.
#
# The whole attack runs twice: with the site password gate on, and with it off
# (CF_SITE_PASSWORD unset, the public map). Off, anyone gets the public map and
# photos, and every private class must still 404. Both runs happen whichever
# mode .env.deploy is in, so switching the gate either way is tested before it
# happens.
#
#   zsh tests/security_local.sh        (deploy.py runs it before every deploy)
#
# Needs .env.deploy (the real passwords, so the login flows are the real ones).
# Never touches the real bucket or Cloudflare; uses 127.0.0.1, never localhost,
# so no test cookie lands on your own dev session.

set -u
cd "${0:A:h}/.."
[ -f .env.deploy ] || { echo "security_local: .env.deploy missing"; exit 1; }
source .env.deploy
# The runtime version production uses (deploy.py writes it into wrangler.toml).
COMPAT_DATE=$(sed -nE "s/^COMPATIBILITY_DATE = '(.+)'$/\\1/p" deploy.py)
[ -n "$COMPAT_DATE" ] || { echo "security_local: COMPATIBILITY_DATE not found in deploy.py"; exit 1; }
PORT=${SECURITY_TEST_PORT:-8799}
# Always a free port: stop() ends whatever listens on it, and another program's
# answers would be tested instead of ours.
while lsof -ti "tcp:$PORT" -sTCP:LISTEN >/dev/null 2>&1; do PORT=$((PORT+1)); done
B="http://127.0.0.1:$PORT"
TMP=$(mktemp -d)
# Stopping a server = everything started with this run's --persist-to: killing only the
# port's listener (workerd) left the npm and wrangler parents running after every
# run (2026-10-17: ~50 of them had piled up).
trap '{ pkill -f -- "--persist-to $TMP"; kill $(lsof -ti tcp:$PORT -sTCP:LISTEN); } 2>/dev/null; rm -rf "$TMP" web/private-sections/sectest web/private-sections/sectest-nosecret' EXIT
pass=0; fail=0

# The site password the gate-on run signs in with: the live one, or the one kept
# in .env.deploy while the gate is off.
SITE_PW=${CF_SITE_PASSWORD:-${CF_SITE_PASSWORD_SAVED:-}}
QR=${CF_QR_ACCESS_TOKEN:-}

# --- one key per privacy class -------------------------------------------------
python3 - "$TMP/keys" <<'PY' || { echo "security_local: could not pick test keys"; exit 1; }
import json, sys
a = json.load(open('functions/photos/private_index.json'))
idx = json.load(open('web/trips/index.json'))['trips']
public = [t['id'] for t in idx if t.get('public') is not False and t['id'] not in a['private_trips']]
keys = {}
keys['public'] = f"{public[0]}/thumbnails/SECTEST_PUBLIC.webp"
keys['private_trip'] = f"{a['private_trips'][0]}/thumbnails/SECTEST_PRIV.webp"
s = next(s for s, v in a['private_photos'].items() if v and s in public)
keys['private_in_public'] = f"{s}/thumbnails/{a['private_photos'][s][0]}.webp"
keys['private_trip_medium'] = keys['private_trip'].replace('/thumbnails/', '/medium/')
keys['private_in_public_medium'] = keys['private_in_public'].replace('/thumbnails/', '/medium/')
s = next(s for s, v in a['blocked_photos'].items() if v)
keys['blocked'] = f"{s}/display/{a['blocked_photos'][s][0]}.webp"
keys['private_suffix'] = f"{public[0]}-private/thumbnails/SECTEST.webp"
keys['unknown_slug'] = "sectest-unlisted-trip/thumbnails/SECTEST.webp"
keys['state'] = "_state/posts.json"
keys['private_trip_manifest'] = f"/trips/{a['private_trips'][0]}/manifest.json"
keys['public_manifest_all'] = f"/trips/{public[0]}/manifest.all.json"
with open(sys.argv[1], 'w') as f:
    for k, v in keys.items():
        f.write(f"{k} {v}\n")
PY
key(){ awk -v c=$1 '$1==c{print $2}' "$TMP/keys"; }
enc(){ python3 -c "import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))" "$1"; }
PRIVATE_CLASSES=(private_trip private_in_public private_trip_medium private_in_public_medium blocked private_suffix unknown_slug state)

printf 'x' > "$TMP/obj.webp"
for c in public $PRIVATE_CLASSES; do
    npx wrangler r2 object put "$CF_R2_BUCKET/$(key $c)" --file="$TMP/obj.webp" \
        --local --persist-to "$TMP/state" >/dev/null 2>&1 || { echo "security_local: seeding $c failed"; exit 1; }
done

# Two throwaway private sections: one with a password, and one whose password was
# never set, which has to stay shut.
SECTION_PW=$(openssl rand -hex 16)
for d in sectest sectest-nosecret; do
    mkdir -p "web/private-sections/$d"
    echo '<!doctype html><title>x</title>SECTION_CONTENT' > "web/private-sections/$d/index.html"
    echo '{"x":"SECTION_CONTENT"}' > "web/private-sections/$d/data.json"
done

# The server runs in a folder of its own, made of links to the site: it needs its own
# .dev.vars (see tools/dev_vars.sh), and must not read the one serve.sh keeps here.
source tools/dev_vars.sh
RUN="$TMP/site"; mkdir -p "$RUN"
ln -s "$PWD/web" "$PWD/functions" "$RUN/"; cp wrangler.toml "$RUN/"
CF_SECTION_SECTEST_PASSWORD=$SECTION_PW

start(){   # start <cookie key: yes|no> <site gate: on|off>
    local names=(CF_ALL_PASSWORD CF_POSTS_PASSWORD CF_SECTION_SECTEST_PASSWORD) CF_SITE_PASSWORD=$SITE_PW
    [ "$1" = yes ] && names+=(CF_COOKIE_SECRET)
    [ "$2" = on ] && names+=(CF_SITE_PASSWORD)
    [ -n "$QR" ] && names+=(CF_QR_ACCESS_TOKEN)
    write_dev_vars "$RUN/.dev.vars" $names || exit 1
    (cd "$RUN" && npx wrangler pages dev web --compatibility-date="$COMPAT_DATE" --ip 127.0.0.1 --port "$PORT" \
        --persist-to "$TMP/state" > "$TMP/wrangler.log" 2>&1 &)
    for i in $(seq 1 60); do curl -s -o /dev/null "$B/robots.txt" && return 0; sleep 1; done
    echo "security_local: wrangler did not start"; tail -20 "$TMP/wrangler.log"; exit 1
}
stop(){ { pkill -f -- "--persist-to $TMP"; kill $(lsof -ti tcp:$PORT -sTCP:LISTEN); } 2>/dev/null; sleep 2; }

# The passwords curl sends come from files, for the same reason.
( umask 077; mkdir "$TMP/pw"
  printf %s "$CF_ALL_PASSWORD" > "$TMP/pw/all"; printf %s "$CF_POSTS_PASSWORD" > "$TMP/pw/posts"
  printf %s "${SITE_PW:-anything}" > "$TMP/pw/site"; printf %s "$QR" > "$TMP/pw/qr" )

# expect <label> <allowed codes, e.g. 404|302> curl-args...
expect(){
    local label=$1 want=$2; shift 2
    local got=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$@")
    if [[ "$got" =~ ^($want)$ ]]; then pass=$((pass+1))
    else fail=$((fail+1)); printf '  ✗ %-62s got %s, want %s\n' "$label" "$got" "$want"; fi
}
# shows <label> <yes|no> curl-args...: whether the answer holds a section's content
shows(){
    local label=$1 want=$2 got=no; shift 2
    curl -s --max-time 20 "$@" | grep -q SECTION_CONTENT && got=yes
    if [ $got = $want ]; then pass=$((pass+1))
    else fail=$((fail+1)); printf '  ✗ %-62s content shown: %s, want %s\n' "$label" "$got" "$want"; fi
}
# no_cookie <label> <jar>: the jar must not hold a site_auth cookie
no_cookie(){
    if grep -q site_auth "$2" 2>/dev/null; then fail=$((fail+1)); echo "  ✗ $1: a site_auth cookie was issued"
    else pass=$((pass+1)); fi
}
photo(){ echo "$B/photos/$(enc "$(key $1)" | sed 's#%2F#/#g')"; }
# The same photo's own page, /photo/<trip>/<name> (functions/photo).
photo_page(){ local k=$(key $1); echo "$B/photo/$(enc "${k%%/*}")/$(enc "$(basename "$k" | sed 's/\.[a-z]*$//')")"; }
# same_page <label> <address> <other address> curl-args...: both give the very same answer
same_page(){
    local label=$1 a=$2 b=$3; shift 3
    if [ "$(curl -s --max-time 20 -w '%{http_code}' "$@" "$a")" = "$(curl -s --max-time 20 -w '%{http_code}' "$@" "$b")" ]; then pass=$((pass+1))
    else fail=$((fail+1)); printf '  ✗ %-62s answers differ\n' "$label"; fi
}

# Private sections. $1 = label, $2 = jar signed in to everything else on the site.
# Their own address for the sign-in counter, so this doesn't use up the suite's.
sections(){
    local M=$1 ALL=$2 J="$TMP/jar-section" IP='CF-Connecting-IP: 192.0.2.7' p; rm -f "$J"
    for p in /sectest /sectest/ /sectest/index.html /sectest/data.json /sectest/not-there.json \
             //sectest/data.json /%73ectest/data.json /sectest%2Fdata.json /sectest//data.json; do
        expect "$M section, no cookie: $p" '401' "$B$p"
        shows "$M section, no cookie: $p" no "$B$p"
        expect "$M section, every other cookie: $p" '401' -b "$ALL" "$B$p"
    done
    for d in sectest sectest-nosecret; do
        for p in "/private-sections/$d/" "/private-sections/$d/index.html" "/private-sections/$d/data.json" \
                 "//private-sections/$d/data.json" "/%70rivate-sections/$d/data.json" "/private-sections%2F$d%2Fdata.json" \
                 "/Private-Sections/$d/data.json"; do
            expect "$M section files at $p" '404' -b "$ALL" "$B$p"
        done
    done
    for p in /sectest-nosecret/ /sectest-nosecret/data.json; do
        shows "$M section without a password: $p" no -b "$ALL" "$B$p"
    done
    expect "$M section, sha256 of the password as cookie" '401' \
        -H "Cookie: section_sectest=$(printf %s "$SECTION_PW" | shasum -a 256 | cut -d' ' -f1)" "$B/sectest/"
    expect "$M section, empty cookie" '401' -H 'Cookie: section_sectest=' "$B/sectest/"
    expect "$M section, wrong password" '401' -H "$IP" -c "$J" -d password=wrong "$B/sectest/"
    expect "$M section, no password sent" '401' -H "$IP" -c "$J" -d x=1 "$B/sectest/"
    expect "$M section, right password" '303' -H "$IP" -c "$J" --data-urlencode "password=$SECTION_PW" "$B/sectest/"
    if grep -q "#HttpOnly_127.0.0.1.*/sectest.*section_sectest" "$J"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  ✗ $M section cookie is not HttpOnly and limited to its folder"; fi
    # The section's password is all its visitors need, whether the site gate is on or off...
    shows "$M section, signed in: page" yes -b "$J" "$B/sectest/"
    shows "$M section, signed in: file" yes -b "$J" "$B/sectest/data.json"
    expect "$M section, signed in: no slash" '302' -b "$J" "$B/sectest"
    expect "$M section, signed in: missing file" '404' -b "$J" "$B/sectest/not-there.json"
    expect "$M section, signed in: PUT" '405' -b "$J" -X PUT -d x "$B/sectest/data.json"
    if curl -s -D - -o /dev/null -b "$J" "$B/sectest/data.json" | grep -qi '^cache-control:.*private'; then pass=$((pass+1)); else fail=$((fail+1)); echo "  ✗ $M section file could be stored by the edge cache"; fi
    # ...and opens nothing else.
    local C="Cookie: section_sectest=$(awk '$6=="section_sectest"{print $7}' "$J")"
    expect "$M section cookie: private trip" '302|404' -H "$C" "$(photo private_trip)"
    expect "$M section cookie: /plans/" '302|404' -H "$C" "$B/plans/"
    expect "$M section cookie: files at their own address" '404' -H "$C" "$B/private-sections/sectest/data.json"
}

suite(){   # suite on|off
    local g=$1 M="[gate $1]" J="$TMP/jar-$1"
    local OLD_SITE=$(printf %s "$SITE_PW" | shasum -a 256 | cut -d' ' -f1)
    local OLD_ALL=$(printf %s "$CF_ALL_PASSWORD" | shasum -a 256 | cut -d' ' -f1)
    rm -f "$J"; : > "$J"
    start yes $g

    # Other host names (old deployment addresses, branch aliases, anything else).
    expect "$M host <id>.photo-map-travel.pages.dev" '404' -H 'Host: 1a2b3c4d.photo-map-travel.pages.dev' "$B/"
    expect "$M host branch alias" '404' -H 'Host: some-branch.photo-map-travel.pages.dev' "$(photo public)"
    expect "$M host evil.example" '404' -H 'Host: evil.example' "$(photo public)"
    expect "$M host photo-map-travel.pages.dev redirects" '301' -H 'Host: photo-map-travel.pages.dev' "$B/"

    if [ $g = on ]; then
        # No cookie: everything is behind the login.
        for c in public $PRIVATE_CLASSES; do
            expect "$M no cookie: /photos $c" '302' "$(photo $c)"
        done
        expect "$M no cookie: home page" '302' "$B/"
        expect "$M no cookie: /api/posts" '302|404' "$B/api/posts"
        # Forged / pre-HMAC cookies.
        expect "$M old sha256 site cookie" '302' -H "Cookie: site_auth=$OLD_SITE" "$B/"
        expect "$M old sha256 all cookie" '302' -H "Cookie: site_auth=$OLD_SITE; all_access=$OLD_ALL" "$(photo private_trip)"
        expect "$M empty site cookie" '302' -H 'Cookie: site_auth=' "$B/"
        expect "$M ui twin alone unlocks nothing" '302' -H 'Cookie: all_access_ui=1; posts_ui=1' "$(photo private_trip)"
        expect "$M wrong site password" '302' -X POST -d password=wrong "$B/auth"
        # Signed in with the site password: the visitor below.
        curl -s -o /dev/null -c "$J" -X POST --data-urlencode "password@$TMP/pw/site" "$B/auth"
        expect "$M site: home page" '200' -b "$J" "$B/"
    else
        # No site password: the map is open to everyone, and nothing else is.
        expect "$M home page" '200' "$B/"
        expect "$M /login goes to the map" '302' "$B/login"
        expect "$M old sha256 all cookie" '404' -H "Cookie: all_access=$OLD_ALL" "$(photo private_trip)"
        expect "$M empty all cookie" '404' -H 'Cookie: all_access=' "$(photo private_trip)"
        expect "$M ui twin alone unlocks nothing" '404' -H 'Cookie: all_access_ui=1; posts_ui=1' "$(photo private_trip)"
        # The site login signs nobody in: not the old site password, not a QR invite.
        curl -s -o /dev/null -c "$TMP/j-auth" -X POST --data-urlencode "password@$TMP/pw/site" "$B/auth"
        no_cookie "$M site password" "$TMP/j-auth"
        [ -n "$QR" ] && expect "$M QR token" '401' -X POST --data-urlencode "token@$TMP/pw/qr" "$B/auth-qr"
    fi

    # The visitor: signed in to the site (gate on) or anyone at all (gate off).
    # Public photos load; no private class, gated page, gated file or API does.
    local V="$M visitor"
    expect "$V: public photo" '200' -b "$J" "$(photo public)"
    for c in $PRIVATE_CLASSES; do
        expect "$V: /photos $c" '404' -b "$J" "$(photo $c)"
    done
    # A link to one photo: a hidden photo's page is the one a made-up name gets.
    expect "$V: photo page, public" '200' -b "$J" "$(photo_page public)"
    for c in $PRIVATE_CLASSES; do
        expect "$V: photo page, $c" '404' -b "$J" "$(photo_page $c)"
        same_page "$V: photo page, $c" "$(photo_page $c)" "$B/photo/sectest-no-trip/NOTHING" -b "$J"
        same_page "$V: photo page, $c, from a page" "$(photo_page $c)?from=china/roads" "$B/photo/sectest-no-trip/NOTHING" -b "$J"
    done
    expect "$V: pages behind link codes" '404' -b "$J" "$B/collections/link_pages.json"
    expect "$V: encoded _state" '404' -b "$J" "$B/photos/%5Fstate/posts.json"
    expect "$V: private trip manifest" '404' -b "$J" "$B$(key private_trip_manifest)"
    expect "$V: manifest.all.json" '404' -b "$J" "$B$(key public_manifest_all)"
    expect "$V: gated collection" '404' -b "$J" "$B/collections/search.all.json"
    expect "$V: full cover list" '404' -b "$J" "$B/collections/gallery_covers.all.json"
    expect "$V: manifest.full sidecar" '404' -b "$J" "$B/trips/$(key public_manifest_all | cut -d/ -f3)/manifest.full.zh.json"
    # A post's complete version.
    local BLOG_FULL=$(cd web && ls blogs/*.all.json 2>/dev/null | head -1 | sed 's|^|/|')
    # The asset server decodes escapes and merges slashes before its lookup, so
    # every spelling of a gated file must hit the same gate.
    for p in "$(key private_trip_manifest)" "$(key public_manifest_all)" /collections/search.all.json \
             /collections/videos.all.json /collections/videos.all.zh.json $BLOG_FULL /plans/ /rooftopping /expeditions/ "$(python3 -c "import json;print(json.load(open('functions/photos/private_index.json'))['private_pages'][0]+'.json')")"; do
        for v in $(python3 - "$p" <<'PY'
import sys
p = sys.argv[1]; segs = p.split('/')
first = segs[1]
print('/' + p)                                                  # //x/y
print(p.replace('/', '//', 2).replace('//', '/', 1))            # /x//y
print('/%' + format(ord(first[0]), '02X') + p[2:])              # first letter escaped
if p.count('/') > 1 and not p.endswith('/'):
    i = p.rindex('/'); print(p[:i] + '%2F' + p[i+1:])           # last slash escaped
if '.' in segs[-1]:
    i = p.rindex('.'); print(p[:i] + '%2E' + p[i+1:])           # extension dot escaped
PY
); do
            expect "$V: spelled $v" '302|404' -b "$J" "$B$v"
        done
    done
    for p in /rooftopping /plans/; do expect "$V: $p" '302' -b "$J" "$B$p"; done
    # The Videos page is public, but names none of the private videos.
    expect "$V: /videos" '200' -b "$J" "$B/videos"
    if curl -s -b "$J" "$B/videos" "$B/collections/search.json" | python3 -c "
import json, sys
page = sys.stdin.read()
sys.exit(any(v.get(k) and v[k] in page for v in json.load(open('config/videos.json'))['videos'] for k in ('youtube', 'drive')))"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  ✗ $V: a private video is in the public Videos page or search index"; fi
    expect "$V: /expeditions/" '404' -b "$J" "$B/expeditions/"
    for p in /api/posts /api/people /api/source-index /api/uploads/dtest0000000/thumbnails; do expect "$V: $p" '404' -b "$J" "$B$p"; done
    expect "$V: upload PUT refused" '404' -b "$J" -X PUT -H 'Content-Type: image/webp' --data-binary x "$B/api/uploads/dtest0000000/thumbnails"
    expect "$V: /photos/_uploads hidden" '404' -b "$J" "$B/photos/_uploads/dtest0000000/thumbnails"
    expect "$V: wrong all password" '401' -b "$J" -X POST -d password=wrong "$B/auth-all"
    expect "$V: wrong posts password" '404' -b "$J" -X POST -d password=wrong "$B/auth-posts"

    # See All.
    curl -s -o /dev/null -b "$J" -c "$J" -X POST --data-urlencode "password@$TMP/pw/all" "$B/auth-all"
    if grep -q '#HttpOnly_127.0.0.1.*all_access' "$J"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  ✗ $M all_access cookie is not HttpOnly"; fi
    for c in private_trip private_in_public private_trip_medium private_in_public_medium private_suffix unknown_slug; do
        expect "$M all: /photos $c" '200' -b "$J" "$(photo $c)"
    done
    for c in private_trip private_in_public blocked; do
        expect "$M all: photo page card stays a stranger's, $c" '404' -b "$J" "$(photo_page $c)"
    done
    expect "$M all: blocked stays hidden" '404' -b "$J" "$(photo blocked)"
    expect "$M all: _state stays hidden" '404' -b "$J" "$(photo state)"
    expect "$M all: /rooftopping" '200' -b "$J" "$B/rooftopping"
    expect "$M all: private videos" '200' -b "$J" "$B/collections/videos.all.json"
    expect "$M all: full cover list" '200' -b "$J" "$B/collections/gallery_covers.all.json"
    [ -n "$BLOG_FULL" ] && expect "$M all: complete blog post" '200' -b "$J" "$B$BLOG_FULL"
    expect "$M all: /api/posts still owner-only" '404' -b "$J" "$B/api/posts"
    expect "$M all: /api/uploads still owner-only" '404' -b "$J" "$B/api/uploads/dtest0000000/thumbnails"
    curl -s -o /dev/null -b "$J" -c "$J" -X POST -d tier=all "$B/auth-lock"
    expect "$M after lock: private trip" '404' -b "$J" "$(photo private_trip)"

    # Posts (owner).
    curl -s -o /dev/null -b "$J" -c "$J" -X POST --data-urlencode "password@$TMP/pw/posts" "$B/auth-posts"
    expect "$M posts: /api/posts" '200' -b "$J" "$B/api/posts"
    expect "$M posts: upload PUT" '200' -b "$J" -X PUT -H 'Content-Type: image/webp' --data-binary x "$B/api/uploads/dtest0000000/thumbnails"
    expect "$M posts: upload GET" '200' -b "$J" "$B/api/uploads/dtest0000000/thumbnails"
    expect "$M posts: upload bad type" '415' -b "$J" -X PUT -H 'Content-Type: text/html' --data-binary x "$B/api/uploads/dtest0000000/original"
    expect "$M posts: blocked stays hidden" '404' -b "$J" "$(photo blocked)"
    # Signed in to the site, See All and posts at once by now.
    curl -s -o /dev/null -b "$J" -c "$J" -X POST -H 'CF-Connecting-IP: 192.0.2.8' --data-urlencode "password@$TMP/pw/all" "$B/auth-all"
    sections "$M" "$J"
    curl -s -o /dev/null -b "$J" -c "$J" -X POST -d tier=posts "$B/auth-lock"
    expect "$M after exit: /api/posts" '404' -b "$J" "$B/api/posts"
    expect "$M after exit: /api/uploads" '404' -b "$J" "$B/api/uploads/dtest0000000/thumbnails"

    # Without the cookie key nobody can sign in, and a missing cookie never matches.
    stop; start no $g
    local K="$TMP/jar-$g-nokey"; rm -f "$K"
    if [ $g = on ]; then
        expect "$M no key: correct site password issues nothing" '302' -c "$K" -X POST --data-urlencode "password@$TMP/pw/site" "$B/auth"
        no_cookie "$M no key" "$K"
        expect "$M no key: home page without cookie" '302' "$B/"
    else
        expect "$M no key: home page" '200' "$B/"
        expect "$M no key: public photo" '200' "$(photo public)"
        expect "$M no key: private trip" '404' "$(photo private_trip)"
    fi
    expect "$M no key: all password" '401' -X POST --data-urlencode "password@$TMP/pw/all" "$B/auth-all"
    expect "$M no key: posts password" '404' -X POST --data-urlencode "password@$TMP/pw/posts" "$B/auth-posts"
    expect "$M no key: section password" '401' -X POST -H 'CF-Connecting-IP: 192.0.2.9' --data-urlencode "password=$SECTION_PW" "$B/sectest/"
    expect "$M no key: private trip after both" "$([ $g = on ] && echo 302 || echo 404)" -c "$K" -b "$K" "$(photo private_trip)"
    stop
}

modes=(off)
if [ -n "$SITE_PW" ]; then modes=(on off)
else echo "security_local: no site password in .env.deploy (CF_SITE_PASSWORD or CF_SITE_PASSWORD_SAVED): gate-on run skipped"; fi
for m in $modes; do suite $m; done

if [ $fail -gt 0 ]; then echo "security_local: $fail failed, $pass passed (gate ${(j:, :)modes})"; exit 1; fi
echo "security_local: all $pass checks passed (gate ${(j:, :)modes})"
