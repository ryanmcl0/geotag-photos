#!/usr/bin/env python3
"""private_reels_migrate — once, after Posts ▸ Reels ▸ Private went in (owner 2026-12-12: "all private reels go to a
separate tab … private and public will be completely separated"): the verdicts he already gave private reels on the
public Review move to the Private tab's own local files, so nothing is lost and nothing about them stays public.

Which reels: those private by the reel list (web/phone/reels/reels.json "private": true, written by the video
project's tools/vlog/reel_site.py; rerun it first so the records carry the flag), not moved back with "Not private".
For each:
  - in the post queue (any line, posted or not) or ticked Posted on the Profile list: he approved it for posting
    (private_eskilite_30000km: "Actually, it's fine to post this one"), so it STAYS PUBLIC: "private": false is written
    for it into its delivery folder's reel_labels.json (the label beats the folder name in reel_site.py) and into its
    record in reels.json, so it counts as public at once, before the next reel_site.py run;
  - otherwise its public state moves across:
      marked Private (reel_queue.private)   → a private "keep" with that note and his stars (reel_ratings.json)
      on the reject list                    → a private "reject" with its reason
      on the shortlist, or an open fix note → a private "shortlist" with the note (a handled note stays handled, so a
                                              fixed reel comes back to Private ▸ To review marked with the fix)
      stars or a Post + note only           → a private "keep"
    and every note of it in reel_feedback.json moves, whole (status, fixed, fixed_time, history kept; kind "post"
    becomes "keep"), into private_feedback.json; its stars leave reel_ratings.json; its lines leave the Posts
    document (reel_queue.shortlist / private / for_vlog / no_instagram, reel_rejects), which is mirrored to the live site.
A reel he marked Private on Review that the reel list does not call private keeps its mark in the Posts document (it is
what keeps the bot off it); only its stars and its note are copied to a private "keep", and its stars leave
reel_ratings.json. A reel that already has a private verdict keeps it (run twice, the second run changes nothing).

Every file it changes is first copied beside itself with the time in its name (<name>.<YYYYmmdd-HHMMSS>.bak.json; the
Posts document to web/phone/reels/posts_doc.<time>.bak.json). No note is ever deleted: a moved note is in
private_feedback.json before it leaves reel_feedback.json, and in the backup.

    python3 tools/private_reels_migrate.py --dry-run     say what would move, write nothing
    python3 tools/private_reels_migrate.py               do it (the local Posts server, localhost:8788, must be up)
"""
import argparse
import copy
import datetime as dt
import json
import shutil
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
ROOT = REPO / "web" / "phone" / "reels"
SFC_MARK = "/Short Form Content/"
LABELS_FILE = "reel_labels.json"


def read(path, default):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def name(p):
    return str(p or "").rsplit("/", 1)[-1]


def same(path):
    """The page's match (posts-queue.js sameReel): the path, else the file name."""
    n = name(path)
    return lambda p: bool(p) and (p == path or (bool(n) and name(p) == n))


def labels_file(path):
    """The delivery folder's reel_labels.json for a reel under Short Form Content, or None."""
    if SFC_MARK not in str(path):
        return None
    head, rest = str(path).split(SFC_MARK, 1)
    return Path(head + SFC_MARK + rest.split("/", 1)[0]) / LABELS_FILE


