import assert from 'node:assert/strict';
import vm from 'node:vm';
import worker from '../deployment/game-worker.mjs';
const get=(url,headers={})=>worker.fetch(new Request(url,{headers}),{},{});
for(const lang of ['en','zh','pl','hu','cs','bg','ru','de','ro','pt']){
 const response=await get('https://nfspu.online/?lang='+lang);
 assert.equal(response.status,200);assert.equal(response.headers.get('Content-Language'),lang);
 assert.match(response.headers.get('Set-Cookie'),new RegExp('nfspu_locale='+lang));
 const html=await response.text();assert.match(html,/view-controls/);assert.match(html,/view-logs/);assert.doesNotMatch(html,/\[object Response\]/);
 const scripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].filter(m=>!m[0].includes('ld+json'));
 for(const script of scripts)new vm.Script(script[1]);
 const sandbox={window:{}};vm.runInNewContext(scripts.find(m=>m[1].includes('window.nfspuTranslate='))[1],sandbox);
 assert.ok(sandbox.window.nfspuTranslate('Sound: on'));
 const js=await (await get('https://nfspu.online/nfs5-page.js?lang='+lang)).text();new vm.Script(js);
}
assert.equal((await get('https://nfspu.online/',{'Accept-Language':'zh-CN, en;q=0.8'})).headers.get('Content-Language'),'zh');
assert.equal((await get('https://nfspu.online/',{'Accept-Language':'de','Cookie':'nfspu_locale=pl'})).headers.get('Content-Language'),'pl');
assert.equal((await get('https://nfspu.xyz/?lang=hu',{'Accept-Language':'ru'})).status,200);
assert.equal((await get('https://nfspu.online/',{'Accept-Language':'ru'})).status,302);
assert.equal((await get('https://nfspu.online/',{'Accept-Language':'ru','Cookie':'nfspu_language_checked=1'})).status,200);
console.log('PASS: 10 locales, script syntax, detection, preference and redirect safeguards');
