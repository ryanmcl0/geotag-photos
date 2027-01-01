#!/bin/zsh
# Rebuilds the course: ./make.sh          Result: out/index.html and out/audio/ (needs the private content, see CONTENT.md)
# Works in a temporary folder on the Mac and records only lines that have no recording yet.
set -e
H=${0:A:h}; export ROAD_MODELS="$H/../ml_models"
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
cp -R "$H/page" "$H/voice" "$H/site" "$W/"; find "$W" -name "._*" -delete; cd "$W/voice"; mkdir mp3; unzip -q clips.zip -d mp3
cd ../page; node build.js | tail -1; node merge.js
cd ../voice; py=(uv run -q --no-project --python 3.12 --with-requirements requirements.txt python)
for g in bo mn; do nice $py rec.py $g 2>/dev/null | grep -E "^(bo|mn) "; done   # one after the other: each loads 6 GB of models
$py zh.py
$py loud.py mp3/bo mp3/mn mp3/zh
$py chk.py
cd ../page; node fin.js | tail -1; ln -s audio "Road Mandarin audio"
mkdir -p "$W/out"; cp index.html "$W/out/"; cp -R audio "$W/out/audio"; node ../site/build.mjs
(umask 077; print "SITE_PASSWORD=$(openssl rand -hex 12)\nCOOKIE_SECRET=$(openssl rand -hex 32)\nLOCAL=yes" > ../site/.dev.vars)   # throwaway, for the test only
node t.mjs > t1.txt 2>&1 & node t2.mjs > t2.txt 2>&1 & node ../site/app.test.mjs > t3.txt 2>&1 & wait
grep -E "FAIL|good" t3.txt || { tail -5 t3.txt; exit 1; }; ! grep -q FAIL t3.txt
grep -hE "OVERFLOW|ERR|SILENT|errors" t1.txt t2.txt || true
rm -f "$W/clips.zip"; (cd ../voice/mp3; zip -q -r -0 "$W/clips.zip" mn bo zh); cp "$W/clips.zip" "$H/voice/clips.zip"
mkdir -p "$H/out/audio"; cp index.html "$H/out/"; cp audio/*.js "$H/out/audio/"; echo "done: $H/out"
