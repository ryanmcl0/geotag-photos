#!/usr/bin/env python3
"""reels_local — the tiny local helper behind Posts ▸ Reels (localhost only, never deployed).

The site's dev server (wrangler pages dev) serves web/ but cannot write files, so the reel posting state and the 4K
export requests are written by this helper instead, next to the reel manifest in the local-only web/phone/reels/:

    state.json          {"queue": [reel ids, in posting order], "posted": {id: "YYYY-MM-DD"}, "captions": {id: text}}
    export_queue.json   {"items": [{"id", "requested", "status": "queued"|"running"|"done"|"failed", "caption", ...}]}
    song_feedback.json  {"items": [{"id", "song", "plan", "verdict": "pool"|"reel", "note", "requested",
                                    "status": "pending"|"applied"|"queued"|"failed", ...}]}

The 4K render itself is the video project's job (tools/vlog/reel_export.py reads export_queue.json, renders one reel
at a time and marks each item done); the browser only ever asks for it. Song feedback works the same way: the
video project's tools/vlog/song_feedback.py reads song_feedback.json ("pool": move the song out of the music
library; "reel": not this song for this reel, queued for a new one) and marks each item.

Endpoints (CORS open to the local site; listens on 127.0.0.1 only, so nothing else on the network can write):
    GET  /reels/state            the state (an empty one if none yet)
    PUT  /reels/state            replace it (validated)
    GET  /reels/export           the export queue
    POST /reels/export           {"ids": [...], "captions": {id: text}} → queue the ids not already queued
    GET  /reels/song-feedback    the song feedback
    POST /reels/song-feedback    {"id", "verdict": "pool"|"reel"|"undo", "note"} → record a rejection of the reel's
                                 song (the song and plan are taken from reels.json, not from the browser); "undo"
                                 withdraws that reel's rejections the pipeline hasn't acted on yet
    GET  /reels/feedback         his notes on reels from Posts ▸ Reels ▸ Review (Shortlist… = "good, but fix this",
                                 2026-11-14; the note is required there)
                                 The top-level "agent_seen" (a time the video project's agent writes once it has acted on
                                 a pasted "Feedback to agent") is kept as it is: the page counts what is new from it.
    POST /reels/feedback         {"id", "note", "kind": "fix"|"post"} → the reel's open note (a new one replaces it); {"id", "undo": true}
                                 withdraws it. Kept in web/phone/reels/reel_feedback.json for the video project to
                                 act on; the reel's path and title come from reels.json. The video project writes:
                                   a fixed reel: its item gets "status": "handled", "fixed": "<what changed>",
                                     "fixed_time": "<ISO time>" (the reel comes back to Review, marked with both)
                                   a reel changed because of a note on ANOTHER reel: a new item {"id", "path", "title",
                                     "trip", "kind": "carried", "from": "<id of the noted reel>", "note": "<that note>",
                                     "status": "handled", "fixed", "fixed_time"}
                                 A new Shortlist note on a fixed reel reopens its item and keeps the round before in
                                 the item's "history" (oldest first, each the item as it was); undo puts that back.
                                 Nothing the browser sends ever writes "fixed", "fixed_time", "from" or "history".
    GET  /reels/ratings          his 1–5 stars on reels he posted from Posts ▸ Reels ▸ Review (2026-11-14: "as well as
                                 p for post i want to be able to give a 1-5 star rating. those count as 'post'")
    POST /reels/rating           {"id", "stars": 1–5} → the reel's rating (a new one replaces it); {"id", "undo": true}
                                 withdraws it. Kept in web/phone/reels/reel_ratings.json for the video project to learn
                                 from; the reel's path and title come from reels.json
    GET  /reels/private          Posts ▸ Reels ▸ Private (owner 2026-12-12: private and public reels completely
                                 apart): {"reviews": private_reviews.json, "feedback": private_feedback.json}
    POST /reels/private          his verdict on a private reel: {"id", "verdict": "keep" (stars 1–5 and a note
                                 optional) | "shortlist" (note required) | "reject" (reason optional)}, {"id", "undo":
                                 true}, or {"id", "not_private": true|false} (moved to the public Review); see
                                 private_review. Only from a page on this Mac. Kept in two local-only files:
                                   private_reviews.json   {"items": [{id, path, title, trip, verdict, stars?, note?,
                                                          reason?, time}], "not_private": [{id, path, time}], "updated"}
                                   private_feedback.json  the notes, exactly like reel_feedback.json (kind "fix" |
                                                          "keep" | "carried", status open | handled, fixed, fixed_time,
                                                          history; top-level "updated" and "agent_seen"), which the
                                                          video project's agent marks handled after a fix
                                 None of it goes into the Posts document, reel_feedback.json or reel_ratings.json, so
                                 nothing about a private reel reaches the live site or the public "Feedback to agent".
    GET  /reveal?trip=&id=       show the photo's EDITED file (the Lightroom export the site was built from) in
                                 Finder: the lightbox's "Finder" button on localhost. The file is looked up by
                                 the trip manifest's source folder + the photo's source filename, never from
                                 a path the browser sends.
    GET/HEAD /reels/files/<folder>/<name>   a reel video or cover from web/phone/reels/files/, with Range support
                                 (206 + Content-Range, streamed in chunks). The dev server ignores Range and sends the
                                 whole file for every seek, which is what made the videos lag on the external SSD. Only
                                 files that resolve under one of that folder's own links are served, nothing else.

    GET  /reels/music/review     the songs waiting for his review, read live from ~/Downloads/reel-song-candidates-*/
                                 (any depth): [{"id": "review/<folder>/<file>", "folder", "name", "size", "mtime"}].
                                 The Music pool section adds one by its id; the video project's queue_sync.py copies
                                 it into the music library (never moves it) at the next sync.
    GET  /reels/music/uses       the stretch of each song its source Instagram reel used (the video project's
                                 songuse.py → editor/vlog/_music/song_uses.json), for the Music section's scrub bars
    GET/HEAD /reels/music/play?ref=<id>   one song, to listen to on the page (Range support, streamed): a review
                                 file by its "review/<folder>/<file>" id, inside a review folder only; a library song
                                 by its "library/<track id>" id, looked up in web/phone/reels/music.json (the video
                                 project's manifest) and served only from the music library folders. Nothing is
                                 copied into web/, and the deployed site never has this helper.

Posts ▸ Business (localhost only): ready-made posts for a second Instagram account, kept in a content folder outside
this repo. ~/.config/content-engine/business/config.json names it ("content_folder"; its instagram.username is shown
on the tab). The folder holds content.json (the items, written by the tool that makes them, read only here) and
state.json (the schedule, written here, by that tool's own post command and by the reel bot when it posts):
    {"version": 1, "rev": n, "start": "YYYY-MM-DD", "every": days, "per_day": posts, "queue": [ids in posting order],
     "posted": {id: {"date", "permalink"?, "media_id"?, "via"}}, "captions": {id: text}, "skipped": {id: date}, ...}
    GET  /business               {"ok", "folder", "account", "content", "state"}; ok false with a reason when the folder
                                 isn't set up (the tab stays hidden) or can't be read (not mounted)
    PUT  /business/state         {"rev", "start", "every", "queue", "posted", "captions"}: only those fields change,
                                 and only when rev is the current one (409 + the current state otherwise, so a mark the
                                 bot wrote meanwhile is never lost); ids must be items of content.json; only from a
                                 page on this Mac (Origin localhost)
    POST /business/send-to-nas   the draft (below) into state.json: PUT /business/state writes the tab's changes to
                                 draft.json next to the business config, on this Mac; the bot's state.json changes only
                                 here. GET /business shows the draft with the NAS's posted/skipped marks, and "unsent".
                                 Only from a page on this Mac.
    state.json "reviews"         his verdicts from Business ▸ Review: {id: {"verdict": post|shortlist|reject, "stars"?,
                                 "note"?, "time", "queued"?, "status"?: open|handled}} (clean_reviews)
    GET/HEAD /business/files/<path>   a file content.json lists (a reel, its silent copy, a cover, a slide) or the
                                 folder's avatar.png / avatar.jpg (the profile picture: "avatar" in GET /business), with Range
                                 support; nothing else in the folder

Posts ▸ Reels ▸ Reviewed ▸ Posting schedule (owner 2026-11-15: "a button that has the proposed schedule … and then
have a button that i click that's like send to nas"), both run the video project's own tools from its checkout
(POSTING_CHECKOUTS, the first that has the tool; nothing the browser sends becomes part of a command):
    POST /reels/propose          {"reel_queue": {...}} → video-editor tools/reelbot/propose.py (read only): the bot's own
                                 planner on the page's queue with the bot's settings and what it already holds
    POST /reels/send-to-nas      start one run of video-editor tools/reelbot/queue_sync.py --wait-bot 240 --json (the
                                 page's queue checked, copied to the NAS, the bot's real schedule back on the page);
                                 409 + the run while one is going. Only from a page on this Mac.
    GET  /reels/send-to-nas      the latest run: {id, state running|done|failed, started, finished, result (its RESULT
                                 line: what went to the bot, what was refused and why, the bot's plan), log (its last
                                 lines), error}

    tools/reels_local.py [--port 8791]          (serve.sh starts it)
                                                 8791 taken by another program: it starts on 48791, 48792 or 48793

Saved for a vlog and Private (owner 2026-12-03), by path, for the agent (no page needed; the page's own buttons do the
same). The marks live in the Posts document's reel_queue (/api/posts on the local dev server, localhost:8788, through
post.py's sign-in from .env.deploy; post.py's mirror carries them to the live site):
    reel_queue.for_vlog  [paths]   saved for a vlog: a queued one is held (hold: true) until he releases it; a
                                   shortlisted one keeps the mark through the fix loop, so its next Post is held
    reel_queue.private   [{id, path, time, note?}]   his to keep: never posted, off the queue, the shortlist and the
                                   reject list (a reject's reason becomes the note), never counted as rejected
    reel_queue.maybe     [{id, path, added}]   not decided yet (owner 2026-12-22): kept for later on Reels ▸ Maybe, never
                                   posted; a verdict takes it out. Not a taste signal either way
    reel_queue.no_instagram [paths] TikTok + rednote only (owner 2026-12-11): approved like Post, never handed to the
                                   Instagram bot (video-editor queue_sync.py); kept through the fix loop
A path is matched like the page matches it: the stored path, else the same file name; the stored one is marked.

    tools/reels_local.py mark --for-vlog PATH...          mark (a queued one is held from now)
    tools/reels_local.py mark --release PATH...           unmark: a queued one goes into the daily schedule
    tools/reels_local.py mark --private PATH... [--note TEXT]
    tools/reels_local.py mark --not-private PATH...       back to Review
    tools/reels_local.py mark --no-instagram PATH...      TikTok + rednote only (it still needs a Post to be approved)
    tools/reels_local.py mark --all-platforms PATH...     the mark off: a queued one joins the Instagram schedule
        [--backup DIR]   first save the Posts document and web/phone/reels/state.json there, with the time in the name
        [--dry]          say what would change, write nothing
"""
import datetime as dt
import json
import os
import re
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent.parent / "web" / "phone" / "reels"
STATE = ROOT / "state.json"
PORT = 8791
SPARE_PORTS = (48791, 48792, 48793)      # when another program has 8791; also in reels-site.js and site_launcher.sh
QUEUE = ROOT / "export_queue.json"
SONGS = ROOT / "song_feedback.json"
FEEDBACK = ROOT / "reel_feedback.json"
RATINGS = ROOT / "reel_ratings.json"
PRIVATE_REVIEWS = ROOT / "private_reviews.json"     # Reels ▸ Private: his verdicts on private reels (never posted)
PRIVATE_FEEDBACK = ROOT / "private_feedback.json"   # … and their notes, the same shape and rules as reel_feedback.json
NOTE_MAX = 5000      # a note or a reject reason: long pastes fit (owner 2026-12-18; 2000, and 500 for reasons, before)
FILES = ROOT / "files"
MAX_BODY = 2_000_000
CHUNK = 1 << 20
# the Music pool section: his review folders and the music library (read only: songs are only listened to here)
DOWNLOADS = Path.home() / "Downloads"
REVIEW_GLOB = "reel-song-candidates-*"
MUSIC_ROOTS = [Path("/Volumes/Crucial X9/music"), Path.home() / "Downloads" / "Edit music"]
MUSIC_MANIFEST = ROOT / "music.json"
SONG_USES = Path("/Volumes/Crucial X9/editor/vlog/_music/song_uses.json")   # the video project's songuse.py
AUDIO_TYPES = {".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav",
               ".flac": "audio/flac", ".ogg": "audio/ogg"}
