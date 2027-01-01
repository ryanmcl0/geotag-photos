// The app as a phone sees it: sign in, save everything, then switch the server off and use it.
import {spawn,spawnSync} from 'child_process';import fs from 'fs';import os from 'os';
const here=new URL('.',import.meta.url).pathname.replace(/%20/g,' '),P=18791,B='http://127.0.0.1:'+P,env=Object.fromEntries(fs.readFileSync(here+'.dev.vars','utf8').trim().split('\n').map(l=>l.split(/=(.*)/s)));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let bad=0;const t=(n,ok,x='')=>{if(!ok)bad++;console.log(ok?'ok   ':'FAIL ',n,x)};
let srv;const start=async()=>{srv=spawn('wrangler',['dev','--ip','127.0.0.1','--port',P,'--inspector-port','18792'],{cwd:here,stdio:'ignore',detached:true,env:{...process.env,WRANGLER_SEND_METRICS:'false'}});for(let i=0;i<80;i++){try{await fetch(B+'/robots.txt');return}catch{}await sleep(250)}throw 'server'};
const stop=async()=>{try{process.kill(-srv.pid)}catch{}for(let i=0;i<40;i++){try{await fetch(B+'/robots.txt')}catch{return}await sleep(200)}throw 'still up'};
await start();const prof=fs.mkdtempSync(os.tmpdir()+'/road-');
const ch=spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--remote-debugging-port=9379','--user-data-dir='+prof,'--no-first-run','--mute-audio','--autoplay-policy=no-user-gesture-required','about:blank'],{stdio:'ignore'});
try{
let tg;for(let i=0;i<40;i++){try{tg=(await(await fetch('http://127.0.0.1:9379/json')).json()).find(t=>t.type==='page');if(tg)break}catch{}await sleep(250)}
const ws=new WebSocket(tg.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const p={},errs=[],outside=new Set();
ws.onmessage=m=>{const d=JSON.parse(m.data);if(d.id)p[d.id](d.result||d);else if(d.method==='Runtime.exceptionThrown')errs.push(d.params.exceptionDetails.exception?.description||d.params.exceptionDetails.text);else if(d.method==='Log.entryAdded'&&d.params.entry.level==='error')errs.push(d.params.entry.text+' '+(d.params.entry.url||''));else if(d.method==='Network.requestWillBeSent'){const u=d.params.request.url;if(!u.startsWith(B)&&!u.startsWith('data:')&&!u.startsWith('about:'))outside.add(u)}};
const c=(method,params={})=>new Promise(r=>{p[++id]=r;ws.send(JSON.stringify({id,method,params}))});
const ev=async e=>{const r=await c('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true,userGesture:true});return r.exceptionDetails?'ERR '+r.exceptionDetails.exception?.description:r.result.value};
const till=async(e,ms=15000)=>{const a=Date.now();while(Date.now()-a<ms){const v=await ev(e);if(v&&!String(v).startsWith('ERR'))return v;await sleep(150)}return false};
const shot=async n=>{await sleep(350);fs.writeFileSync(here+'../'+n+'.png',Buffer.from((await c('Page.captureScreenshot')).data,'base64'))};
for(const m of ['Runtime','Page','Network','Log'])await c(m+'.enable');
await c('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});await c('Emulation.setTouchEmulationEnabled',{enabled:true});
await c('Emulation.setUserAgentOverride',{userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'});
await c('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'}]});
await c('Page.navigate',{url:B+'/'});await till('!!document.querySelector("#p")');await shot('s1-login');errs.length=0;   // the login page itself answers 401
await ev(`document.querySelector("#p").value=${JSON.stringify(env.SITE_PASSWORD)};document.querySelector("form").submit()`);
const inn=await till('!!document.querySelector(".tile")');t('signs in and opens the course',inn);if(!inn){console.log(await ev('location.href+" "+document.body.innerText.slice(0,200)'),errs.slice(0,4));throw new Error('no sign-in')}
t('in Safari it says how to add the icon',await till('/Add to Home Screen/.test(document.querySelector("#offline").textContent)'));await shot('s2-safari');
t('in Safari it does not download by itself',await ev('caches.open("road-audio").then(c=>c.keys()).then(k=>k.length===0)'));
await c('Page.addScriptToEvaluateOnNewDocument',{source:'Object.defineProperty(navigator,"standalone",{get:()=>true})'});
await c('Page.reload');await sleep(300);t('shows progress while saving',await till('/Saving for offline/.test((document.querySelector("#offline")||{}).textContent)',8000));await shot('s3-saving');
t('saves all recordings',await till('caches.open("road-audio").then(c=>c.keys()).then(k=>k.length===75)',60000));await sleep(400);
t('the message goes away when done',await ev('document.querySelector("#offline").textContent===""'));await shot('s4-home');
errs.length=0;await stop();console.log('      server is off now');
await c('Page.navigate',{url:'about:blank'});await sleep(200);await c('Page.navigate',{url:B+'/'});
t('opens with no connection',await till('!!document.querySelector(".tile")'));
let play=0;for(const g of ['zh','mn','bo']){await ev(`document.querySelector('[data-lang="${g}"]').click()`);const slugs=await ev('TOPICS.map(t=>t.slug)');for(const s of slugs){await ev(`location.hash="u-${s}"`);await sleep(60);
 const r=await ev('new Promise(ok=>{const b=document.querySelector("#words .play");let done=0;const o=()=>{if(!done){done=1;spk.removeEventListener("playing",o);ok(true)}};spk.addEventListener("playing",o);b.click();setTimeout(()=>{if(!done){done=1;ok(false)}},4000)})');if(r===true)play++;else console.log('      no sound',g,s,r)}}
t('a recording plays in every topic, all three languages',play===72,play+' of 72');
t('every line with a play button has its recording',await ev('(async()=>{const miss=[];for(const g in DATA){const l=new Set(DATA[g].topics.flatMap(u=>[...u.items.map(i=>i.h),...u.dialogues.flatMap(d=>d.lines.map(x=>x[1])),...u.listen.map(x=>x[0]),...u.speak.map(x=>x[1])]));for(const h of l){const s=CLIP[g][h]||"sounds";await need(g,s);if(!AUD[g+s][h])miss.push(g+" "+h)}}setLang("zh");location.hash="sounds";route();await need("zh","sounds");for(const b of document.querySelectorAll("#app [data-say]")){const h=b.dataset.say;if(!AUD["zh"+(CLIP.zh[h]||"sounds")]?.[h])miss.push("zh sounds "+h)}return miss.join()})()')==='');
await ev('quiet();location.hash="u-"+TOPICS[0].slug');await sleep(300);await ev('S.rate=1.1;document.querySelector("#words [data-list]").click()');
t('"Play them all" moves on by itself',await till('document.querySelectorAll("#words .play")[3].classList.contains("on")',25000));await shot('s5-list');
await ev('document.querySelector("#words [data-list]").click()');t('and stops when tapped',await ev('!document.querySelector(".play.on")&&!document.querySelector(".going")&&spk.paused'));
await ev('S.rate=.9;scrollTo(0,0)');await sleep(300);await shot('s6-topic');
const rate=async sel=>ev(`new Promise(ok=>{const o=()=>{spk.removeEventListener("playing",o);ok([+spk.playbackRate.toFixed(2),document.querySelector("${sel}").classList.contains("on"),document.querySelectorAll(".play.on,.slow.on").length])};spk.addEventListener("playing",o);document.querySelector("${sel}").click();setTimeout(()=>ok("silent"),4000)})`);
const sp=[];for(const x of ['.play','.play','.slow','.slow','.play'])sp.push(JSON.stringify(await rate('#words '+x)));
t('a second tap plays at the same speed, only Slow is slower',sp.join()==='[1,true,1],[1,true,1],[0.65,true,1],[0.65,true,1],[1,true,1]',sp.join(' '));
// flashcards: the sound plays on a Chinese card, and "Know it" goes straight on without the answer
await ev('quiet();setLang("zh");begin("cards",TOPICS[1].items,"practice")');await till('!!document.querySelector(".card .play")');
const cs=JSON.stringify(await rate('.card .play'));t('a Chinese flashcard can be heard',cs==='[1,true,1]',cs);
const kn=JSON.stringify(await ev('(()=>{const a=run.q[0],n=run.q.length,w=document.querySelector("#back").classList.contains("hidden");document.querySelector("#know").click();return [w,run.q.length===n-1,run.q[0]!==a,known(a),run.right,spk.paused,document.querySelector("#back").classList.contains("hidden")]})()'));t('"Know it" skips to the next card, marks it known and stops the sound',kn==='[true,true,true,true,1,true,true]',kn);await shot('s6-card');
await ev('document.querySelector("#reveal").click()');t('and it goes away once the answer is shown',await ev('!document.querySelector("#know").offsetParent&&!!document.querySelector("[data-g=ok]").offsetParent'));
await ev('S.cards={};save();finish();setLang("bo");location.hash="u-"+TOPICS[0].slug');await sleep(300);
await ev('scrollTo(0,900)');await sleep(200);await shot('s7-scrolled');
const wide=[];for(const h of ['home',await ev('"u-"+TOPICS[0].slug'),'practice','sounds','options']){await ev(`location.hash="${h}"`);await sleep(150);if(await ev('document.documentElement.scrollWidth>innerWidth'))wide.push(h)}t('nothing sticks out sideways',!wide.length,wide.join());
t('Options says it is ready for offline',await till('/Ready for offline/.test(document.querySelector("#offline").textContent)'));await shot('s8-options');
t('tabs stay at the bottom and are easy to hit',await ev('(()=>{const r=[...document.querySelectorAll(".top nav a")].map(a=>a.getBoundingClientRect());return r.length===4&&r.every(x=>Math.abs(x.bottom-innerHeight)<2&&x.height>=48&&x.width>=80)})()'));
// tick something, leave mid-topic, come back
await ev('location.hash="u-"+TOPICS[0].slug');await sleep(200);await ev('document.querySelector("[data-know]").click();scrollTo(0,700)');await sleep(200);
await ev('Object.defineProperty(document,"visibilityState",{get:()=>"hidden",configurable:true});dispatchEvent(new Event("visibilitychange"))');
await c('Page.navigate',{url:'about:blank'});await sleep(200);await c('Page.navigate',{url:B+'/'});await till('typeof at==="string"&&at==="u-"+TOPICS[0].slug',5000);await sleep(300);
t('reopens where you were, tick kept',await ev('at==="u-"+TOPICS[0].slug&&Math.abs(scrollY-700)<60&&document.querySelector("[data-know]").getAttribute("aria-pressed")==="true"'),await ev('at+" "+scrollY'));
await c('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]});await ev('location.hash="home"');await shot('s9-dark');
t('no script errors offline',!errs.filter(e=>!/ERR_CONNECTION_REFUSED|sw\.js|Failed to fetch|update a ServiceWorker/.test(e)).length,errs.slice(0,3).join(' | '));
// a new version arrives while signed in
const f=here+'public/index.html',old=fs.readFileSync(f,'utf8'),sw=fs.readFileSync(here+'public/sw.js','utf8');
try{fs.writeFileSync(f,old.replace('<h2>Words','<h2>Words').replace('</body>','<i id="v2"></i></body>'));fs.writeFileSync(here+'public/sw.js',sw.replace(/road-shell-\w+/,'road-shell-testtwo'));await start();
 await c('Page.reload');await till('caches.keys().then(k=>k.includes("road-shell-testtwo")&&k.length===2)',20000);t('an update opens by itself, in one go, when nothing was touched',await till('!!document.querySelector("#v2")',8000));
 t('and recordings are not downloaded again',await ev('caches.open("road-audio").then(c=>c.keys()).then(k=>k.length===75)'));
 const next=async v=>{fs.writeFileSync(here+'public/sw.js',sw.replace(/road-shell-\w+/,'road-shell-'+v));await sleep(1500);},ask='navigator.serviceWorker.getRegistration().then(r=>r.update()).then(()=>1,()=>0)';
 await ev('location.hash="u-"+TOPICS[1].slug');await sleep(200);await ev('scrollTo(0,600);window.first=1');await next('testthree');await ev(ask);
 t('and it opens on the same page in the same place',await till('window.first!==1&&typeof at==="string"&&at==="u-"+TOPICS[1].slug&&Math.abs(scrollY-600)<60',9000),await ev('window.first+" "+at+" "+scrollY'));
 await ev('location.hash="home"');await sleep(200);await c('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:200,y:700}]});await c('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});await ev('window.first=1');await next('testfour');await ev(ask);
 t('while you are using it, a card offers the new version instead',await till('/A new version is ready/.test(document.querySelector("#offline").textContent)',9000)&&await ev('window.first===1'));await shot('s10-new');
 await ev('document.querySelector("#newnow").click()');t('and the card opens it',await till('window.first!==1&&!!document.querySelector(".tile")&&document.querySelector("#offline").textContent===""',8000));
 await c('Network.clearBrowserCookies');await next('testfive');await c('Page.reload');
 t('signed out: it asks to sign in for updates',await till('/Sign in again to get updates/.test((document.querySelector("#offline")||{}).textContent)',8000));await shot('s11-signin');
 t('signed out: the saved copy still opens, login page never replaces it',await ev('!!document.querySelector("#v2")&&caches.keys().then(k=>k.includes("road-shell-testfour"))'));
 await ev('document.querySelector("#offline a").click()');await till('!!document.querySelector("#p")',8000);await ev(`document.querySelector("#p").value=${JSON.stringify(env.SITE_PASSWORD)};document.querySelector("form").submit()`);
 t('after signing in the missed update arrives',await till('caches.keys().then(k=>k.includes("road-shell-testfive")&&k.length===2)',12000)&&await till('!!document.querySelector(".tile")&&document.querySelector("#offline").textContent===""',8000),await ev('caches.keys().then(k=>k.join())+" "+(document.querySelector("#offline")||{}).textContent'));
}finally{fs.writeFileSync(f,old);fs.writeFileSync(here+'public/sw.js',sw)}
const g=spawnSync('zsh',[here+'gate.sh',B],{env:{...process.env,SITE_PASSWORD:env.SITE_PASSWORD},encoding:'utf8'});t('nobody gets in without the password ('+(g.stdout.match(/^ok/gm)||[]).length+' attacks and checks)',g.status===0,(g.stdout.match(/^FAIL.*/gm)||[]).join(' | '));
t('nothing is fetched from anywhere else',!outside.size,[...outside].slice(0,3).join(' '));
}finally{ch.kill();try{process.kill(-srv.pid)}catch{}await sleep(700);fs.rmSync(prof,{recursive:true,force:true,maxRetries:5})}
console.log(bad?bad+' FAILED':'all good');process.exit(bad?1:0);
