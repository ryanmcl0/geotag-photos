// template + Chinese data + translations -> index.html ; mp3s -> audio/<lang>-<topic>.js
const fs=require('fs'),cr=require('crypto');require('./build.js');
const T=JSON.parse(fs.readFileSync('trans.json')),C=JSON.parse(fs.readFileSync('clips.json')),S=JSON.parse(fs.readFileSync('sounds.json'));
let h=fs.readFileSync('index.html','utf8');if(h.split('/*TRANS*/').length!==2)throw 'marker';
const J=o=>JSON.stringify(o).replace(/<\/(?=script)/gi,'<\\/');
h=h.replace('/*TRANS*/',()=>'const TRANS = '+J(T)+';\nconst SOUNDS = '+J(S)+';');fs.writeFileSync('index.html',h);
const P=require('./general.js').never,at=h.search(P);if(at>=0)throw 'personal text in the page: '+h.slice(Math.max(0,at-80),at+80);
fs.rmSync('audio',{recursive:true,force:true});fs.mkdirSync('audio');let n=0,miss=[],size=0;
for(const g in C)for(const s in C[g]){const o={};for(const x of new Set(C[g][s])){const f=`../voice/mp3/${g}/${cr.createHash('md5').update(x).digest('hex')}.mp3`;if(fs.existsSync(f)){o[x]=fs.readFileSync(f).toString('base64');n++}else miss.push(g+' '+x)}
 const t=`roadAudio(${JSON.stringify(g)},${JSON.stringify(s)},${JSON.stringify(o)});\n`;fs.writeFileSync(`audio/${g}-${s}.js`,t);size+=t.length}
console.log('page',h.length,'clips',n,'audio MB',(size/1e6).toFixed(1),'without recording',miss.length,miss.slice(0,5).join(' | '));