MEDIA_TYPES = {".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".jpg": "image/jpeg",
               ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}


def read(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".", suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def clean_state(s):
    if not isinstance(s, dict):
        raise ValueError("state must be an object")
    queue = [x for x in s.get("queue", []) if isinstance(x, str)][:5000]
    posted = {k: v for k, v in (s.get("posted") or {}).items() if isinstance(k, str) and isinstance(v, str)}
    captions = {k: v[:5000] for k, v in (s.get("captions") or {}).items() if isinstance(k, str) and isinstance(v, str)}
    return {"queue": list(dict.fromkeys(queue)), "posted": posted, "captions": captions,
            "updated": dt.datetime.now().isoformat(timespec="seconds")}


def _name(p):
    return str(p or "").rsplit("/", 1)[-1]


def _stored(path, *lists):
    """The stored path the page knows this reel by: the same path, else the same file name, else the path given."""
    for lst in lists:
        for it in lst:
            p = it if isinstance(it, str) else (it or {}).get("path")
            if p == path:
                return p
    for lst in lists:
        for it in lst:
            p = it if isinstance(it, str) else (it or {}).get("path")
            if p and _name(p) == _name(path):
                return p
    return path


def tidy_marks(q, rj):
    """The page's rules (posts-queue.js tidy): a private reel is nowhere else (a posted line stays posted); a rejected
    reel is not queued or shortlisted; a vlog mark (and a TikTok + rednote only mark) only on a reel still to post, and
    a vlog-marked queued reel is held; a reel with any verdict is not on Maybe."""
    items, short = q.get("items") or [], q.get("shortlist") or []
    posted = {i.get("path") for i in items if i.get("status") == "posted"}
    seen, priv = set(), []
    for i in q.get("private") or []:
        if isinstance(i, dict) and i.get("path") and i["path"] not in posted and i["path"] not in seen:
            seen.add(i["path"])
            priv.append(i)
    rj["items"] = [i for i in rj.get("items") or [] if i.get("path") not in seen]
    out = seen | {i.get("path") for i in rj["items"]}
    q["items"] = [i for i in items if i.get("path") not in out or i.get("status") == "posted"]
    short = [i for i in short if i.get("path") not in out]
    marks = [p for p in dict.fromkeys(q.get("for_vlog") or []) if isinstance(p, str) and p not in out and p not in posted]
    noig = [p for p in dict.fromkeys(q.get("no_instagram") or []) if isinstance(p, str) and p not in out and p not in posted]
    for i in q["items"]:
        if i.get("path") in marks and i.get("status") != "posted":
            i["hold"] = True
    judged = out | {i.get("path") for i in [*q["items"], *short]}       # Maybe = not decided: any verdict takes it out
    maybe = [i for i in q.get("maybe") or [] if isinstance(i, dict) and i.get("path") and i["path"] not in judged]
    for k, v in (("shortlist", short), ("for_vlog", marks), ("no_instagram", noig), ("private", priv), ("maybe", maybe)):
        if v:
            q[k] = v
        else:
            q.pop(k, None)
    return q, rj


def apply_marks(q, rj, action, paths, note=None, now=None):
    """One mark on reel_queue / reel_rejects (copies) → (q, rj, [(path as stored, what happened)]). action: for_vlog |
    release | private | not_private | no_instagram | all_platforms."""
    q = json.loads(json.dumps(q or {"items": []}))
    rj = json.loads(json.dumps(rj or {"items": []}))
    q.setdefault("items", [])
    when = (now or dt.datetime.now(dt.timezone.utc)).isoformat(timespec="seconds").replace("+00:00", "Z")
    note = (note or "").strip()[:NOTE_MAX]
    said = []
    for given in paths:
        p = _stored(given, q["items"], q.get("shortlist") or [], rj.get("items") or [], q.get("private") or [],
                    q.get("for_vlog") or [], q.get("no_instagram") or [])
        line = next((i for i in q["items"] if i.get("path") == p), None)
        if line and line.get("status") == "posted" and action in ("for_vlog", "private", "no_instagram"):
            said.append((p, "already posted: left as it is"))
            continue
        if action == "for_vlog":
            marks = q.setdefault("for_vlog", [])
            if p not in marks:
                marks.append(p)
            where = "in the post queue, held" if line else (
                "on the shortlist: held once posted" if any(i.get("path") == p for i in q.get("shortlist") or [])
                else "not queued or shortlisted yet: held once posted")
            said.append((p, "saved for a vlog (" + where + ")"))
        elif action == "release":
            q["for_vlog"] = [x for x in q.get("for_vlog") or [] if x != p]
            if line and line.get("hold"):
                line["hold"] = False
            said.append((p, "released: into the daily schedule at the next Send to NAS" if line else "mark taken off"))
        elif action == "private":
            rej = next((i for i in rj.get("items") or [] if i.get("path") == p), None)
            priv = q.setdefault("private", [])
            old = next((i for i in priv if i.get("path") == p), None)
            text = note or ((rej or {}).get("reason") or "")
            if old:
                if note:
                    old["note"] = note
            else:
                it = {"id": p, "path": p, "time": when}
                if text and text != "No reason given":
                    it["note"] = text[:NOTE_MAX]
                priv.insert(0, it)
            said.append((p, "private" + (" (off the reject list)" if rej else "")))
        elif action == "no_instagram":
            marks = q.setdefault("no_instagram", [])
            if p not in marks:
                marks.append(p)
            where = "in the post queue: never sent to Instagram" if line else (
                "on the shortlist: TikTok + rednote only once posted" if any(i.get("path") == p for i in q.get("shortlist") or [])
                else "not queued or shortlisted yet: TikTok + rednote only once posted")
            said.append((p, "TikTok + rednote only (" + where + ")"))
        elif action == "all_platforms":
            had = p in (q.get("no_instagram") or [])
            q["no_instagram"] = [x for x in q.get("no_instagram") or [] if x != p]
            said.append((p, ("all platforms: it joins the Instagram schedule at the next Send to NAS" if line
                             else "all platforms: mark taken off") if had else "all platforms already: no mark there"))
        elif action == "not_private":
            q["private"] = [i for i in q.get("private") or [] if i.get("path") != p]
            said.append((p, "not private: back to Review"))
        else:
            raise ValueError("unknown mark " + str(action))
    tidy_marks(q, rj)
    q["updated"] = when
    return q, rj, said


def mark_main(argv):
    import argparse
    import shutil
    ap = argparse.ArgumentParser(prog="reels_local.py mark",
                                 description="Saved for a vlog / Private / TikTok + rednote only, by path")
    g = ap.add_mutually_exclusive_group(required=True)
    for flag in ("--for-vlog", "--release", "--private", "--not-private", "--no-instagram", "--all-platforms"):
        g.add_argument(flag, nargs="+", metavar="PATH")
    ap.add_argument("--note")
    ap.add_argument("--backup")
    ap.add_argument("--dry", action="store_true")
    a = ap.parse_args(argv)
    action, paths = next((k, v) for k, v in (("for_vlog", a.for_vlog), ("release", a.release), ("private", a.private),
                                             ("not_private", a.not_private), ("no_instagram", a.no_instagram),
                                             ("all_platforms", a.all_platforms)) if v)
    sys.path.insert(0, str(ROOT.parent.parent.parent))
    import post                                              # .env.deploy, the posts cookie, the local dev server
    env = post.load_env()
    base = post.LOCAL_BASE
    if not post.server_up(base, env):
        print("the local Posts server (localhost:8788) isn't running: nothing done")
        return 1
    for attempt in range(5):
        doc = post.read_doc(base, env)
        q, rj, said = apply_marks(doc.get("reel_queue"), doc.get("reel_rejects"), action, paths, a.note)
        for p, what in said:
            print(f"{_name(p)}: {what}\n  {p}")
        if a.dry:
            print("dry run: nothing written")
            return 0
        if a.backup and attempt == 0:
            d = Path(a.backup)
            d.mkdir(parents=True, exist_ok=True)
            stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
            (d / f"posts_doc_{stamp}.json").write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
            if STATE.exists():
                shutil.copy2(STATE, d / f"state_{stamp}.json")
            print(f"backed up to {d} ({stamp})")
        try:
            post.write_doc(base, env, "main", doc.get("posts", []), doc.get("version", 0), reel_queue=q,
                           reel_rejects=rj if doc.get("reel_rejects") is not None or rj.get("items") else None)
        except Exception as e:                                   # a save meanwhile (409): read again and redo it
            if getattr(e, "code", None) == 409:
                continue
            raise
        if action == "private":                                  # an open Shortlist note on it: nothing to fix now
            ids = {r.get("path"): r.get("id") for r in read(ROOT / "reels.json", {}).get("reels", []) if isinstance(r, dict)}
            open_ids = {i.get("id") for i in read(FEEDBACK, {"items": []}).get("items", []) if i.get("status") == "open"}
            for p, _ in said:
                rid = ids.get(p) or next((v for k, v in ids.items() if _name(k) == _name(p)), None)
                if rid in open_ids:
                    reel_feedback({"id": rid, "undo": True})
                    print(f"{_name(p)}: its open Shortlist note withdrawn")
        print("saved")
        return 0
    print("the Posts page kept changing: nothing saved")
    return 1


def known_ids():
    doc = read(ROOT / "reels.json", {})
    return {r["id"] for r in doc.get("reels", []) if isinstance(r, dict) and "id" in r}


def reel_rating(body, now=None):
    """Apply one POST /reels/rating to reel_ratings.json; → (code, response). One rating per reel ({"items": {id:
    {stars, path, title, trip, time}}}): writing again replaces it, "undo" withdraws it."""
    rid = body.get("id")
    reel = next((r for r in read(ROOT / "reels.json", {}).get("reels", [])
                 if isinstance(r, dict) and r.get("id") == rid), None)
    if not reel:
        return 400, {"error": "unknown reel"}
    doc = read(RATINGS, {"items": {}})
    items = doc.get("items") if isinstance(doc.get("items"), dict) else {}
    when = (now or dt.datetime.now()).isoformat(timespec="seconds")
    if body.get("undo"):
        items.pop(rid, None)
    else:
        stars = body.get("stars")
        if isinstance(stars, bool) or not isinstance(stars, int) or not 1 <= stars <= 5:
            return 400, {"error": "stars must be 1 to 5"}
        items[rid] = {"stars": stars, "path": reel.get("path"), "title": reel.get("title"), "trip": reel.get("trip"),
                      "time": when}
    doc = {"items": items, "updated": when}
    write(RATINGS, doc)
    return 200, doc


FEEDBACK_LOCK = threading.Lock()                 # one page write at a time (read, change, write back)


def reel_feedback(body, now=None, path=None, side="post"):
    """Apply one POST /reels/feedback to reel_feedback.json; → (code, response). One open note per reel: writing
    again replaces it, "undo" withdraws it. A note the video project has acted on ("handled", with its "fixed" text)
    is never changed by the page: a new Shortlist note on that reel reopens the item and moves the handled round,
    whole, into the item's "history" (oldest first), and undo puts it back exactly as it was. A Post + note (kind
    "post") is a separate item and leaves a handled one alone. Every other item, and every field the video project
    wrote, is written back as it was read. path / side: the private reels' notes (private_feedback.json, where the
    note beside a verdict is kind "keep", not "post"), the same rules."""
    path = path or FEEDBACK
    rid = body.get("id")
    reel = next((r for r in read(ROOT / "reels.json", {}).get("reels", [])
                 if isinstance(r, dict) and r.get("id") == rid), None)
    if not reel:
        return 400, {"error": "unknown reel"}
    kind = side if body.get("kind") == side else "fix"
    note = body.get("note")
    if not body.get("undo") and (not isinstance(note, str) or not note.strip()):
        return 400, {"error": "the note is empty"}
    with FEEDBACK_LOCK:
        fb = read(path, {"items": []})
        if not isinstance(fb, dict):
            fb = {"items": []}
        items = [it for it in fb.get("items") or [] if isinstance(it, dict)]
        mine = [it for it in items if it.get("id") == rid]
        was_open = [it for it in mine if it.get("status") == "open"]
        # the rounds before the open note (kept on it when it reopened a handled one)
        history = next((it["history"] for it in was_open if isinstance(it.get("history"), list) and it["history"]), [])
        items = [it for it in items if not any(it is o for o in was_open)]
        if body.get("undo"):
            if history:                               # the reopened round goes back to how the video project left it
                back = dict(history[-1], id=rid)
                if history[:-1]:
                    back["history"] = history[:-1]
                items.append(back)
        else:
            new = {"id": rid, "path": reel.get("path"), "title": reel.get("title"), "trip": reel.get("trip"),
                   "note": note.strip()[:NOTE_MAX],
                   # "fix" (Shortlist…: fix this reel) or "post" (Post + note…: the reel stays as it is, the note
                   # is for the next reels)
                   "kind": kind,
                   "time": (now or dt.datetime.now()).isoformat(timespec="seconds"), "status": "open"}
            if kind == "fix":
                # a fixed reel shortlisted again: its handled round(s) become the new note's history
                done = [it for it in items if it.get("id") == rid and it.get("status") == "handled"
                        and it.get("kind") != side]
                for it in done:
                    prev = [h for h in it.get("history") or [] if isinstance(h, dict)]
                    history = history + prev + [{k: v for k, v in it.items() if k not in ("id", "history")}]
                items = [it for it in items if not any(it is d for d in done)]
            if history:
                new["history"] = history
            items.append(new)
        fb["items"] = items
        fb["updated"] = (now or dt.datetime.now()).isoformat(timespec="seconds")
        write(path, fb)
    return 200, fb


PRIVATE_LOCK = threading.Lock()                  # Reels ▸ Private: one verdict at a time (then its note, FEEDBACK_LOCK)
PRIVATE_VERDICTS = ("keep", "shortlist", "reject")
NO_REASON = "No reason given"


def private_state():
    """GET /reels/private: {"reviews": private_reviews.json, "feedback": private_feedback.json}, empty ones if none."""
    rv = read(PRIVATE_REVIEWS, {})
    fb = read(PRIVATE_FEEDBACK, {})
    rv = rv if isinstance(rv, dict) else {}
    fb = fb if isinstance(fb, dict) else {}
    rv.setdefault("items", [])
    rv.setdefault("not_private", [])
    fb.setdefault("items", [])
    return {"reviews": rv, "feedback": fb}


def private_review(body, now=None):
    """Apply one POST /reels/private (Posts ▸ Reels ▸ Private, owner 2026-12-12: "the feedback never has a post button
    at all … a separate queue so private and public will be completely separated"); → (code, private_state()).

        {"id", "verdict": "keep", "stars"?: 1–5, "note"?}     his: never posted (a note = a "keep" note)
        {"id", "verdict": "shortlist", "note"}               fix this (the note is required: a "fix" note)
        {"id", "verdict": "reject", "reason"?}               a hard no ("No reason given" when empty)
        {"id", "undo": true}                                 the verdict and its open note withdrawn (back to judge)
        {"id", "not_private": true | false}                  moved to the public Review (or back): private_reviews.json
                                                             "not_private" [{id, path, time}]

    One verdict per reel in private_reviews.json ({"items": [{id, path, title, trip, verdict, stars?, note?, reason?,
    time}], "not_private": [...], "updated"}); a new one replaces it. Its note goes to private_feedback.json by
    reel_feedback's rules (one open note per reel, a handled fix reopened into "history", undo puts it back). A keep
    with no note and a reject take an open note away (nothing to fix any more). Nothing here touches the Posts document,
    reel_feedback.json or reel_ratings.json: a private reel's verdicts never leave this Mac."""
    rid = body.get("id")
    reel = next((r for r in read(ROOT / "reels.json", {}).get("reels", [])
                 if isinstance(r, dict) and r.get("id") == rid), None)
    if not reel:
        return 400, {"error": "unknown reel"}
    when = (now or dt.datetime.now()).isoformat(timespec="seconds")
    verdict = body.get("verdict")
    stars = body.get("stars")
    note = body.get("note") if isinstance(body.get("note"), str) else ""
    note = note.strip()[:NOTE_MAX]
    if "not_private" not in body and not body.get("undo"):
        if verdict not in PRIVATE_VERDICTS:
            return 400, {"error": "verdict must be keep, shortlist or reject"}
        if stars not in (None, 0) and (isinstance(stars, bool) or not isinstance(stars, int) or not 1 <= stars <= 5):
            return 400, {"error": "stars must be 1 to 5"}
        if verdict == "shortlist" and not note:
            return 400, {"error": "a shortlist needs a note: what to fix"}
    with PRIVATE_LOCK:
        doc = private_state()["reviews"]
        items = [it for it in doc["items"] if isinstance(it, dict)]
        over = [o for o in doc["not_private"] if isinstance(o, dict)]
        fb = read(PRIVATE_FEEDBACK, {"items": []})
        has_open = any(isinstance(it, dict) and it.get("id") == rid and it.get("status") == "open"
                       for it in (fb.get("items") if isinstance(fb, dict) else None) or [])
        if "not_private" in body:
            over = [o for o in over if o.get("id") != rid]
            if body.get("not_private"):
                over.append({"id": rid, "path": reel.get("path"), "time": when})
        elif body.get("undo"):
            items = [it for it in items if it.get("id") != rid]
            if has_open:
                reel_feedback({"id": rid, "undo": True}, now, PRIVATE_FEEDBACK, "keep")
        else:
            new = {"id": rid, "path": reel.get("path"), "title": reel.get("title"), "trip": reel.get("trip"),
                   "verdict": verdict, "time": when}
            if verdict == "keep" and stars:
                new["stars"] = stars
            if note and verdict != "reject":
                new["note"] = note
            if verdict == "reject":
                reason = (body.get("reason") if isinstance(body.get("reason"), str) else "").strip()[:NOTE_MAX]
                new["reason"] = reason or NO_REASON
            if verdict == "shortlist":
                reel_feedback({"id": rid, "note": note}, now, PRIVATE_FEEDBACK, "keep")
            elif verdict == "keep" and note:
                old = next((it for it in items if it.get("id") == rid), {})
                if not (old.get("verdict") == "keep" and old.get("note") == note):   # only the stars changed
                    reel_feedback({"id": rid, "note": note, "kind": "keep"}, now, PRIVATE_FEEDBACK, "keep")
            elif has_open:
                reel_feedback({"id": rid, "undo": True}, now, PRIVATE_FEEDBACK, "keep")
            items = [it for it in items if it.get("id") != rid] + [new]
        doc["items"], doc["not_private"], doc["updated"] = items, over, when
        write(PRIVATE_REVIEWS, doc)
    return 200, private_state()


def song_feedback(body):
    """Apply one POST /reels/song-feedback to song_feedback.json; → (code, response)."""
    rid, verdict = body.get("id"), body.get("verdict")
    if verdict not in ("pool", "reel", "undo"):
        return 400, {"error": "verdict must be pool, reel or undo"}
    reel = next((r for r in read(ROOT / "reels.json", {}).get("reels", [])
                 if isinstance(r, dict) and r.get("id") == rid), None)
    if not reel:
        return 400, {"error": "unknown reel"}
    fb = read(SONGS, {"items": []})
    if verdict == "undo":
        fb["items"] = [it for it in fb["items"] if not (it.get("id") == rid and it.get("status") == "pending")]
    elif not reel.get("song"):
        return 400, {"error": "this reel has no song on record"}
    elif not any(it.get("id") == rid and it.get("verdict") == verdict and it.get("status") == "pending"
                 for it in fb["items"]):
        item = {"id": rid, "song": reel["song"], "plan": (reel.get("source") or {}).get("plan"),
                "trip": reel.get("trip"), "verdict": verdict,
                "requested": dt.datetime.now().isoformat(timespec="seconds"), "status": "pending"}
        if isinstance(body.get("note"), str) and body["note"].strip():
            item["note"] = body["note"].strip()[:500]
        fb["items"].append(item)
    write(SONGS, fb)
    return 200, fb


WEB = Path(__file__).resolve().parent.parent / "web"

# The "In progress" section's report, made on demand (2026-11-14). The video project writes web/phone/reels/status.json
# only at the end of each generator turn (1 to 8 minutes), so the page could say "status is old" while all was well.
# Here its own tool is asked (reel_status.py --print: read-only, a second or two), at most once every STATUS_TTL s.
VIDEO_CHECKOUTS = [Path.home() / "Documents" / "Projects" / n for n in ("video-editor-r4", "video-editor")]
STATUS_TTL = 15
_STATUS = {"at": 0.0, "doc": None}
_STATUS_LOCK = threading.Lock()


def live_status(run=None, clock=None, checkouts=None):
    """The video project's status report as a dict, or None when its tool is not there or fails (the page then reads
    the file). run(argv, cwd) -> text and clock() are for tests."""
    import subprocess
    import time
    clock = clock or time.monotonic
    with _STATUS_LOCK:
        if _STATUS["doc"] is not None and clock() - _STATUS["at"] < STATUS_TTL:
            return _STATUS["doc"]
        for ve in (VIDEO_CHECKOUTS if checkouts is None else checkouts):
            py, tool = ve / ".venv" / "bin" / "python", ve / "tools" / "vlog" / "reel_status.py"
            if not (py.exists() and tool.exists()):
                continue
            try:
                if run:
                    out = run([str(py), str(tool), "--print"], str(ve))
                else:
                    out = subprocess.run([str(py), str(tool), "--print"], cwd=str(ve), capture_output=True, text=True,
                                         timeout=20).stdout
                doc = json.loads(out)
            except (OSError, ValueError, subprocess.SubprocessError):
                continue
            if isinstance(doc, dict) and isinstance(doc.get("version"), int) and isinstance(doc.get("made"), str):
                _STATUS.update(at=clock(), doc=doc)
                return doc
        return None
# Send to NAS and the proposed schedule (2026-11-15): the video project's checkout that has the tool. video-editor-
# posting is a checkout kept at the video project's main for this (its .venv a link to the main checkout's).
POSTING_CHECKOUTS = [Path.home() / "Documents" / "Projects" / n
                     for n in ("video-editor-posting", "video-editor-r4", "video-editor")]
SEND_WAIT_BOT = 240           # s queue_sync waits for the bot's plan from the new list
SEND_TIMEOUT = 20 * 60
SEND = {"run": None}
SEND_LOCK = threading.Lock()


def posting_tool(name, needs=None, checkouts=None):
    """(python, tool, checkout) of the first checkout whose tools/reelbot/<name> exists (and holds `needs`), or None."""
    for ve in (POSTING_CHECKOUTS if checkouts is None else checkouts):
        py, tool = ve / ".venv" / "bin" / "python", ve / "tools" / "reelbot" / name
        try:
            if py.exists() and tool.is_file() and (not needs or needs in tool.read_text(encoding="utf-8")):
                return py, tool, ve
        except OSError:
            continue
    return None


def propose(body, run=None, checkouts=None):
    """POST /reels/propose → (code, the proposed schedule). run(argv, cwd, stdin) -> text is for tests."""
    import subprocess
    q = body.get("reel_queue") if isinstance(body, dict) else None
    if not isinstance(q, dict):
        return 400, {"error": "reel_queue missing"}
    found = posting_tool("propose.py", checkouts=checkouts)
    if not found:
        return 503, {"error": "the video project's propose.py isn't there (update its checkout)"}
    py, tool, ve = found
    data = json.dumps(q)
    try:
        if run:
            out = run([str(py), str(tool)], str(ve), data)
        else:
            out = subprocess.run([str(py), str(tool)], cwd=str(ve), input=data, capture_output=True, text=True,
                                 timeout=60).stdout
        return 200, json.loads(out)
    except (OSError, ValueError, subprocess.SubprocessError) as e:
        return 500, {"error": f"the proposed schedule couldn't be made ({str(e)[:160]})"}


def send_status():
    with SEND_LOCK:
        return dict(SEND["run"]) if SEND["run"] else {"state": "none"}


def send_start(popen=None, checkouts=None, now=None):
    """POST /reels/send-to-nas → (code, the run). One at a time; the run goes on in a thread."""
    found = posting_tool("queue_sync.py", needs="--wait-bot", checkouts=checkouts)
    if not found:
        return 503, {"error": "the video project's queue_sync.py has no Send to NAS yet (update its checkout)"}
    with SEND_LOCK:
        r = SEND["run"]
        if r and r.get("state") == "running":
            return 409, dict(r, error="a send is already running")
        when = (now or dt.datetime.now()).isoformat(timespec="seconds")
        SEND["run"] = r = {"id": when, "state": "running", "started": when, "log": [], "checkout": str(found[2])}
        started = dict(r)
    threading.Thread(target=_send, args=(r, found, popen), daemon=True).start()
    return 202, started


def _send(r, found, popen=None):
    import subprocess
    py, tool, ve = found
    argv = [str(py), str(tool), "--site", "auto", "--wait-bot", str(SEND_WAIT_BOT), "--json"]
    result, err = None, None
    try:
        p = (popen or subprocess.Popen)(argv, cwd=str(ve), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        start = __import__("time").monotonic()
        for line in p.stdout:
            line = line.rstrip("\n")
            if line.startswith("RESULT "):
                try:
                    result = json.loads(line[len("RESULT "):])
                except ValueError:
                    pass
                continue
            with SEND_LOCK:
                r["log"] = (r["log"] + [line[:300]])[-40:]
            if __import__("time").monotonic() - start > SEND_TIMEOUT:
                p.kill()
                err = "it took longer than 20 minutes and was stopped"
                break
        rc = p.wait()
        if rc and not err:
            tail = next((x for x in reversed(r["log"]) if x.strip()), "")
            err = f"it stopped with an error: {tail[:200]}" if tail else f"it stopped with exit {rc}"
    except Exception as e:                          # noqa: BLE001 — said on the page
        err = f"it couldn't start ({str(e)[:160]})"
    with SEND_LOCK:
        r.update(state="failed" if err or result is None else "done", result=result,
                 error=err or (None if result else "it finished without saying what it did"),
                 finished=dt.datetime.now().isoformat(timespec="seconds"))


_edit_index = {}          # photos_path -> {basename: full path}, built on first use per trip


def edit_path(trip, photo_id):
    """The edited file on disk behind one hosted photo, or None (unknown trip/id, folder not mounted)."""
    if not trip or not photo_id or "/" in trip or "\\" in trip:
        return None
    for root in (WEB / "trips" / trip, WEB / "phone" / "trips" / trip):
        man = read(root / "manifest.json", None)
        if man:
            break
    else:
        return None
    photos_path = ((man.get("source") or {}).get("photos_path") or "").strip()
    name = next((ph.get("source_filename") for ph in man.get("photos", []) if ph.get("id") == photo_id), None)
    if not photos_path or not name or not os.path.isdir(photos_path):
        return None
    if photos_path not in _edit_index:
        idx = {}
        for d, _, files in os.walk(photos_path):
            for f in files:
                idx.setdefault(f, os.path.join(d, f))
        _edit_index[photos_path] = idx
    hit = _edit_index[photos_path].get(name)
    if hit and not os.path.exists(hit):            # exported again since the index was built
        _edit_index.pop(photos_path, None)
        return edit_path(trip, photo_id)
    return hit


def media_path(rel):
    """The file behind /reels/files/<rel>, or None. It must sit under the real folder one of files/'s own entries
    (a delivery-folder link) points to: no '..', no absolute paths, and a link inside a delivery folder that leads
    elsewhere is refused because the resolved path is checked, not the one asked for."""
    if not rel or "\0" in rel or "\\" in rel:
        return None
    parts = rel.split("/")
    if any(p in ("", ".", "..") for p in parts) or len(parts) < 2:
        return None
    if Path(parts[-1]).suffix.lower() not in MEDIA_TYPES:
        return None
    try:
        top = (FILES / parts[0]).resolve(strict=True)
        path = (FILES / rel).resolve(strict=True)
        if not top.is_dir() or not path.is_file() or not path.is_relative_to(top):
            return None
    except (OSError, ValueError, RuntimeError):
        return None
    return path


def review_songs(root=None):
    """The audio files in ~/Downloads/reel-song-candidates-*/ (any depth), never through a link out of the folder."""
    root = Path(root or DOWNLOADS)
    out = []
    for d in sorted(root.glob(REVIEW_GLOB)):
        if not d.is_dir():
            continue
        base = d.resolve()
        for f in sorted(d.rglob("*")):
            if not f.is_file() or f.name.startswith(".") or f.suffix.lower() not in AUDIO_TYPES:
                continue
            try:
                if not f.resolve().is_relative_to(base):
                    continue
                st = f.stat()
            except OSError:
                continue
            out.append({"id": f"review/{d.name}/{f.relative_to(d).as_posix()}", "folder": d.name, "name": f.name,
                        "size": st.st_size, "mtime": int(st.st_mtime)})
    return out


def song_path(ref, root=None, roots=None, manifest=None):
    """The audio file behind a Music pool id, or None. "review/<folder>/<file>": inside a review folder only.
    "library/<track id>": the manifest's file name for that id, inside one of the music library folders. Never a path
    the browser sends."""
    if not isinstance(ref, str) or "\0" in ref or "\\" in ref:
        return None
    parts = ref.split("/")
    if any(p in ("", ".", "..") for p in parts):
        return None
    if parts[0] == "review" and len(parts) >= 3 and Path(parts[1]).match(REVIEW_GLOB):
        base = Path(root or DOWNLOADS) / parts[1]
        rel = "/".join(parts[2:])
        cands = [(base, base / rel)]
    elif parts[0] == "library" and len(parts) == 2:
        doc = read(Path(manifest or MUSIC_MANIFEST), {})
        rows = (doc.get("pool") or []) + (doc.get("removed") or []) + (doc.get("library") or [])
        name = next((r.get("file_name") for r in rows if isinstance(r, dict) and r.get("id") == ref), None)
        if not name or "/" in name or name in (".", ".."):
            return None
        cands = [(Path(r), Path(r) / name) for r in (roots or MUSIC_ROOTS)]
    else:
        return None
    for base, p in cands:
        try:
            real, top = p.resolve(strict=True), base.resolve(strict=True)
        except (OSError, RuntimeError):
            continue
        if real.is_file() and real.is_relative_to(top) and real.suffix.lower() in AUDIO_TYPES:
            return real
    return None


def parse_range(header, size):
    """('full', 0, size-1) with no usable Range header, ('part', first, last) for one satisfiable range,
    ('bad', 0, 0) when it lies outside the file. Several ranges are answered with the whole file (allowed)."""
    if not header or not header.startswith("bytes=") or "," in header:
        return "full", 0, size - 1
    a, _, b = header[6:].strip().partition("-")
    try:
        if a == "":                                  # bytes=-N: the last N bytes
            n = int(b)
            if n <= 0:
                return "bad", 0, 0
            first, last = max(size - n, 0), size - 1
        else:
            first = int(a)
            last = min(int(b), size - 1) if b else size - 1
    except ValueError:
        return "full", 0, size - 1
    if first < 0 or first >= size or last < first:
        return "bad", 0, 0
    return "part", first, last


BUSINESS_CONFIG = (Path(os.environ.get("CONTENT_ENGINE_DIR") or Path.home() / ".config" / "content-engine")
                   / "business" / "config.json")
BUSINESS_LOCK = threading.Lock()
DAY = re.compile(r"\d{4}-\d{2}-\d{2}")


def business_config():
    cfg = read(BUSINESS_CONFIG, {})
    return cfg if isinstance(cfg, dict) else {}


def business_folder(cfg=None):
    f = (cfg if cfg is not None else business_config()).get("content_folder")
    return Path(os.path.expanduser(f)) if isinstance(f, str) and f.strip() else None


def business_doc(cfg=None):
    """What the tab needs: the content, the state and the account, or why there is none."""
    cfg = business_config() if cfg is None else cfg
    folder = business_folder(cfg)
    if folder is None:
        return {"ok": False, "reason": "not set up"}
    account = ((cfg.get("instagram") or {}).get("username") or "").lstrip("@") or None
    if account and account.startswith("<"):           # the config's "<the account's handle>" placeholder
        account = None
    content = read(folder / "content.json", None)
    if not isinstance(content, dict) or not isinstance(content.get("items"), list):
        why = "unreachable" if not folder.is_dir() else "no content.json"
        return {"ok": False, "reason": why, "folder": str(folder), "account": account}
    nas = read(folder / "state.json", {})
    nas = nas if isinstance(nas, dict) else {}
    draft = read_draft()
    state = with_nas_marks(draft, nas) if draft is not None else nas
    avatar = next((n for n in AVATARS if (folder / n).is_file()), None)
    return {"ok": True, "folder": str(folder), "account": account, "content": content, "state": state, "avatar": avatar,
            "unsent": unsent(draft, nas), "nas": {"rev": nas.get("rev", 0), "updated": nas.get("updated")}}


# ── the draft (owner 2026-11-15: "approval for any scheduled posts in the queue should please still go through the
# telegram box / it needs the same send to nas concept as the other page has") ──
# The tab's changes (verdicts, order, start, gap, captions, hand ticks) are kept on this Mac in draft.json next to the
# business config; the bot's state.json on the NAS changes only when he presses Send to NAS. What the bot and the post
# command mark there (posted, skipped) always shows through.
TAB_FIELDS = ("start", "every", "per_day", "queue", "captions", "reviews")


def draft_path():
    return BUSINESS_CONFIG.parent / "draft.json"


def read_draft():
    d = read(draft_path(), None)
    return d if isinstance(d, dict) else None


def merged_posted(nas_posted, draft_posted):
    """The bot's and the post command's marks from the NAS, his hand ticks from the draft."""
    out = {k: v for k, v in (nas_posted or {}).items() if isinstance(v, dict) and v.get("via") != "hand"}
    out.update({k: v for k, v in (draft_posted or {}).items()
                if isinstance(v, dict) and v.get("via") == "hand" and k not in out})
    return out


def with_nas_marks(draft, nas):
    view = dict(draft)
    view["posted"] = merged_posted(nas.get("posted"), draft.get("posted"))
    for k in ("skipped",):
        if k in nas:
            view[k] = nas[k]
    return view


def unsent(draft, nas):
    if draft is None:
        return False
    hand = lambda p: {k: v for k, v in (p or {}).items() if isinstance(v, dict) and v.get("via") == "hand"}
    return (any(draft.get(k) != nas.get(k) for k in TAB_FIELDS if k in draft or k in nas)
            or hand(draft.get("posted")) != hand(nas.get("posted")))


def send_business(cfg=None):
    """Send to NAS: the draft's tab fields and hand ticks into the bot's state.json (rev + 1), then the draft goes."""
    doc = business_doc(cfg)
    if not doc["ok"]:
        return 404, {"error": f"content folder {doc['reason']}"}
    folder = Path(doc["folder"])
    with BUSINESS_LOCK:
        nas = read(folder / "state.json", {})
        nas = nas if isinstance(nas, dict) else {}
        draft = read_draft()
        if draft is None:
            return 200, {"sent": False, "doc": business_doc(cfg)}
        new = dict(nas)
        for k in TAB_FIELDS:
            if k in draft:
                new[k] = draft[k]
        new["posted"] = merged_posted(nas.get("posted"), draft.get("posted"))
        new["version"] = 1
        new["rev"] = int(nas.get("rev") or 0) + 1
        new["updated"] = dt.datetime.now().isoformat(timespec="seconds")
        write(folder / "state.json", new)
        try:
            draft_path().unlink()
        except FileNotFoundError:
            pass
    return 200, {"sent": True, "doc": business_doc(cfg)}


AVATARS = ("avatar.png", "avatar.jpg")             # the account's profile picture, for the tab's phone preview


def business_ids(content):
    return {it["id"] for it in content.get("items", []) if isinstance(it, dict) and isinstance(it.get("id"), str)}


REVIEW_VERDICTS = ("post", "shortlist", "reject")


def clean_reviews(reviews, ids):
    """His verdicts from Business ▸ Review: {id: {"verdict": post|shortlist|reject, "stars"?: 1–5, "note"?, "time",
    "queued"?: true when Post put it in the queue, "status"?: "open"|"handled"}}. Unknown ids and verdicts are dropped;
    a shortlist needs its note (what to fix)."""
    out = {}
    for k, v in (reviews or {}).items() if isinstance(reviews, dict) else ():
        if k not in ids or not isinstance(v, dict) or v.get("verdict") not in REVIEW_VERDICTS:
            continue
        r = {"verdict": v["verdict"]}
        note = v.get("note")
        if isinstance(note, str) and note.strip():
            r["note"] = note.strip()[:NOTE_MAX]
        if r["verdict"] == "shortlist" and "note" not in r:
            continue
        stars = v.get("stars")
        if r["verdict"] == "post" and isinstance(stars, int) and not isinstance(stars, bool) and 1 <= stars <= 5:
            r["stars"] = stars
        if isinstance(v.get("time"), str) and len(v["time"]) <= 40:
            r["time"] = v["time"]
        if v.get("queued") is True:
            r["queued"] = True
        if v.get("status") in ("open", "handled"):
            r["status"] = v["status"]
        out[k] = r
    return out


def clean_business_state(body, current, content):
    """The new state.json from a PUT, or raises ValueError. The tab's fields come from the body (ids checked against
    content.json), everything else stays as it is on disk (what the bot and the post command keep there)."""
    if not isinstance(body, dict):
        raise ValueError("state must be an object")
    ids = business_ids(content)
    out = dict(current)
    start = body.get("start")
    if start not in (None, "") and not (isinstance(start, str) and DAY.fullmatch(start)):
        raise ValueError("start must be YYYY-MM-DD")
    out["start"] = start or None
    try:
        every = int(body.get("every") or 1)
    except (TypeError, ValueError):
        raise ValueError("every must be a number of days")
    out["every"] = min(max(every, 1), 30)
    try:
        per_day = int(body.get("per_day") or 1)
    except (TypeError, ValueError):
        raise ValueError("per_day must be a number of posts")
    out["per_day"] = min(max(per_day, 1), 5)
    out["queue"] = list(dict.fromkeys(x for x in body.get("queue") or [] if x in ids))
    posted = {}
    for k, v in (body.get("posted") or {}).items():
        if k not in ids or not isinstance(v, dict) or not DAY.fullmatch(str(v.get("date") or "")):
            continue
        posted[k] = {f: v[f] for f in ("date", "permalink", "media_id", "via") if isinstance(v.get(f), str)}
        if posted[k].get("permalink") and not posted[k]["permalink"].startswith("https://"):
            del posted[k]["permalink"]
    out["posted"] = posted
    out["captions"] = {k: v[:5000] for k, v in (body.get("captions") or {}).items() if k in ids and isinstance(v, str)}
    if "reviews" in body:                             # a page from before the Review section leaves them as they are
        out["reviews"] = clean_reviews(body.get("reviews"), ids)
    out["version"] = 1
    out["rev"] = int(current.get("rev") or 0) + 1
    out["updated"] = dt.datetime.now().isoformat(timespec="seconds")
    return out


def put_business_state(body, cfg=None):
    """→ (code, response). 409 with the current state when the page's rev is not the one on disk."""
    doc = business_doc(cfg)
    if not doc["ok"]:
        return 404, {"error": f"content folder {doc['reason']}"}
    folder = Path(doc["folder"])
    with BUSINESS_LOCK:
        nas = read(folder / "state.json", {})
        nas = nas if isinstance(nas, dict) else {}
        draft = read_draft()
        current = with_nas_marks(draft, nas) if draft is not None else nas
        if not isinstance(body, dict) or body.get("rev") != current.get("rev", 0):
            return 409, {"error": "changed elsewhere", "state": current}
        try:
            new = clean_business_state(body, current, doc["content"])
        except ValueError as e:
            return 400, {"error": str(e)}
        write(draft_path(), new)                      # the NAS changes only at Send to NAS
    return 200, with_nas_marks(new, nas)


def business_file(rel, cfg=None):
    """The file behind /business/files/<rel>, or None: only a path content.json lists, inside the folder."""
    doc = business_doc(cfg)
    if not doc["ok"] or not rel or "\0" in rel or "\\" in rel:
        return None
    listed = {doc["avatar"]} if doc.get("avatar") else set()
    for it in doc["content"]["items"]:
        if isinstance(it, dict):
            listed.update(x for x in [it.get("file"), it.get("silent"), it.get("cover"), *(it.get("files") or [])]
                          if isinstance(x, str))
    if rel not in listed or Path(rel).suffix.lower() not in MEDIA_TYPES:
        return None
    try:
        top = Path(doc["folder"]).resolve(strict=True)
        path = (top / rel).resolve(strict=True)
        if not path.is_file() or not path.is_relative_to(top):
            return None
    except (OSError, ValueError, RuntimeError):
        return None
    return path


def reveal(path):
    import subprocess
    subprocess.Popen(["open", "-R", path])


class Handler(BaseHTTPRequestHandler):
    server_version = "reels_local/1"

    def _cors(self):
        origin = self.headers.get("Origin", "")
        self.send_header("Access-Control-Allow-Origin", origin or "*")
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, PUT, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Range")
        self.send_header("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _json(self, code, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise ValueError("body too large")
        return json.loads(self.rfile.read(n) or b"{}")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def _local_host(self):
        return self.headers.get("Host", "").rsplit(":", 1)[0] in ("127.0.0.1", "localhost")   # not a rebound name

    def _media(self, head):
        """A reel video/cover with Range support, streamed from disk in chunks (never read whole into memory)."""
        path = None
        if self._local_host():
            path = media_path(unquote(self.path.split("?")[0][len("/reels/files/"):]))
        if path is None:
            return self._json(404, {"error": "not found"})
        return self._stream(path, head, MEDIA_TYPES[path.suffix.lower()])

    def _page_on_this_mac(self):
        """A write from the Posts page served on this Mac (or no Origin: curl, the tests), never from another site."""
        origin = self.headers.get("Origin")
        if not origin:
            return True
        host = origin.split("://", 1)[-1].split("/", 1)[0].rsplit(":", 1)[0]
        return host in ("localhost", "127.0.0.1", "[::1]")

    def _business_media(self, head):
        path = None
        if self._local_host():
            path = business_file(unquote(self.path.split("?")[0][len("/business/files/"):]))
        if path is None:
            return self._json(404, {"error": "not found"})
        return self._stream(path, head, MEDIA_TYPES[path.suffix.lower()])

    def _song(self, head):
        """A song for the Music pool section's play button: by its id only (song_path), streamed like a reel."""
        from urllib.parse import parse_qs, urlsplit
        path = None
        if self._local_host():
            path = song_path((parse_qs(urlsplit(self.path).query).get("ref") or [""])[0])
        if path is None:
            return self._json(404, {"error": "not found"})
        return self._stream(path, head, AUDIO_TYPES[path.suffix.lower()])

    def _stream(self, path, head, ctype):
        try:
            f = open(path, "rb")
            st = os.fstat(f.fileno())
        except OSError:
            return self._json(404, {"error": "not found"})
        with f:
            size = st.st_size
            kind, first, last = parse_range(self.headers.get("Range"), size)
            if kind == "bad":
                self.send_response(416)
                self._cors()
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            self.send_response(206 if kind == "part" else 200)
            self._cors()
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Last-Modified", self.date_time_string(st.st_mtime))
            if kind == "part":
                self.send_header("Content-Range", f"bytes {first}-{last}/{size}")
            self.send_header("Content-Length", str(last - first + 1))
            self.end_headers()
            if head:
                return
            left = last - first + 1
            try:
                f.seek(first)
                while left > 0:
                    buf = f.read(min(CHUNK, left))
                    if not buf:
                        break
                    self.wfile.write(buf)
                    left -= len(buf)
            except (BrokenPipeError, ConnectionResetError):
                pass                                 # the player seeked away or closed: normal

    def do_HEAD(self):
        if self.path.startswith("/reels/files/"):
            return self._media(True)
        if self.path.startswith("/business/files/"):
            return self._business_media(True)
        if self.path.split("?")[0] == "/reels/music/play":
            return self._song(True)
        self._json(404, {"error": "not found"})

    def do_GET(self):
        if self.path.startswith("/reels/files/"):
            return self._media(False)
        if self.path.startswith("/business/files/"):
            return self._business_media(False)
        if self.path.split("?")[0] == "/business":
            return self._json(200, business_doc())
        if self.path.split("?")[0] == "/reels/music/play":
            return self._song(False)
        if self.path.split("?")[0] == "/reels/music/uses":
            return self._json(200, read(SONG_USES, {"songs": {}}))
        if self.path.split("?")[0] == "/reels/music/review":
            return self._json(200, {"folders": str(DOWNLOADS / REVIEW_GLOB), "files": review_songs()})
        if self.path.split("?")[0] == "/reveal":
            from urllib.parse import parse_qs, urlsplit
            q = parse_qs(urlsplit(self.path).query)
            path = edit_path((q.get("trip") or [""])[0], (q.get("id") or [""])[0])
            if not path:
                return self._json(404, {"error": "no edited file found for this photo (trip folder mounted?)"})
            reveal(path)
            return self._json(200, {"path": path})
        if self.path.split("?")[0] == "/reels/state":
            return self._json(200, read(STATE, {"queue": [], "posted": {}, "captions": {}}))
        if self.path.split("?")[0] == "/reels/status":
            doc = live_status()
            return self._json(200 if doc else 404, doc or {"error": "the video project's status tool did not answer"})
        if self.path.split("?")[0] == "/reels/export":
            return self._json(200, read(QUEUE, {"items": []}))
        if self.path.split("?")[0] == "/reels/song-feedback":
            return self._json(200, read(SONGS, {"items": []}))
        if self.path.split("?")[0] == "/reels/feedback":
            return self._json(200, read(FEEDBACK, {"items": []}))
        if self.path.split("?")[0] == "/reels/ratings":
            return self._json(200, read(RATINGS, {"items": {}}))
        if self.path.split("?")[0] == "/reels/private":
            return self._json(200, private_state())
        if self.path.split("?")[0] == "/reels/send-to-nas":
            return self._json(200, send_status())
        self._json(404, {"error": "not found"})

    def do_PUT(self):
        if self.path.split("?")[0] == "/business/state":
            if not self._page_on_this_mac():
                return self._json(403, {"error": "only the Posts page on this Mac"})
            try:
                body = self._body()
            except ValueError as e:
                return self._json(400, {"error": str(e)})
            return self._json(*put_business_state(body))
        if self.path.split("?")[0] != "/reels/state":
            return self._json(404, {"error": "not found"})
        try:
            s = clean_state(self._body())
        except ValueError as e:
            return self._json(400, {"error": str(e)})
        write(STATE, s)
        self._json(200, s)

    def do_POST(self):
        if self.path.split("?")[0] in ("/reels/propose", "/reels/send-to-nas"):
            if not self._page_on_this_mac():
                return self._json(403, {"error": "only the Posts page on this Mac"})
            if self.path.split("?")[0] == "/reels/send-to-nas":
                return self._json(*send_start())
            try:
                return self._json(*propose(self._body()))
            except ValueError as e:
                return self._json(400, {"error": str(e)})
        if self.path.split("?")[0] == "/business/send-to-nas":
            if not self._page_on_this_mac():
                return self._json(403, {"error": "only the Posts page on this Mac"})
            return self._json(*send_business())
        if self.path.split("?")[0] == "/reels/rating":
            try:
                return self._json(*reel_rating(self._body()))
            except ValueError as e:
                return self._json(400, {"error": str(e)})
        if self.path.split("?")[0] == "/reels/feedback":
            try:
                return self._json(*reel_feedback(self._body()))
            except ValueError as e:
                return self._json(400, {"error": str(e)})
        if self.path.split("?")[0] == "/reels/private":
            if not self._page_on_this_mac():
                return self._json(403, {"error": "only the Posts page on this Mac"})
            try:
                return self._json(*private_review(self._body()))
            except ValueError as e:
                return self._json(400, {"error": str(e)})
        if self.path.split("?")[0] == "/reels/song-feedback":
            try:
                return self._json(*song_feedback(self._body()))
            except ValueError as e:
                return self._json(400, {"error": str(e)})
        if self.path.split("?")[0] != "/reels/export":
            return self._json(404, {"error": "not found"})
        try:
            body = self._body()
        except ValueError as e:
            return self._json(400, {"error": str(e)})
        ids = [x for x in body.get("ids", []) if isinstance(x, str)]
        caps = body.get("captions") or {}
        valid = known_ids()
        q = read(QUEUE, {"items": []})
        open_ids = {it["id"] for it in q["items"] if it.get("status") in ("queued", "running")}
        added = []
        for i in ids:
            if i not in valid or i in open_ids:
                continue
            item = {"id": i, "requested": dt.datetime.now().isoformat(timespec="seconds"), "status": "queued"}
            if isinstance(caps.get(i), str):
                item["caption"] = caps[i][:5000]
            q["items"].append(item)
            added.append(i)
        write(QUEUE, q)
        self._json(200, {"added": added, "queue": q})

    def log_message(self, fmt, *args):
        sys.stderr.write("reels_local: " + (fmt % args) + "\n")


def helper_on(port):
    """Is it this helper that answers on the port? Only its own answer counts: on 21 Dec 2026 another program's web
    server held the port, every launch took it for the helper, and no note could be saved."""
    import http.client
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        c.request("GET", "/reels/state")
        r = c.getresponse()
        doc = json.loads(r.read()) if r.status == 200 else None
        return isinstance(doc, dict) and "queue" in doc
    except (OSError, ValueError, http.client.HTTPException):
        return False
    finally:
        c.close()


def holder(port):
    """The program that listens on the port, for the log: "Python (pid 123)"."""
    import subprocess
    try:
        out = subprocess.run(["lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-Fpc"],
                             capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        out = ""
    got = {line[:1]: line[1:] for line in reversed(out.splitlines())}
    return f"{got['c']} (pid {got.get('p', '?')})" if got.get("c") else "another program"


def listen(ports):
    """The server on the first free port, or None. The page looks on the same ports (web/js/reels-site.js PORTS)."""
    for p in ports:
        try:
            srv = ThreadingHTTPServer(("127.0.0.1", p), Handler)
        except OSError:
            if helper_on(p):
                return None                         # another copy got it a moment ago: never two of them
            continue
        if p != ports[0]:
            print(f"reels_local: port {ports[0]} is taken by {holder(ports[0])}, using {p} instead")
        return srv
    return None


def main(argv):
    if argv[:1] == ["mark"]:
        return mark_main(argv[1:])
    port = int(argv[argv.index("--port") + 1]) if "--port" in argv else PORT
    ports = (PORT, *SPARE_PORTS) if port == PORT else (port,)      # a second checkout's own port has no spares
    up = next((p for p in ports if helper_on(p)), None)
    srv = None if up else listen(ports)
    if srv is None and not up:                      # started twice at once: the other copy has the port by now
        up = next((p for p in ports if helper_on(p)), None)
    if up:
        print(f"reels_local: already running on port {up}")
        return 0
    if srv is None:
        print(f"reels_local: NOT STARTED, every port is taken: {', '.join(f'{p} by {holder(p)}' for p in ports)}")
        return 1
    print(f"reels_local: http://127.0.0.1:{srv.server_address[1]} → {ROOT}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
