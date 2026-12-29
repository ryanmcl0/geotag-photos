#!/bin/zsh
# Attacks the password check. ./gate.sh <base url>   Reads SITE_PASSWORD from the environment for the signed-in part (skipped without it).
B=${1:?base url}; F=0; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ok(){ print "ok    $1"; }; bad(){ print "FAIL  $1"; F=1; }
curl -s -m 20 -o /dev/null "$B/robots.txt" || { print "FAIL  $B doesn't answer, so nothing was checked"; exit 1; }
code(){ curl -s --path-as-is -m 20 -o "$T/b" -D "$T/h" -w '%{http_code}' "$@"; }
closed(){ local c=$(code "${@:2}"); if [[ $c == 200 || $c == 000 ]] || grep -qE 'roadAudio\(|const GROUPS|road-shell' "$T/b"; then bad "$1 ($c)"; else ok "$1 ($c)"; fi; }
for p in / /index.html /index /sw.js /audio/bo-baseline.js '/audio/bo-baseline.js?h=1' /audio/ //audio/bo-baseline.js /./index.html /x/../index.html /%69ndex.html /audio%2Fbo-baseline.js /AUDIO/bo-baseline.js /index.html/ '/robots.txt/../index.html' '/icon-192.png/../audio/mn-baseline.js' '/robots.txt%2F..%2Findex.html' '/;/index.html' /.dev.vars /src/index.js /wrangler.jsonc; do closed "locked without a password: $p" "$B$p"; done
closed "made-up cookie" -H "cookie: __Host-road=1999999999.$(printf 'a%.0s' {1..64})" "$B/"
closed "empty cookie" -H "cookie: __Host-road=" "$B/audio/bo-baseline.js"
closed "wrong password" -d password=wrong "$B/login"
closed "empty password" -d password= "$B/login"
c=$(code -X PUT -d x=1 "$B/"); [[ $c == 405 ]] && ok "other methods refused" || bad "PUT $c"
c=$(code -H 'origin: https://example.com' -d password=x "$B/login"); [[ $c == 403 ]] && ok "sign-in from another site refused" || bad "foreign origin $c"
code "$B/" >/dev/null; grep -qi '^cache-control: private, no-store' "$T/h" && grep -qi '^x-robots-tag: noindex' "$T/h" && ok "login page is never cached or indexed" || bad "headers"
c=$(code "$B/manifest.webmanifest"); [[ $c == 200 ]] && ok "icon and name are open" || bad "manifest $c"
if [[ -n $SITE_PASSWORD ]]; then
  printf 'password=%s' "$SITE_PASSWORD" > "$T/pw"
  c=$(code --data "@$T/pw" "$B/login"); K=$(sed -nE 's/^[Ss]et-[Cc]ookie: (__Host-road=[^;]*);.*/\1/p' "$T/h"); [[ $c == 303 && -n $K ]] && ok "right password signs in" || bad "sign in $c"
  grep -i '^set-cookie' "$T/h" | grep -q 'HttpOnly; Secure; SameSite=Lax' && ok "cookie is locked down" || bad "cookie flags"
  print -r -- "cookie: $K" > "$T/ck"
  c=$(code -H "@$T/ck" "$B/"); [[ $c == 200 ]] && grep -q 'const GROUPS' "$T/b" && ok "course opens" || bad "course $c"
  c=$(code -H "@$T/ck" "$B/audio/bo-baseline.js"); [[ $c == 200 ]] && grep -q 'roadAudio(' "$T/b" && grep -qi '^cache-control: private, no-store' "$T/h" && ok "recordings open, never cached on the way" || bad "audio $c"
  closed "same file straight after, without the cookie" "$B/audio/bo-baseline.js"
  U=${${K#*=}%%.*}; closed "cookie with a later end date" -H "cookie: __Host-road=$((U+99)).${K##*.}" "$B/"
  closed "cookie cut short" -H "cookie: ${K%?}" "$B/"
  c=$(code -H "@$T/ck" "$B/audio/nope.js"); [[ $c == 404 ]] && ok "unknown file is 404" || bad "unknown $c"
fi
n=0; for i in {1..14}; do [[ $(code -d password=guess$i "$B/login") == 429 ]] && n=$((n+1)); done; (( n >= 6 )) && ok "guessing is stopped after 8 tries ($n of 14 refused)" || bad "guesses are not limited strictly ($n of 14 refused)"
exit $F
