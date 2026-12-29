#!/bin/zsh
# Puts out/ online as the home-screen app at https://learn.ryanmcl.com, then attacks its password check.
# Phones pick up the new version by themselves the next time they are online; only changed recordings are fetched again.
set -e
H=${0:A:h}; W=$(mktemp -d); trap 'rm -rf "$W"' EXIT; export WRANGLER_SEND_METRICS=false
mkdir "$W/site"; cp -R "$H/../out" "$W/out"; cp "$H"/{build.mjs,app.css,app.js,sw.js,icon.png,wrangler.jsonc} "$W/site/"; cp -R "$H/src" "$W/site/src"
find "$W" -name "._*" -delete; cd "$W/site"; node build.mjs
wrangler deploy "$@"
if [[ "$*" != *--dry-run* ]]; then sleep 5; zsh "$H/gate.sh" https://learn.ryanmcl.com | grep -v "^ok" || echo "the password check holds"; fi
