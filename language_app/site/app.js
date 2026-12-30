// Runs after the course itself. Saves everything for offline use and picks up where you left off.
{
  const icon = d => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+d+'</svg>';
  const tabs = {home:["Topics",'<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>'], practice:["Practice",'<rect x="4" y="7" width="13" height="13" rx="2"/><path d="M8 4h10a2 2 0 0 1 2 2v10"/>'], sounds:["Sounds",'<path d="M4 9.5v5h3.5L12 18.500V5.500L7.500 9.500zM15.500 9a4 4 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11"/>'], options:["Options",'<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>']};
  $$(".top nav a").forEach(a => { const [name, d] = tabs[a.getAttribute("href").slice(1)]; if (a.id === "brand") a.insertAdjacentHTML("afterbegin", icon(d)+'<span class="tp">'+name+'</span>'); else a.innerHTML = icon(d)+'<span>'+name+'</span>'; });

  const phone = /iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const installed = navigator.standalone === true || matchMedia("(display-mode:standalone)").matches;
  const files = Object.keys(APP.audio).map(fileOf), STORE = "road-audio"; let have = 0, state = "idle", shell = false, busy = false, out = false, fresh = false, touched = false, openNew = () => location.reload();

  const W = "road.where", keep = () => { try { localStorage.setItem(W, JSON.stringify({h:at, y:Math.round(scrollY), t:Date.now()})); } catch (e) {} };

  const show = () => {
    const box = $("#offline"); document.body.classList.toggle("in-topic", at.startsWith("u-")); if (!box) return;
    const onOptions = at === "options", ready = shell && have === files.length;
    const card = (b, p, x = "") => '<div class="save"><b>'+b+'</b><p class="soft">'+p+'</p>'+x+'</div>', prog = '<div class="bar"><i style="width:'+Math.round(have/files.length*100)+'%"></i></div>';
    if (fresh) box.innerHTML = card("A new version is ready", "It opens in a second and keeps your ticks.", '<button class="btn" type="button" id="newnow">Open it now</button>');
    else if (out && shell) box.innerHTML = card("Sign in again to get updates", "Everything saved on this device keeps working, also without internet.", '<a class="btn" href="/login">Sign in</a>');
    else if (ready) box.innerHTML = onOptions ? card("Ready for offline", "Every page and recording is saved on this device. Chinese uses the voice built into your phone.") : (phone && !installed ? card("Put it on your home screen", "Tap Share (it may be behind the ••• button), then Add to Home Screen, and open it from there.") : "");
    else if (phone && !installed) box.innerHTML = card("Put it on your home screen", "Tap Share (it may be behind the ••• button), then Add to Home Screen. Open it from the new icon and it saves itself for offline use.");
    else if (state === "saving") box.innerHTML = card("Saving for offline: "+Math.round(have/files.length*100)+"%", "You can use everything while it saves. Keep the app open until it's done.", prog);
    else if (state === "signin") box.innerHTML = card("Sign in again to finish saving", "What's already saved keeps working.", '<a class="btn" href="/login">Sign in</a>');
    else if (state === "stopped") box.innerHTML = card("Not everything is saved yet", have+" of "+files.length+" recordings are on this device. It carries on by itself when you're online.", prog+'<button class="btn" type="button" id="savenow">Try now</button>');
    else if (state === "nospace") box.innerHTML = card("Your phone is out of space", "Free up about 50 MB, then try again.", '<button class="btn" type="button" id="savenow">Try again</button>');
    else box.innerHTML = installed || !("serviceWorker" in navigator) ? "" : card("Use it without internet", "Saves every recording on this device, about 32 MB.", '<button class="btn" type="button" id="savenow">Save for offline</button>');
    const b = $("#savenow"); if (b) b.onclick = saveAll; const n = $("#newnow"); if (n) n.onclick = () => openNew();
  };
  addEventListener("road:view", show);

  const count2 = async () => { const c = await caches.open(STORE), keys = new Set((await c.keys()).map(r => { const u = new URL(r.url); return u.pathname+u.search; })); have = files.filter(f => keys.has(f)).length; return [c, files.filter(f => !keys.has(f)), keys]; };
  async function saveAll() {
    if (busy) return; busy = true;
    try {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      const [c, todo] = await count2(); state = todo.length ? "saving" : "done"; show();
      const one = async () => { while (todo.length && state === "saving") { const f = todo.shift(), r = await fetch(f, {credentials:"same-origin"});
        if (r.status === 401) { state = "signin"; return; } if (!r.ok || !/javascript/.test(r.headers.get("content-type") || "")) throw new Error("bad file");
        await c.put(f, r); have++; show(); } };
      await Promise.all([one(), one(), one()]);
      if (state === "saving") state = "done";
      if (have === files.length) { const [cc, left, keys] = await count2(); if (!left.length) for (const k of keys) if (!files.includes(k)) await cc.delete(k); }
    } catch (e) { state = e && e.name === "QuotaExceededError" ? "nospace" : "stopped"; }
    busy = false; show();
  }
  if ("serviceWorker" in navigator && "caches" in window) {
    const sw = navigator.serviceWorker, had = !!sw.controller, inUse = () => touched || at === "practice" || !spk.paused;
    sw.register("/sw.js", {updateViaCache:"none"}).catch(() => {});
    // A new version takes over by itself while you're not using the page. If you are, a card offers it and nothing is interrupted.
    let again = false; const open = openNew = () => { if (again) return; again = true; if (at.startsWith("u-")) { keep(); history.replaceState(null, "", location.pathname); } location.reload(); };
    sw.addEventListener("controllerchange", () => { if (!had) return; fresh = true; if (inUse()) show(); else open(); });
    for (const k of ["pointerdown", "keydown", "wheel"]) addEventListener(k, () => { touched = true; }, {capture:true, passive:true});
    // The saved copy opens without asking the server, so ask whether this device is still signed in: signed out means no updates.
    const check = async () => { try { const r = await fetch("/sw.js", {cache:"no-store", credentials:"same-origin"}); const o = r.status === 401; if (o !== out) { out = o; show(); } } catch (e) {} };
    let asked = Date.now(); check();
    addEventListener("visibilitychange", async () => {
      if (document.visibilityState !== "visible") return; if (fresh) { if (at !== "practice" && spk.paused) open(); return; }
      if (Date.now()-asked < 6e4) return; asked = Date.now(); touched = false; check(); const r = await sw.getRegistration(); if (r) r.update().catch(() => {});
    });
    navigator.serviceWorker.ready.then(async () => { shell = true; await count2(); show(); if (installed || have) saveAll(); });
    addEventListener("online", () => { if (state === "stopped") saveAll(); });
  }
  // iPhones only allow sound that starts in a tap: the first tap anywhere wakes the player with a silent clip.
  addEventListener("click", () => { if (!spk.src) { spk.src = "data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA=="; spk.play().catch(() => {}); } }, {once:true, capture:true});
  if (navigator.audioSession) try { navigator.audioSession.type = "playback"; } catch (e) {}

  // Reopen on the page you were reading, if that was in the last six hours.
  addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") keep(); });
  if (!location.hash) try { const w = JSON.parse(localStorage.getItem(W) || "null"); if (w && Date.now()-w.t < 216e5 && /^u-[a-z-]+$/.test(w.h) && TOPICS.some(t => "u-"+t.slug === w.h)) { history.replaceState(null, "", "#"+w.h); route(); requestAnimationFrame(() => scrollTo(0, w.y)); } } catch (e) {}
  show();
}
