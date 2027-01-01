#!/bin/bash
# Local development server using Wrangler to support middleware & auth.

# Load environment variables for passwords
if [ -f .env.deploy ]; then
    source .env.deploy
else
    echo "Warning: .env.deploy not found. Site may be unprotected locally."
fi

# Get local IP for convenience
IP=$(ipconfig getifaddr en0 || ipconfig getifaddr en1)
PORT=${PORT:-8788}

echo "----------------------------------------------------"
echo "🚀 Starting Wrangler Dev Server"
echo "📍 Local:  http://localhost:$PORT"
echo "📱 Mobile: http://$IP:$PORT"
echo "----------------------------------------------------"

# Seed the LOCAL (simulated) R2 bucket with the owner-only state documents, so the
# posts-gated /api/* endpoints work here instead of 404ing on a missing binding.
# Local R2 is a miniflare simulation under .wrangler/state — it never touches the
# real bucket, and only these small JSON docs are put there (no photos).
# people_local.json is the same document plus the local phone library, so on
# localhost the People page shows a whole person; the deployed site gets
# people_site.json, which has no phone references in it at all.
PEOPLE_DOC=config/people_local.json
[ -f "$PEOPLE_DOC" ] || PEOPLE_DOC=config/people_site.json
if [ -f "$PEOPLE_DOC" ]; then
    npx wrangler r2 object put "$CF_R2_BUCKET/_state/people.json" \
        --file="$PEOPLE_DOC" --content-type=application/json --local >/dev/null 2>&1 \
        && echo "✓ seeded local R2 with _state/people.json (from $PEOPLE_DOC)"
fi

# The Phone / Me chips on gallery and place pages (localhost only) read
# web/phone/places.json; rebuild it from the current manifests and pages (~3 s).
if [ -d web/phone/trips ]; then
    python3 tools/phone_places.py | head -1
fi

# Post drafts live in the real R2 bucket, but `wrangler pages dev` simulates its
# own local one, so the two sides start out unrelated: a post made on the live
# site (or on your phone) is invisible here until it is copied down. ./post.py
# mirror waits for this server, copies the drafts down — keeping any that only
# exist on this laptop — and then pushes local edits back up every few seconds.
# That used to happen only when the server was started through ./post.py serve.
# Set POSTS_MIRROR=0 to skip it (./post.py serve does, since it mirrors itself).
# The project venv has the packages post.py's helpers need (numpy, OpenCV for the
# place names and face blur); the system python3 may not, e.g. after a Homebrew upgrade.
PY=python3
[ -x venv/bin/python ] && venv/bin/python -c 'import numpy' 2>/dev/null && PY=venv/bin/python
MIRROR_PID=""
WRANGLER_PID=""
REELS_PID=""
FOOTAGE_PID=""

# Stop the mirror first and give it a moment: its final push needs the dev server
# it reads from to still be alive. Then stop wrangler. Killing this script has to
# take the whole thing down, or a background mirror is left running against a dead
# server.
# npx leaves a tree behind (npm exec -> node wrangler -> cli.js -> workerd) and
# killing the pid we launched does not take the rest with it. Walk it instead of
# matching on the command line: `pkill -f wrangler...` also matches any other
# shell that happens to mention it, including the one running this script.
kill_tree() {
    local pid=$1 child
    for child in $(pgrep -P "$pid" 2>/dev/null); do
        kill_tree "$child"
    done
    kill "$pid" 2>/dev/null
}

shutdown() {
    if [ -n "$MIRROR_PID" ]; then
        kill "$MIRROR_PID" 2>/dev/null
        for _ in 1 2 3 4 5 6 7 8 9 10; do
            kill -0 "$MIRROR_PID" 2>/dev/null || break
            sleep 0.5
        done
    fi
    [ -n "$WRANGLER_PID" ] && kill_tree "$WRANGLER_PID"
    [ -n "$REELS_PID" ] && kill "$REELS_PID" 2>/dev/null
    [ -n "$FOOTAGE_PID" ] && kill "$FOOTAGE_PID" 2>/dev/null
    return 0
}
trap shutdown EXIT
trap 'exit 143' INT TERM         # ends the watch below too; shutdown runs on the way out

if [ "${POSTS_MIRROR:-1}" != "0" ] && [ -n "$CF_POSTS_PASSWORD" ] && [ -n "$CF_PAGES_PROJECT" ]; then
    "$PY" post.py mirror --port "$PORT" &
    MIRROR_PID=$!
elif [ "${POSTS_MIRROR:-1}" != "0" ]; then
    echo "⚠️  posts not synced: CF_POSTS_PASSWORD / CF_PAGES_PROJECT missing from .env.deploy"
fi

