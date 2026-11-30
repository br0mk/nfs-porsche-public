import json, urllib.request, urllib.error
from pathlib import Path
KEYS = {}
for line in (Path(__file__).resolve().parent.parent / '.env.prod').read_text().splitlines():
 s=line.strip().removeprefix('export ')
 k,sep,v=s.partition('=')
 if sep and k.strip() in ('PORKBUN_API_KEY','PORKBUN_SECRET_KEY','CLOUDFLARE_ACCOUNT_ID','CLOUDFLARE_API_TOKEN'):
  KEYS[k.strip()]=v.strip().strip('\"\'')
def cf(path,method='GET',data=None,raw=None,content_type=None):
 body=raw if raw is not None else json.dumps(data).encode() if data is not None else None
 headers={'Authorization':'Bearer '+KEYS['CLOUDFLARE_API_TOKEN'],'Content-Type':content_type or 'application/json'}
 return request('https://api.cloudflare.com/client/v4'+path,method,body,headers)
def pb(path,data=None):
 body={'apikey':KEYS['PORKBUN_API_KEY'],'secretapikey':KEYS['PORKBUN_SECRET_KEY'],**(data or {})}
 return request('https://api.porkbun.com/api/json/v3/'+path,'POST',json.dumps(body).encode(),{'Content-Type':'application/json'})
def request(url,method,body,headers):
 try:
  with urllib.request.urlopen(urllib.request.Request(url,data=body,headers=headers,method=method),timeout=40) as r:return json.load(r)
 except urllib.error.HTTPError as e:
  return {'http_status':e.code,'response':json.loads(e.read())}
if __name__=='__main__':
 print(json.dumps({'token':cf('/user/tokens/verify'),'zones':cf('/zones'),'workers':cf('/accounts/'+KEYS['CLOUDFLARE_ACCOUNT_ID']+'/workers/scripts'),'dns':{d:pb('dns/retrieve/'+d) for d in ('nfspu.xyz','nfspu.online')}},indent=2))
