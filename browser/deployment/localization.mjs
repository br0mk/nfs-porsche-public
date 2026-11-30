function localeFor(request) {
 const url=new URL(request.url), cookie=request.headers.get('Cookie')||'';
 const explicit=url.searchParams.get('lang')||cookie.match(/(?:^|;\s*)nfspu_locale=([a-z]+)/)?.[1];
 if(Object.hasOwn(locales,explicit))return explicit;
 const candidates=(request.headers.get('Accept-Language')||'').split(',').map((v,index)=>{const [tag,q]=v.trim().split(';q=');return {tag:tag.toLowerCase().split('-')[0],q:q===undefined?1:Number(q),index};}).filter(v=>v.q>0&&v.q<=1).sort((a,b)=>b.q-a.q||a.index-b.index);
 for(const item of candidates)if(Object.hasOwn(locales,item.tag))return item.tag;
 return 'en';
}
function translateText(text,locale){
 const dictionary=locales[locale]||locales.en;
 const escaped=Object.keys(dictionary).sort((a,b)=>b.length-a.length).map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
 return text.replace(new RegExp('(?<![A-Za-z])(?:'+escaped.join('|')+')(?![A-Za-z])','g'),s=>dictionary[s]);
}
function localizedPage(source,locale){
 // Translate text nodes and accessible labels, never scripts, CSS, URLs or IDs.
 source=source.replace(/(<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>|<[^>]+>)|([^<]+)/gi,(all,tag,text)=>tag?tag.replace(/\b(title|aria-label)="([^"]*)"/g,(_,attr,value)=>`${attr}="${translateText(value,locale)}"`):translateText(text,locale));
 const bootstrap=`<script>window.nfspuTranslate=(text)=>{const locales=${JSON.stringify({[locale]:locales[locale]})};return (${translateText.toString()})(String(text),${JSON.stringify(locale)});};</script>`;
 return source.replace(/<html lang="[^"]*"/,`<html lang="${locale==='zh'?'zh-CN':locale==='pt'?'pt-BR':locale}"`).replace('<script src="nfs5-page.js"></script>',()=>bootstrap+windowControls+presenceUI+mobileControls+`<script src="nfs5-page.js?lang=${locale}"></script>`);
}
function localizedScript(source){
 source=source.replace("opt = {};", "opt = {msaa:1,filter:'glide'};").replace("if (q.get('texpack') !== '0')", "if (q.get('texpack') === '1')");
 if (!source.includes("const SAVE =")) return source;

 // Enhanced graphics are preview-only until rendering validation is complete.
 source=source.replace("if (gpuParam !== null) graphicsV2 = gpuParam !== '0';", "if (gpuParam !== null) graphicsV2 = gpuParam !== '0';\nif (!location.hostname.includes('preview') && !['127.0.0.1','localhost'].includes(location.hostname)) { graphicsV2=false; try { localStorage.setItem(GPU_KEY,'original'); } catch {} }");
 source=source.replace("function showGraphics() {", "function showGraphics() {\nif (!location.hostname.includes('preview') && !['127.0.0.1','localhost'].includes(location.hostname)) { $('graphics').hidden=true; $('graphics').style.display='none'; }");

 source=source.replace("    mod.callMain(['/game', 'NFS5_SAVE=' + SAVE, 'NFS5_LAZY=1', ...env]);","    env.push('NFS5_POKE=657d78=0'); // Browser compatibility: keep headlights on Vertex (issue #2).\n    mod.callMain(['/game', 'NFS5_SAVE=' + SAVE, 'NFS5_LAZY=1', ...env]);");
 // Keep executable scripts/workers same-origin; only bulk data uses the CDN.
 source=source.replaceAll("fetch('disc/manifest.json'", "fetch(new URL('disc/manifest.json',window.nfspuDiscBase||window.nfspuAssetBase||location.href).href")
  .replace("const url = 'disc/' + e.path.split('/').map(encodeURIComponent).join('/');", "const url = new URL('disc/' + e.path.split('/').map(encodeURIComponent).join('/'),window.nfspuDiscBase||window.nfspuAssetBase||location.href).href;")
  .replace("fetch('build/default-saves.zip')", "fetch(new URL('build/default-saves.zip',window.nfspuAssetBase||location.href).href)")
  .replace("locateFile: (p) => 'build/' + p,", "locateFile: (p) => new URL('build/' + p,p.endsWith('.wasm')?(window.nfspuAssetBase||location.href):location.href).href,")
  .replace("await loadScript('build/nfs5.js');", "await loadScript('build/nfs5.js'+(window.nfspuRelease?'?r='+window.nfspuRelease:''));");
 source += "\nwindow.nfspuInput=(code,down)=>{if(mod && running && DIK[code])mod._web_push_event(EV_KEY,DIK[code],down?1:0,0,0,0);};window.nfspuAnalog=(value,active)=>{if(!mod?._web_set_steering)return false;mod._web_set_steering(Math.round(Math.max(-1,Math.min(1,Number.isFinite(value)?value:0))*32767),active?1:0);return true;};\n";
 source=source.replaceAll(".replace('Fast mode: ', '')",".replace(window.nfspuTranslate('Fast mode: '), '')").replaceAll(".replace('All tracks: ', '')",".replace(window.nfspuTranslate('All tracks: '), '')");
 return source.replace(/(\$\('[^']+'\)\.textContent\s*=\s*)([^;\n]+);/g,'$1window.nfspuTranslate($2);').replace('statusEl.textContent = text','statusEl.textContent = window.nfspuTranslate(text)').replace('$(\'over-text\').textContent = text','$(\'over-text\').textContent = window.nfspuTranslate(text)');
}
