/**
 * GET /photo/<trip>/<photo name>: a link to one photo. It is the trip's gallery page
 * (web/gallery.html), which opens full screen on that photo, or goes on to the page the
 * link was taken from (?from=, see js/gallery.js) or the blog the picture belongs to.
 *
 * The page goes out with the photo's own share card, so a link in a chat shows the
 * photo, but only for a photo the /photos proxy would hand to a stranger. Everything
 * else (private, blocked, no such photo, no such trip) gets one and the same 404: the
 * plain gallery page, which names nothing and lets See All visitors carry on. Cookies
 * don't change the answer.
 */

import { openToAnyone } from '../photos/[[path]]';

interface Env {
    PHOTOS_BUCKET: R2Bucket;
    CF_ALL_PASSWORD: string;
    CF_POSTS_PASSWORD: string;
    CF_COOKIE_SECRET: string;
    ASSETS: Fetcher;
}

const SITE = 'https://ryanmcl.com';
// WhatsApp leaves out a card picture over 600 KB; the thumbnail stands in for those.
const MAX_CARD_BYTES = 600_000;

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

export const onRequest: PagesFunction<Env> = async (context) => {
    const parts = (context.params.path as string[] || []).map(decode);
    if (parts.length !== 2 || parts.some(p => !p || p.includes('/'))) {
        return new Response('Not found', { status: 404 });
    }
    const [trip, name] = parts;
    const asset = (path: string) => context.env.ASSETS.fetch(new URL(path, context.request.url));

    // Bytes of one of the photo's files, or 0 when there is none. The dev server's bucket
    // is empty, so there it looks for the same file in web/trips, as the proxy does.
    const local = new URL(context.request.url).hostname !== new URL(SITE).hostname;
    const size = async (kind: string) => {
        const stored = await context.env.PHOTOS_BUCKET.head(`${trip}/${kind}/${name}.webp`);
        if (stored) return stored.size;
        if (!local) return 0;
        const file = await asset(`/trips/${encodeURIComponent(trip)}/${kind}/${encodeURIComponent(name)}.webp`);
        if (!file.ok || !(file.headers.get('Content-Type') || '').startsWith('image/')) return 0;
        return (await file.arrayBuffer()).byteLength;
    };
    let card = '';
    try {
        if (await openToAnyone(context, trip, name)) {
            const display = await size('display');
            const kind = display && display <= MAX_CARD_BYTES ? 'display' : await size('thumbnails') ? 'thumbnails' : '';
            if (kind) card = `${SITE}/photos/${encodeURIComponent(trip)}/${kind}/${encodeURIComponent(name)}.webp`;
        }
    } catch { /* storage unreachable: the page still opens, without a card */ }

    // Relative addresses in the page start from the site's root, not from /photo/<trip>/.
    let page = new HTMLRewriter().on('head', { element(el) { el.prepend('<base href="/">', { html: true }); } });
    if (card) {
        // The trip's name, unless the trip itself is private (single photos of one can be public), or the title
        // of the blog the picture belongs to.
        let title = 'Photo';
        try {
            if (trip.startsWith('blog-')) {
                const blog = await (await asset(`/blogs/${encodeURIComponent(trip.slice(5))}.json`)).json() as { title?: string };
                if (blog.title) title = blog.title;
            } else {
                const index = await (await asset('/trips/index.json')).json() as { trips?: { id: string; name?: string; public?: boolean }[] };
                const t = (index.trips || []).find(x => x.id === trip);
                if (t && t.name && t.public !== false) title = t.name.replace(/^\d{4}[:\d]*\s+/, '');
            }
        } catch { /* the plain title */ }
        const from = new URL(context.request.url).searchParams.get('from') || '';
        const end = /^[\w-]+(\/[\w.-]+)*$/.test(from) && from.length <= 120 ? `?from=${from}` : '';
        const set = (property: string, content: string) => {
            page = page.on(`meta[property="${property}"]`, { element(el) { el.setAttribute('content', content); } });
        };
        set('og:title', `${title} · Ryan McLoughlin`);
        set('og:description', 'Photo by Ryan McLoughlin.');
        set('og:image', card);
        set('og:url', `${SITE}/photo/${encodeURIComponent(trip)}/${encodeURIComponent(name)}${end}`);
        page = page
            .on('meta[property="og:image:width"], meta[property="og:image:height"]', { element(el) { el.remove(); } })
            .on('title', { element(el) { el.setInnerContent(`${title} · Ryan McLoughlin`); } });
    }
    const gallery = await asset('/gallery');
    return page.transform(new Response(gallery.body, { status: card ? 200 : 404, headers: gallery.headers }));
};
