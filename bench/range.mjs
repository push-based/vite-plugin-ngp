import fs from 'node:fs'; import path from 'node:path';
const [f,a,b,n='45']=process.argv.slice(2); const p=JSON.parse(fs.readFileSync(f)); const by=new Map(p.nodes.map((x)=>[x.id,x])),par=new Map(); for(const x of p.nodes)for(const c of x.children??[])par.set(c,x.id);
let at=0; const self=new Map(),incl=new Map(); let tot=0;
const nm=(c)=>`${c.functionName||'anon'} ${c.url.split('/').slice(-2).join('/')}:${c.lineNumber+1}`;
p.samples.forEach((s,i)=>{const d=(p.timeDeltas[i]??0)/1000; at+=d; if(at<+a||at>+b)return; tot+=d; const c=by.get(s).callFrame; const k=nm(c); self.set(k,(self.get(k)??0)+d); const seen=new Set(); for(let x=s;x;x=par.get(x)){const k=nm(by.get(x).callFrame); if(!seen.has(k)){seen.add(k);incl.set(k,(incl.get(k)??0)+d);}}});
const show=(m)=>[...m].sort((x,y)=>y[1]-x[1]).slice(0,+n).map(([k,v])=>`${v.toFixed(1).padStart(7)} ${k}`);
const s=show(self),t=show(incl); console.log('total',tot.toFixed(0)); s.forEach((x,i)=>console.log(x.slice(0,70).padEnd(72),t[i]?.slice(0,80)));