# Posts ▸ Reels (localhost only): the dev server can't write files, so a tiny helper
# on 127.0.0.1:8791 keeps the reel posting state and the 4K export requests in
# web/phone/reels/ (tools/reels_local.py). It exits at once if one is already up, and
# starts on a spare port when another program has 8791 (the page looks there too).
python3 tools/reels_local.py --port 8791 &
REELS_PID=$!

# Videos in the galleries, the Urbex building pages and Posts (localhost only): a second helper on
# 127.0.0.1:8792 reads the video project's footage index on the SSD and streams the clips off the drive
# (tools/footage_local.py). It exits at once if one is already up.
python3 tools/footage_local.py --port 8792 &
FOOTAGE_PID=$!

# Same runtime version as production (deploy.py COMPATIBILITY_DATE).
COMPAT_DATE=$(sed -nE "s/^COMPATIBILITY_DATE = '(.+)'$/\\1/p" deploy.py)
[ -n "$COMPAT_DATE" ] || { echo "serve.sh: COMPATIBILITY_DATE not found in deploy.py"; exit 1; }

# --ip 0.0.0.0 allows mobile access on the local network
# --live-reload reloads the browser on file changes; the middleware also sends
# Cache-Control: no-store on localhost, so the dev server is never stale.
# The passwords and keys go in through .dev.vars, never as --binding: a command
# line can be read by every program that lists the running processes.
# Private sections (web/private-sections/) each have a password in .env.deploy.
source tools/dev_vars.sh
write_dev_vars .dev.vars CF_SITE_PASSWORD CF_QR_ACCESS_TOKEN CF_ALL_PASSWORD CF_POSTS_PASSWORD CF_COOKIE_SECRET \
    $(compgen -v | grep -E '^CF_SECTION_[A-Z0-9_]+_PASSWORD$') \
    || { echo "serve.sh: could not write .dev.vars"; exit 1; }

# The PHOTOS_BUCKET R2 binding that /api/people + /api/posts read comes from
# wrangler.toml — do NOT pass --r2 PHOTOS_BUCKET, which overrides it with a
# bucket literally named "PHOTOS_BUCKET" that the r2 CLI then refuses to write to.
# Backgrounded and waited on rather than run in the foreground: a signal reaches
# a `wait` immediately, so the trap above can shut both halves down. In the
# foreground the shell would sit on wrangler until it exited on its own.
start_site() {
    npx wrangler pages dev web --ip 0.0.0.0 --port "$PORT" \
        --compatibility-date="$COMPAT_DATE" \
        --live-reload &
    WRANGLER_PID=$!
}

# Wrangler keeps a little memory for every request it ever answered and never
# gives it back (2.9 GB after three and a half days, 1 Jan 2027). Past this many
# MB it is started again, in a few seconds, once nobody uses it.
# The sync (./post.py mirror) waits a minute for it. 0 switches this off.
SITE_MEMORY_MB=${SITE_MEMORY_MB:-1000}
SITE_MEMORY_EVERY=${SITE_MEMORY_EVERY:-600}      # seconds between looks

tree_of() {
    local child
    echo "$1"
    for child in $(pgrep -P "$1" 2>/dev/null); do tree_of "$child"; done
}
# What Activity Monitor calls Memory, swapped and compressed parts included (ps
# counts only what is in RAM right now).
site_mb() {
    local pid args=()
    for pid in $(tree_of "$WRANGLER_PID"); do args+=(-pid "$pid"); done
    top -l 1 -stats mem "${args[@]}" 2>/dev/null | tr -d '+-' | awk '
        /^[0-9.]+[KMGB] *$/ { n = $1 + 0; u = substr($1, length($1)); mb += u == "G" ? n * 1024 : u == "M" ? n : u == "K" ? n / 1024 : 0 }
        END { printf "%d", mb }'
}
# A page of the site is open (live reload keeps its connection), or an Instagram
# post or a pull started from the page is still going (children of the mirror).
in_use() {
    lsof -nP -iTCP:"$PORT" -sTCP:ESTABLISHED >/dev/null 2>&1 ||
        { [ -n "$MIRROR_PID" ] && pgrep -P "$MIRROR_PID" >/dev/null 2>&1; }
}

start_site
looked=$SECONDS
while kill -0 "$WRANGLER_PID" 2>/dev/null; do
    sleep 10 &
    wait $!
    [ "$SITE_MEMORY_MB" -gt 0 ] && [ $((SECONDS - looked)) -ge "$SITE_MEMORY_EVERY" ] || continue
    looked=$SECONDS
    mb=$(site_mb)
    if [ "${mb:-0}" -gt "$SITE_MEMORY_MB" ] && ! in_use; then
        echo "↻ the local site used $mb MB: starting it again"
        kill_tree "$WRANGLER_PID"
        wait "$WRANGLER_PID" 2>/dev/null
        for _ in $(seq 40); do
            lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 || break
            sleep 0.5
        done
        start_site
    fi
done
