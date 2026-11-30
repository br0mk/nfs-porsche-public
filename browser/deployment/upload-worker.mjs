export default {
 async fetch(request,env) {
  if(request.method!=='PUT'||request.headers.get('Authorization')!=='Bearer '+env.UPLOAD_TOKEN) return new Response('Not found',{status:404});
  let key;try{key=decodeURIComponent(new URL(request.url).pathname.slice(1))}catch{return new Response('Bad path',{status:400})}
  if(!key.startsWith(env.RELEASE+'/')||key.split('/').includes('..'))return new Response('Bad path',{status:400});
  const url=new URL(request.url), action=url.searchParams.get('action');
  if(action==='create'){const m=await env.GAME.createMultipartUpload(key,{httpMetadata:{contentType:request.headers.get('Content-Type')||'application/octet-stream'}});return Response.json({uploadId:m.uploadId})}
  if(action==='part'){const m=env.GAME.resumeMultipartUpload(key,url.searchParams.get('id'));return Response.json(await m.uploadPart(Number(url.searchParams.get('part')),request.body))}
  if(action==='complete'){const m=env.GAME.resumeMultipartUpload(key,url.searchParams.get('id'));await m.complete(await request.json());return new Response(null,{status:204})}
  await env.GAME.put(key,request.body,{httpMetadata:{contentType:request.headers.get('Content-Type')||'application/octet-stream'}});
  return new Response(null,{status:204});
 }
};
