// Counts anonymous browser installations per origin, not authenticated people.
const presenceCookieName='nfspu_visitor';
const countSQL=`SELECT COUNT(*) AS daily,
 COALESCE(SUM(last_seen >= ?),0) AS now,
 COALESCE(SUM(last_seen >= ?),0) AS min5,
 COALESCE(SUM(last_seen >= ?),0) AS min15,
 COALESCE(SUM(last_seen >= ?),0) AS min60
 FROM presence WHERE last_seen >= ?`;
// A single database snapshot is shared by both domains and every Cloudflare location.
// The conditional UPDATE serializes competing refreshes; a fresh snapshot scans no visitors.
const refreshSQL=`UPDATE presence_counts SET counts=(
 SELECT json_object('daily',daily,'now',now,'min5',min5,'min15',min15,'min60',min60)
 FROM (${countSQL})
), updated_at=? WHERE singleton=1 AND updated_at<=?`;
async function presenceCounts(db,now){
 let row=await db.prepare('SELECT counts,updated_at FROM presence_counts WHERE singleton=1').first();
 if(!row||row.updated_at<=now-60){
  await db.prepare(refreshSQL).bind(now-90,now-300,now-900,now-3600,now-86400,now,now-60).run();
  row=await db.prepare('SELECT counts,updated_at FROM presence_counts WHERE singleton=1').first();
 }
 return row;
}
async function presenceResponse(request,env){
 const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...shared};
 if(!env.PRESENCE)return Response.json({error:'unavailable'},{status:503,headers});
 if(!['GET','POST'].includes(request.method))return new Response(null,{status:405,headers:{...headers,Allow:'GET, POST'}});
 const now=Math.floor(Date.now()/1000);
 if(request.method==='POST'){
  const origin=request.headers.get('Origin');
  if(origin!==new URL(request.url).origin)return Response.json({error:'origin'},{status:403,headers});
  if(Number(request.headers.get('Content-Length')||0)>256)return new Response(null,{status:413,headers});
  let id=(request.headers.get('Cookie')||'').match(/(?:^|;\s*)nfspu_visitor=([a-f0-9-]{36})(?:;|$)/)?.[1];
  if(!id){id=crypto.randomUUID();headers['Set-Cookie']=`${presenceCookieName}=${id}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`;}
  // Throttle writes across tabs to one heartbeat per minute for this cookie.
  await env.PRESENCE.batch([
   env.PRESENCE.prepare('INSERT INTO presence (id,last_seen) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen WHERE presence.last_seen <= ?').bind(id,now,now-45),
   env.PRESENCE.prepare('DELETE FROM presence WHERE id IN (SELECT id FROM presence WHERE last_seen < ? LIMIT 100)').bind(now-86400)
  ]);
 }
 const snapshot=await presenceCounts(env.PRESENCE,now);
 return Response.json({counts:JSON.parse(snapshot.counts),updatedAt:snapshot.updated_at,currentWindowSeconds:90,dailyWindowHours:24,refreshSeconds:60},{headers});
}
