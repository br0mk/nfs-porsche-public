import assert from 'node:assert/strict';
import worker from '../deployment/game-worker.mjs';
const env={RELEASE:'web-20261102-140719',GAME:{get:async()=>{throw Error('R2 unavailable (10042)')},head:async()=>{throw Error('R2 unavailable (10042)')}}};
for(const host of ['nfspu.xyz','nfspu.online'])for(const method of ['GET','HEAD']){
 const r=await worker.fetch(new Request(`https://${host}/build/nfs5.js?r=${env.RELEASE}`,{method}),env,{});
 assert.equal(r.status,503);assert.equal(r.headers.get('Cache-Control'),'no-store');assert.equal(r.headers.get('Retry-After'),'60');assert.equal(r.headers.get('Cross-Origin-Embedder-Policy'),'require-corp');
 const text=await r.text();assert.equal(method==='HEAD'?text==='':text.includes('temporarily unavailable'),true);assert.ok(!text.includes('10042'));
}
console.log('PASS: storage outages return retryable 503 on both domains, including HEAD');
