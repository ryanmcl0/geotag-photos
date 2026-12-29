// out/index.html + out/audio -> site/public (the home-screen app)
import fs from 'fs';import path from 'path';import {createHash} from 'crypto';import {spawnSync} from 'child_process';
const here=path.dirname(new URL(import.meta.url).pathname).replace(/%20/g,' '),src=process.argv[2]||here+'/../out',pub=here+'/public',sha=b=>createHash('sha256').update(b).digest('hex').slice(0,12);
fs.rmSync(pub,{recursive:true,force:true});fs.mkdirSync(pub+'/audio',{recursive:true});
const audio={};for(const f of fs.readdirSync(src+'/audio').filter(f=>/^[a-z][a-z-]*\.js$/.test(f)).sort()){const b=fs.readFileSync(src+'/audio/'+f);audio[f.slice(0,-3)]=sha(b);fs.writeFileSync(pub+'/audio/'+f,b)}
let h=fs.readFileSync(src+'/index.html','utf8');const once=(a,b)=>{if(h.split(a).length!==2)throw new Error('expected once: '+a.slice(0,60));h=h.replace(a,()=>b)};
h=h.replace(/<meta name="claude:search"[^>]*>\n?/,'').replace(/<link rel="stylesheet" href="https:\/\/fonts[^>]*>\n?/,'');
once('<title>Road Mandarin</title>','<title>Road languages</title>\n<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Languages"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="theme-color" content="#0a4f9e"><meta name="robots" content="noindex">');
once('</style></head><body>',fs.readFileSync(here+'/app.css','utf8')+'</style></head><body>\n<script>window.ROAD_APP='+JSON.stringify({audio})+'</script>');
once('</script></body></html>',fs.readFileSync(here+'/app.js','utf8')+'</script></body></html>');
if(/https?:\/\/(?!www\.w3\.org)/.test(h.replace(/<script>[\s\S]*?const GROUPS/,'')))console.log('note: outside addresses in the page',h.match(/https?:\/\/[^"' )]+/g).slice(0,5));
fs.writeFileSync(pub+'/index.html',h);
fs.writeFileSync(pub+'/manifest.webmanifest',JSON.stringify({name:'Road languages',short_name:'Languages',id:'/',start_url:'/',scope:'/',display:'standalone',background_color:'#0a4f9e',theme_color:'#0a4f9e',icons:[{src:'/icon-192.png',sizes:'192x192',type:'image/png'},{src:'/icon-512.png',sizes:'512x512',type:'image/png'}]}));
fs.writeFileSync(pub+'/robots.txt','User-agent: *\nDisallow: /\n');
for(const[n,s]of[['icon-512',512],['icon-192',192],['apple-touch-icon',180]]){const r=spawnSync('sips',['-s','format','png','-z',s,s,here+'/icon.png','--out',pub+'/'+n+'.png']);if(r.status)throw new Error('icon')}
const v=sha(h+JSON.stringify(audio)+fs.readFileSync(here+'/sw.js'));fs.writeFileSync(pub+'/sw.js',fs.readFileSync(here+'/sw.js','utf8').replace('__VERSION__',v));
console.log('app',v,'files',Object.keys(audio).length,'page KB',Math.round(h.length/1024));
