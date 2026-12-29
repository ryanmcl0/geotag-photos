// learn.ryanmcl.com: the language course behind one password. Everything is locked unless it's listed in OPEN.
import {DurableObject} from "cloudflare:workers";
const OPEN = new Set(["/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/apple-touch-icon.png", "/robots.txt"]);
const YEAR = 365*86400, NAME = "__Host-road", enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const key = env => crypto.subtle.importKey("raw", enc.encode(env.COOKIE_SECRET), {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
const sign = async (env, text) => hex(await crypto.subtle.sign("HMAC", await key(env), enc.encode(text)));
// Compares keyed hashes, so neither the length nor the matching part of a guess can be timed.
const same = async (env, a, b) => { const x = await sign(env, "cmp\n"+a), y = await sign(env, "cmp\n"+b); let d = 0; for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i); return d === 0; };
// The password is part of the signature: changing it signs every device out.
const pass = (env, until) => sign(env, "road\n"+until+"\n"+env.SITE_PASSWORD);
async function signedIn(req, env) {
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)__Host-road=(\d{10})\.([0-9a-f]{64})(?:;|$)/);
  return !!m && +m[1] > Date.now()/1000 && await same(env, m[2], await pass(env, m[1]));
}
// same-origin and not no-referrer: with that, browsers send "Origin: null" and the sign-in check below refuses everyone.
const HEAD = {"x-robots-tag":"noindex, nofollow", "x-content-type-options":"nosniff", "referrer-policy":"same-origin", "x-frame-options":"DENY", "strict-transport-security":"max-age=31536000",
  "permissions-policy":"camera=(), microphone=(), geolocation=()",
  "content-security-policy":"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; media-src data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"};
const out = (r, extra = {}) => { const h = new Headers(r.headers); for (const [k, v] of Object.entries({...HEAD, "cache-control":"private, no-store", ...extra})) h.set(k, v); return new Response(r.body, {status:r.status, headers:h}); };
const page = (note, status, extra) => out(new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Road languages</title><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#0a4f9e"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Languages"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/manifest.webmanifest">
<style>body{margin:0;min-height:100svh;display:grid;place-items:center;background:#0a4f9e;color:#fff;font:17px/1.5 system-ui,sans-serif}form{width:min(340px,calc(100vw - 48px))}h1{font-size:2rem;line-height:1.1;margin:0 0 18px}label{font-weight:600}input,button{box-sizing:border-box;width:100%;min-height:52px;border:0;border-radius:10px;font:inherit;padding:0 14px;margin-top:8px}input{background:#fff;color:#17191c}button{background:#f4c20d;color:#17191c;font-weight:700;margin-top:14px}.u{position:absolute;opacity:0;pointer-events:none;height:0;min-height:0}p{margin:0 0 14px;color:#ffe48a}:focus-visible{outline:3px solid #f4c20d;outline-offset:2px}</style>
<form method="post" action="/login"><h1>Road languages</h1>${note ? `<p role="alert">${note}</p>` : ""}<input class="u" name="username" value="road" autocomplete="username" tabindex="-1" aria-hidden="true" readonly><label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required autofocus><button>Open</button></form></html>`, {status, headers:{"content-type":"text/html; charset=utf-8"}}), extra);

// One strict counter per visitor: 8 tries a minute, 60 an hour. Cloudflare's own rate limit binding was tried first and let
// 60 of 60 guesses through, because every machine keeps its own count. This one is a single object, so nothing slips past it.
export class Tries extends DurableObject {
  async take() {
    const now = Date.now(), t = ((await this.ctx.storage.get("t")) || []).filter(x => now-x < 36e5);
    if (t.length >= 60 || t.filter(x => now-x < 6e4).length >= 8) return false;
    t.push(now); await this.ctx.storage.put("t", t); await this.ctx.storage.setAlarm(now+36e5); return true;
  }
  async clear() { await this.ctx.storage.deleteAlarm(); await this.ctx.storage.deleteAll(); }
  async alarm() { await this.ctx.storage.deleteAll(); }
}
// IPv6 hands every home billions of addresses, so there the whole /64 counts as one visitor.
export const visitor = ip => { if (!ip || !ip.includes(":")) return ip || "local"; const [a, b] = ip.toLowerCase().split("::"), l = a ? a.split(":") : [], q = b ? b.split(":") : []; const all = b === undefined ? l : [...l, ...Array(Math.max(0, 8-l.length-q.length)).fill("0"), ...q]; return all.slice(0, 4).map(x => x.replace(/^0+(?=.)/, "")).join(":")+"::/64"; };

export default {
  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname, local = env.LOCAL === "yes" && url.hostname === "127.0.0.1";
    if (url.hostname !== env.HOST && !local) return new Response("Not found", {status:404});
    if (url.protocol === "http:" && !local) return Response.redirect("https://"+env.HOST+"/", 301);
    if (req.method !== "GET" && req.method !== "HEAD" && !(req.method === "POST" && path === "/login")) return out(new Response("Not allowed", {status:405}));
    if (OPEN.has(path)) { const r = await env.ASSETS.fetch(new Request(url.origin+path)); return out(r, r.ok ? {"cache-control":"public, max-age=3600"} : {}); }
    if (!env.COOKIE_SECRET || !env.SITE_PASSWORD) return page("No password has been set yet, so nothing can be opened.", 503);   // locked until both exist
    if (path === "/login" && req.method === "POST") {
      const from = req.headers.get("origin"); if (from && from !== url.origin) return out(new Response("Not allowed", {status:403}));
      const tries = env.TRIES.getByName(visitor(req.headers.get("cf-connecting-ip")));
      if (!await tries.take()) return page("Too many tries. Wait a minute, then try again.", 429);
      let guess = ""; try { guess = String((await req.formData()).get("password") || "").slice(0, 200); } catch (e) {}
      if (!guess || !await same(env, guess, env.SITE_PASSWORD)) return page("That's not the right password.", 401);
      await tries.clear();
      const until = String(Math.floor(Date.now()/1000)+YEAR);
      return out(new Response(null, {status:303, headers:{location:"/", "set-cookie":`${NAME}=${until}.${await pass(env, until)}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Lax`}}));
    }
    const ok = await signedIn(req, env);
    if (path === "/login") return ok ? out(new Response(null, {status:303, headers:{location:"/"}})) : page("", 200);
    if (!ok) return page("", 401);
    const want = path === "/" ? "/index.html" : path;
    if (!/^\/(index\.html|sw\.js|audio\/[a-z-]+\.js)$/.test(want)) return out(new Response("Not found", {status:404}));
    const r = await env.ASSETS.fetch(new Request(url.origin+want));
    return out(r, r.ok && want === "/index.html" ? {"x-road":"course"} : {});
  }
};
