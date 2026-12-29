const fs=require('fs'),vm=require('vm');
const src=fs.readFileSync(__dirname+'/orig.html','utf8');
const a=src.indexOf('const UNITS = [];'), b=src.indexOf('// ---------- Primer data'), c=src.indexOf('const SHEETS =');
const units=vm.runInNewContext(src.slice(a,b).replace('const UNITS','var UNITS')+';UNITS');
const EX=require('./extra.js'); let nv=0,np=0;
const key=h=>h.replace(/[，。？！、…\s\/]/g,'');
for(const [slug,x] of Object.entries(EX)){
  const u=units.find(u=>u.slug===slug); if(!u) throw slug; Object.assign(u,x.set||{});
  for(const [k,f] of [['v','vocab'],['p','phrases']]) if(x[k]) for(const pos of ['f','e']) {
    const add=(x[k][pos]||[]).filter(r=>{const dup=u[f].some(o=>key(o[0])===key(r[0])); if(dup)console.log('already in',slug,r[0]); return !dup;});
    if(k==='v')nv+=add.length; else np+=add.length;
    u[f]= pos==='f'?[...add,...u[f]]:[...u[f],...add];
  }
  if(x.n)u.notes.push(...x.n); if(x.d)u.dialogues.push(...x.d); if(x.l)u.listen.push(...x.l); if(x.s)u.speak.push(...x.s);
}
const fix=s=>typeof s!=='string'?s:s.replace(/ \(unit 4\)/,'').replace(/\bThis unit\b/g,'This topic').replace(/\bthis unit\b/g,'this topic').replace(/the unit you hope/,"the topic you hope").replace(/\bstory unit\b/g,'story topic').replace(/^By the end you can /,'').replace(/^./,m=>m);
for(const u of units){ delete u.week; u.goal=fix(u.goal); u.goal=u.goal[0].toUpperCase()+u.goal.slice(1); u.intro=fix(u.intro); u.trip=fix(u.trip); u.tone=fix(u.tone); u.notes=u.notes.map(fix); u.dialogues.forEach(d=>d.note=fix(d.note)); }
const J=JSON.stringify;
const out='const UNITS = [\n'+units.map(u=>'{'+Object.entries(u).map(([k,v])=>J(k)+': '+(Array.isArray(v)?'[\n'+v.map(r=>'  '+J(r)).join(',\n')+'\n]':J(v))).join(',\n')+'}').join(',\n')+'\n];\n';
const primer=src.slice(b,c);
for(const u of units) for(const [f,v] of Object.entries(u)) if(/\b(units?|weeks?)\b/i.test(J(v))) console.log('mentions unit/week:',u.slug,f,(J(v).match(/.{30}\b(units?|weeks?)\b.{20}/ig)||[]).join(' | '));
console.log('added words',nv,'phrases',np,'total',units.reduce((n,u)=>n+u.vocab.length+u.phrases.length,0));
if(fs.existsSync('template.html')){ const t=fs.readFileSync('template.html','utf8'); fs.writeFileSync('index.html',t.replace('/*DATA*/',()=>out+primer+Object.entries(require('./course.js')).map(([k,v])=>'const '+k+' = '+J(v)+';\n').join(''))); console.log('wrote',fs.statSync('index.html').size); }
fs.writeFileSync('units.json',J(units));