def migrate(reels, q, rj, feedback, ratings, state, previews, pfeedback):
    """The whole move, pure (copies in, new copies out) → dict with q, rj, feedback, ratings, previews, pfeedback, labels
    ({labels file: [stems]}), public_ids (records to mark "private": false), moved_notes (the public items moved, as
    they were) and lines (what happened, per reel)."""
    q = copy.deepcopy(q or {})
    rj = copy.deepcopy(rj or {"items": []})
    feedback = copy.deepcopy(feedback if isinstance(feedback, dict) else {"items": []})
    ratings = copy.deepcopy(ratings if isinstance(ratings, dict) else {"items": {}})
    previews = copy.deepcopy(previews if isinstance(previews, dict) else {})
    pfeedback = copy.deepcopy(pfeedback if isinstance(pfeedback, dict) else {})
    previews.setdefault("items", [])
    previews.setdefault("not_private", [])
    pfeedback.setdefault("items", [])
    items_q = q.get("items") or []
    posted_ticks = (state or {}).get("posted") or {}
    rating_items = ratings.get("items") if isinstance(ratings.get("items"), dict) else {}
    ratings["items"] = rating_items
    have = {it.get("id") for it in previews["items"] if isinstance(it, dict)}
    over = previews["not_private"]
    out = {"labels": {}, "public_ids": [], "moved_notes": [], "lines": []}

    def overridden(r):
        return any(isinstance(o, dict) and (o.get("id") == r.get("id") or o.get("path") == r.get("path")) for o in over)

    def notes_of(rid):
        return [it for it in feedback.get("items") or [] if isinstance(it, dict) and it.get("id") == rid]

    def add_review(r, verdict, time, **kw):
        it = {"id": r["id"], "path": r.get("path"), "title": r.get("title"), "trip": r.get("trip"), "verdict": verdict,
              "time": time or dt.datetime.now().isoformat(timespec="seconds")}
        it.update({k: v for k, v in kw.items() if v})
        previews["items"].append(it)
        have.add(r["id"])
        return it

    def move_notes(r, notes):
        known = {json.dumps(x, sort_keys=True) for x in pfeedback["items"]}
        for it in notes:
            out["moved_notes"].append(it)
            moved = dict(it, kind="keep") if it.get("kind") == "post" else dict(it)
            if json.dumps(moved, sort_keys=True) not in known:
                pfeedback["items"].append(moved)
        feedback["items"] = [x for x in feedback.get("items") or [] if not any(x is n for n in notes)]

    for r in (reels or {}).get("reels") or []:
        if not isinstance(r, dict) or not r.get("path") or not r.get("id"):
            continue
        rid, path = r["id"], r["path"]
        match = same(path)
        pv = next((i for i in q.get("private") or [] if isinstance(i, dict) and match(i.get("path"))), None)
        stars = (rating_items.get(rid) or {}).get("stars")
        if r.get("private") is not True or overridden(r):
            # marked Private on Review only (rule b): its stars and note become a private keep, the mark stays
            if pv and rid not in have and (stars or pv.get("note")):
                add_review(r, "keep", pv.get("time"), stars=stars, note=pv.get("note"))
                rating_items.pop(rid, None)
                out["lines"].append((rid, path, "marked Private on Review: its stars / note copied to a private keep "
                                                 "(the mark stays in the Posts document)"))
            continue
        queued = [i for i in items_q if isinstance(i, dict) and match(i.get("path"))]
        if queued or posted_ticks.get(rid):
            lf = labels_file(path)
            if lf:
                out["labels"].setdefault(str(lf), []).append(Path(path).stem)
            out["public_ids"].append(rid)
            why = "posted" if any(i.get("status") == "posted" for i in queued) or posted_ticks.get(rid) else "in the post queue"
            out["lines"].append((rid, path, f"STAYS PUBLIC ({why}): \"private\": false written to {lf or 'reels.json only'}"))
            continue
        sl = [i for i in q.get("shortlist") or [] if isinstance(i, dict) and match(i.get("path"))]
        rjx = [i for i in rj.get("items") or [] if isinstance(i, dict) and match(i.get("path"))]
        notes = notes_of(rid)
        open_fix = next((n for n in notes if n.get("status") == "open" and n.get("kind") != "post"), None)
        post_note = next((n for n in notes if n.get("kind") == "post"), None)
        last_fix = sorted((n for n in notes if n.get("kind") != "post"),
                          key=lambda n: str(n.get("fixed_time") or n.get("time") or ""))[-1:] or [None]
        said = []
        if rid in have:
            said.append("already has a private verdict: kept as it is")
        elif pv:
            add_review(r, "keep", pv.get("time"), stars=stars, note=pv.get("note") or (post_note or {}).get("note"))
            said.append("Private → private keep" + (f" {stars}★" if stars else ""))
        elif rjx:
            add_review(r, "reject", rjx[0].get("rejected"), reason=rjx[0].get("reason") or "No reason given")
            said.append(f"rejected → private reject ({rjx[0].get('reason')})")
        elif sl or open_fix:
            src = open_fix or last_fix[0] or {}
            add_review(r, "shortlist", (sl[0].get("added") if sl else None) or src.get("time"), note=src.get("note"))
            said.append("shortlist → private shortlist" + (" (fixed since: back to Private ▸ To review)"
                                                           if not open_fix and last_fix[0] else ""))
        elif stars or post_note:
            add_review(r, "keep", (post_note or {}).get("time") or (rating_items.get(rid) or {}).get("time"),
                       stars=stars, note=(post_note or {}).get("note"))
            said.append("stars / note → private keep")
        if notes:
            move_notes(r, notes)
            said.append(f"{len(notes)} note(s) → private_feedback.json")
        if rid in rating_items:
            rating_items.pop(rid)
            said.append("stars left reel_ratings.json")
        gone = []
        if sl:
            q["shortlist"] = [i for i in q.get("shortlist") or [] if not match(i.get("path"))]
            gone.append("shortlist")
        if rjx:
            rj["items"] = [i for i in rj.get("items") or [] if not match(i.get("path"))]
            gone.append("reject list")
        if pv:
            q["private"] = [i for i in q.get("private") or [] if not match(i.get("path"))]
            gone.append("private mark")
        for k in ("for_vlog", "no_instagram"):
            if any(match(p) for p in q.get(k) or [] if isinstance(p, str)):
                q[k] = [p for p in q.get(k) or [] if not (isinstance(p, str) and match(p))]
                gone.append(k)
        if gone:
            said.append("off the Posts document: " + ", ".join(gone))
        out["lines"].append((rid, path, "; ".join(said) if said else "nothing public to move"))
    for k in ("shortlist", "private", "for_vlog", "no_instagram"):
        if k in q and not q[k]:
            del q[k]
    out.update(q=q, rj=rj, feedback=feedback, ratings=ratings, previews=previews, pfeedback=pfeedback)
    return out


