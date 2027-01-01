// checks the translations and writes trans.json (page data) and clips.json (lines to record)
const fs=require('fs'),tl=require('./translit.js'),S=require('./sounds.js'),N=require('./norm.js'),U=JSON.parse(fs.readFileSync('units.json'));
const rd=f=>fs.existsSync(f)?fs.readFileSync(f,'utf8').split('\n').filter(l=>l.trim()&&!l.startsWith('#')).map(l=>l.replace(/\r/g,'').split('\t')):[];
const T={},C={},bad=[];
for(const g of ['mn','bo']){T[g]={};C[g]={};const R={};
 for(const n of [1,2,3,'new'])for(const r of rd(`tr/${g}${n}.tsv`)){while(r.length<4)r.push('');if(r.length>4)bad.push(g+' cols '+r[0]);if(R[r[0]])bad.push(g+' twice '+r[0]);R[r[0]]=r.map(x=>x.trim())}
 let fx=0;for(const r of [...rd(`tr/${g}fix.tsv`),...rd(`tr/${g}fix3.tsv`)]){while(r.length<4)r.push('');if(!R[r[0]]||r.length>4){bad.push(g+' fix '+r[0]);continue}R[r[0]]=r.map(x=>x.trim());fx++}console.log(g,'corrections applied',fx);
 let n=0,dash=[];
 for(const u of U){const t=T[g][u.slug]={r:{},d:[],n:[]},c=C[g][u.slug]=[];
  const get=id=>{const r=R[u.slug+'.'+id];if(!r){bad.push(g+' missing '+u.slug+'.'+id);return null}return r};
  const add=(id,to=id)=>{const r=get(id);if(!r)return;if(r[1]==='-'||!r[1]){dash.push(u.slug+'.'+id);return}
   const ok=g==='mn'?/^[А-Яа-яЁёӨөҮү\s.,!?:;…\/()«»"“”’'–—-]+$/:/^[\u0F00-\u0FFF\s.,!?…\/()-]+$/;if(!ok.test(r[1]))bad.push(g+' script '+r[0]+' '+r[1]);
   const p=g==='mn'?tl(r[1]):N.line(id,r[1],r[2]);if(!p||p==='-')bad.push(g+' roman '+r[0]);if(g==='bo'&&/[\u0F00-\u0FFF]/.test(p))bad.push(g+' tib in roman '+r[0]);
   t.r[to]=[r[1],p,...(r[3]?[(g==='bo'?N.note(r[3]):r[3]).replace(/^PROMPT:\s*/,'')]:[])];c.push(r[1]);n++};
  u.vocab.forEach((_,i)=>add('v'+u.at.v[i],'v'+i));u.phrases.forEach((_,i)=>add('p'+u.at.p[i],'p'+i));u.dialogues.forEach((d,j)=>d.lines.forEach((_,i)=>add('d'+j+'.'+i)));u.listen.forEach((_,i)=>add('l'+i));u.speak.forEach((_,i)=>add('s'+i));
  const nt=x=>x&&g==='bo'?N.note(x):x,e=id=>{const r=get(id);return r?nt(r[3]):''};const f=get('face');if(f)t.face=[f[1],g==='mn'?tl(f[1]):N.roman(f[2])];
  t.goal=e('goal').replace(/^You(?:'ll be able to| can) (.)/,(_,c)=>c.toUpperCase());t.tip=e('tip');t.d=u.dialogues.map((_,j)=>e('d'+j+'t'));t.n=[e('n0'),e('n1'),nt((R[u.slug+'.n2']||[])[3])].filter(Boolean);
  for(const h of [t.goal,t.tip,...t.n,...t.d])if(/<(?!\/?b>)/.test(h||''))bad.push(g+' html '+u.slug)}
 const s=S[g];if(g==='mn'){s.pairs=s.pairs.map(p=>p.map(x=>[x[0],tl(x[0]),x[1]]));s.sets.forEach(q=>q[2].forEach(x=>x.push(tl(x[2]))))}
 C[g].sounds=[...s.pairs.flat().map(x=>x[0]),...s.sets.flatMap(q=>q[2].map(x=>x.length>3?x[2]:x[0]))];
 console.log(g,'rows in',Object.keys(R).length,'lines',n,'left out',dash.length,dash.join(' '))}
// Chinese: every line that has a play button, per topic, and those of the Sounds page
{const o=fs.readFileSync('orig.html','utf8'),P=require('vm').runInNewContext(o.slice(o.indexOf('// ---------- Primer data'),o.indexOf('const SHEETS =')).replace(/^const /gm,'var ')+';({TONES,PAIRS,TRAPS})');C.zh={};
 for(const u of U)C.zh[u.slug]=[...u.vocab.map(r=>r[0]),...u.phrases.map(r=>r[0]),...u.dialogues.flatMap(d=>d.lines.map(l=>l[1])),...u.listen.map(l=>l[0]),...u.speak.map(l=>l[1])];
 C.zh.sounds=[...P.TONES.map(t=>t[0]),...P.PAIRS.flat().map(c=>c[0]),...P.TRAPS.map(t=>t[0])];console.log('zh lines',new Set(Object.values(C.zh).flat()).size)}
const G=require('./general.js');fs.writeFileSync('trans.json',JSON.stringify(T,(k,v)=>typeof v==='string'?G.clean(v):v));fs.writeFileSync('sounds.json',JSON.stringify(S));fs.writeFileSync('clips.json',JSON.stringify(C));
console.log('problems',bad.length,bad.slice(0,25).join(' | '));
