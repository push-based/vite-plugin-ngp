import {createRequire} from 'node:module'; import * as fs from 'node:fs';
const T=process.env.T??'/Users/Christopher.Holder/Projects/vite-plugin-ngp-threads/toolchain/out/engines/native/ng_analyze.node';
const {ProgramFiles}=createRequire(import.meta.url)(T); const ts=process.argv[2]; const cpu=()=>{const {user,system}=process.cpuUsage();return [user/1000|0,system/1000|0]};
for(let i=0;i<+(process.argv[3]??5);i++){fs.rmSync('/tmp/read.record',{force:true}); const c=cpu(),t=performance.now(); const p=new ProgramFiles(ts,'/tmp/read.record'); await p.read(); const ms=performance.now()-t,d=cpu(); console.log(`cold read ${ms.toFixed(0)} ms, user ${d[0]-c[0]} sys ${d[1]-c[1]} ms, entry points ${p.entryPoints().length}`); await new Promise((r)=>setTimeout(r,400)); if(i===0&&process.env.WARM){const t=performance.now(); const q=new ProgramFiles(ts,'/tmp/read.record'); await q.read(); console.log('warm',(performance.now()-t).toFixed(0)); q.close();} p.close(); }
process.exit(0)
