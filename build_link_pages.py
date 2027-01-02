#!/usr/bin/env python3
"""
List the pages a link to one photo can lead back to (web/js/gallery.js).

Writes web/collections/link_pages.json, for visitors with See All only (the middleware
gates every collections/ file that isn't on its public list):
  open    pages anyone can open; a link names them as they are
  codes   {page: code} for the others; a link carries the code

A page is a blog post or a section of a collection page, found in the built files, so a
new one is listed by itself. Codes are random and kept in config/link_codes.json: a page
keeps its code, and a code is never used again.

Runs from build_collections.py and deploy.py; standalone: ./build_link_pages.py
"""

import json
import re
import secrets
from pathlib import Path

ROOT = Path(__file__).parent.resolve()
LETTERS, DIGITS = 'bcdfghjkmnpqrstvwxz', '23456789'      # nothing to misread, no words


def _load(path):
    return json.loads(path.read_text()) if path.exists() else None


def _sections(doc, page, only_open=False):
    """<page>/<tile> and <page>/<tile>/<section> for everything in a collection file."""
    for tile in (doc or {}).get('tiles', []):
        if only_open and (tile.get('locked') or tile.get('preview')):
            continue
        yield f"{page}/{tile['id']}"
        for sub in (tile.get('subtiles') or []) + [s for x in tile.get('sections') or [] for s in x.get('subtiles') or []]:
            yield f"{page}/{tile['id']}/{sub['id']}"


def collect(web, middleware):
    """(open pages, all pages), each sorted."""
    public_files = re.search(r'PUBLIC_COLLECTIONS = \[(.*?)\]', middleware, re.S)
    public_files = set(re.findall(r"'([^']+)'", public_files[1])) if public_files else set()
    everyone, every = set(), set()
    for html in sorted(web.glob('*.html')):
        text = html.read_text()
        if 'js/china.js' not in text:
            continue
        name = re.search(r'COLLECTION_ID\s*=\s*"([\w-]+)"', text)
        name, page = name[1] if name else 'china', html.stem
        public = _load(web / 'collections' / f'{name}.json')
        every |= {page, *_sections(_load(web / 'collections' / f'{name}.all.json') or public, page)}
        if f'/collections/{name}.json' in public_files:
            everyone |= {page, *_sections(public, page, only_open=True)}
    for file in sorted((web / 'blogs').glob('*.json')):
        post = _load(file) if file.name.count('.') == 1 else None      # not <slug>.zh.json, <slug>.all.json
        if post:
            every.add(f'blogs/{file.stem}')
            if post.get('public') is True:
                everyone.add(f'blogs/{file.stem}')
    return sorted(everyone), sorted(every | everyone)


def assign(pages, codes):
    """codes with one added for every page that has none."""
    codes, used = dict(codes), set(codes.values())
    for page in pages:
        while page not in codes:
            code = ''.join(secrets.choice(LETTERS + DIGITS) for _ in range(4))
            if code not in used and any(c in DIGITS for c in code) and any(c in LETTERS for c in code):
                codes[page] = code
                used.add(code)
    return codes


def build(echo=print, root=ROOT):
    everyone, every = collect(root / 'web', (root / 'functions' / '_middleware.ts').read_text())
    gated = [p for p in every if p not in set(everyone)]
    kept = root / 'config' / 'link_codes.json'
    old = _load(kept) or {}
    codes = assign(gated, old)
    if codes != old:
        kept.write_text(json.dumps(codes, indent=1, ensure_ascii=False, sort_keys=True) + '\n')
    (root / 'web' / 'collections' / 'link_pages.json').write_text(
        json.dumps({'open': everyone, 'codes': {p: codes[p] for p in gated}}, ensure_ascii=False, separators=(',', ':')))
    echo(f'  link pages: {len(everyone)} open, {len(gated)} by code')


if __name__ == '__main__':
    build()
