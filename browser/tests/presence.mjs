import assert from 'node:assert/strict';
import worker from '../deployment/game-worker.mjs';
let writes=0,params;
const db={prepare(sql){return {bind(...args){params=args;return this;},async first(){return {counts:JSON.stringify({now:1,min5:2,min15:3,min60:4,daily:5}),updated_at:Math.floor(Date.now()/1000)};}};},async batch(){writes++;}};
const call=(method,headers={})=>worker.fetch(new Request('https://nfspu.online/api/presence',{method,headers}),{PRESENCE:db},{});
let r=await call('POST');assert.equal(r.status,403);assert.equal(writes,0);
r=await call('POST',{Origin:'https://evil.example'});assert.equal(r.status,403);
r=await call('POST',{Origin:'https://nfspu.online'});assert.equal(r.status,200);assert.match(r.headers.get('Set-Cookie'),/HttpOnly; Secure; SameSite=Lax/);assert.equal(writes,1);
assert.deepEqual((await r.json()).counts,{now:1,min5:2,min15:3,min60:4,daily:5});
r=await call('GET');assert.equal(r.status,200);assert.equal(writes,1);assert.equal(r.headers.get('Set-Cookie'),null);

assert.equal((await call('DELETE')).status,405);
assert.equal((await worker.fetch(new Request('https://nfspu.online/api/presence'),{},{})).status,503);
console.log('PASS: presence origin, cookies, windows, methods and missing DB');