def backup(path, stamp):
    path = Path(path)
    if path.exists():
        dst = path.with_name(f"{path.stem}.{stamp}.bak{path.suffix}")
        shutil.copy2(path, dst)
        return dst
    return None


def write(path, data):
    path = Path(path)
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--dry-run", action="store_true", help="say what would move, write nothing")
    a = ap.parse_args(argv)
    reels = read(ROOT / "reels.json", {})
    if not any("private" in r for r in reels.get("reels") or [] if isinstance(r, dict)):
        print("reels.json has no \"private\" field yet: run the video project's tools/vlog/reel_site.py first")
        return 1
    sys.path.insert(0, str(REPO))
    import post                                              # .env.deploy, the posts cookie, the local dev server
    env = post.load_env()
    base = post.LOCAL_BASE
    if not post.server_up(base, env):
        print("the local Posts server (localhost:8788) isn't running: nothing done")
        return 1
    files = {k: ROOT / f for k, f in (("feedback", "reel_feedback.json"), ("ratings", "reel_ratings.json"),
                                      ("state", "state.json"), ("previews", "private_reviews.json"),
                                      ("pfeedback", "private_feedback.json"))}
    got = {k: read(p, {}) for k, p in files.items()}
    doc = post.read_doc(base, env)
    m = migrate(reels, doc.get("reel_queue"), doc.get("reel_rejects"), got["feedback"], got["ratings"], got["state"],
                got["previews"], got["pfeedback"])
    for rid, path, what in m["lines"]:
        print(f"{rid}: {what}\n  {path}")
    if not m["lines"]:
        print("no private reel has public state: nothing to move")
    if a.dry_run:
        print("dry run: nothing written")
        return 0
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    # 1. the private files first (a note is there before it leaves the public file)
    for k in ("previews", "pfeedback"):
        if m[k] != got[k]:
            backup(files[k], stamp)
            m[k]["updated"] = dt.datetime.now().isoformat(timespec="seconds")
            write(files[k], m[k])
    # 2. the reels that stay public: their labels and their records
    for lf, stems in m["labels"].items():
        lab = read(lf, {})
        lab = lab if isinstance(lab, dict) else {}
        for s in stems:
            e = lab.get(s) if isinstance(lab.get(s), dict) else {}
            e["private"] = False
            lab[s] = e
        if Path(lf).parent.is_dir():
            backup(lf, stamp)
            write(lf, lab)
            print(f"wrote \"private\": false for {', '.join(stems)} in {lf}")
        else:
            print(f"NOT WRITTEN (folder not there: SSD unmounted?): {lf}; reels.json is patched, but reel_site.py would "
                  "make these private again")
    if m["public_ids"]:
        live = read(ROOT / "reels.json", {})
        for r in live.get("reels") or []:
            if isinstance(r, dict) and r.get("id") in m["public_ids"]:
                r["private"] = False
        backup(ROOT / "reels.json", stamp)
        write(ROOT / "reels.json", live)
    # 3. the Posts document (mirrored to the live site), again on a fresh copy if it moved on meanwhile
    for attempt in range(5):
        if attempt:
            doc = post.read_doc(base, env)
            m2 = migrate(reels, doc.get("reel_queue"), doc.get("reel_rejects"), got["feedback"], got["ratings"],
                         got["state"], got["previews"], got["pfeedback"])
            m["q"], m["rj"] = m2["q"], m2["rj"]
        if m["q"] == (doc.get("reel_queue") or {}) and m["rj"] == (doc.get("reel_rejects") or {"items": []}):
            break
        if attempt == 0:
            write(ROOT / f"posts_doc.{stamp}.bak.json", doc)
        try:
            post.write_doc(base, env, "main", doc.get("posts", []), doc.get("version", 0), reel_queue=m["q"],
                           reel_rejects=m["rj"] if doc.get("reel_rejects") is not None or m["rj"].get("items") else None)
            print("the Posts document: saved")
            break
        except Exception as e:                                   # a save meanwhile (409): read again and redo it
            if getattr(e, "code", None) != 409:
                raise
    else:
        print("the Posts page kept changing: the Posts document NOT saved (the private files are written; run again)")
        return 1
    # 4. the public notes and stars, read again just now (the helper may have written meanwhile): only what moved leaves
    moved = {json.dumps(n, sort_keys=True) for n in m["moved_notes"]}
    if moved:
        fb = read(files["feedback"], {"items": []})
        keep = [it for it in fb.get("items") or [] if json.dumps(it, sort_keys=True) not in moved]
        if len(keep) != len(fb.get("items") or []):
            backup(files["feedback"], stamp)
            fb["items"] = keep
            write(files["feedback"], fb)
    gone = set((got["ratings"].get("items") or {})) - set(m["ratings"]["items"])
    if gone:
        rt = read(files["ratings"], {"items": {}})
        backup(files["ratings"], stamp)
        for rid in gone:
            (rt.get("items") or {}).pop(rid, None)
        write(files["ratings"], rt)
    print(f"done (backups: *.{stamp}.bak.json beside each file changed)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
