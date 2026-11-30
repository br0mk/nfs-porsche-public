"""Stage game in R2, verify it, then switch both domains. Never uploads source/env files.
  deploy_game.py            the page, the build and the game folder as a new release, live on both domains
  deploy_game.py --preview  the page and the build as a new release on the Worker nfspu-game-preview
                            (workers.dev only), the game folder taken from the live release (DISC_RELEASE):
                            nothing big is uploaded again and the domains are not touched
  deploy_game.py --promote  the last preview's release on the live Worker (both domains)
  deploy_game.py --rollback the release that was live before the last promote or deploy
  deploy_game.py --texpack DIR  the AI texture pack (<hash>.nfp, recon/tools/texpack.py) under its own R2 prefix
                            (deployment/texpack.json); later deploys give the Worker TEXPACK, graphics v2 uses it
The pages are inside the Worker's code, so every release keeps its Worker as deployment/releases/<release>.mjs
and goes live (or back) together with it. The live Worker keeps its other bindings (PRESENCE).
deployment/game-release.json: what is live and what was before it; deployment/game-preview.json: the last preview."""
from api import cf, KEYS
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor, as_completed
import json, uuid, secrets, mimetypes, urllib.request, time, hashlib, sys, os
urllib.request.install_opener(urllib.request.build_opener())
urllib.request._opener.addheaders=[('User-Agent','Mozilla/5.0')]
ROOT=Path(__file__).resolve().parent.parent
# the game checkout whose recon/host/web pages and recon/host/obj-web build go up (a clean build of a commit)
SOURCE=Path(os.environ.get('NFSPU_GAME_SOURCE',str(Path.home()/'Projects/nfs-porsche-web')))
DISC=Path(os.environ.get('NFSPU_DISC_SOURCE','/tmp/nfspu-release-merged'))
ACCOUNT='/accounts/'+KEYS['CLOUDFLARE_ACCOUNT_ID']
BUCKET='nfspu-game'
RELEASE='web-'+time.strftime('%Y%m%d-%H%M%S')
def checked(r):
 if not r.get('success'):raise RuntimeError(json.dumps(r))
 return r.get('result')
def deploy(name,source,bindings):
 boundary=uuid.uuid4().hex
 metadata={'main_module':'worker.mjs','compatibility_date':'2026-10-01','bindings':bindings}
 parts=[]
 for part,kind,content in [('metadata','application/json',json.dumps(metadata)),('worker.mjs','application/javascript+module',source)]:
  parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{part}"; filename="{part}"\r\nContent-Type: {kind}\r\n\r\n{content}\r\n')
 checked(cf(ACCOUNT+'/workers/scripts/'+name,'PUT',raw=(''.join(parts)+'--'+boundary+'--\r\n').encode(),content_type='multipart/form-data; boundary='+boundary))
 checked(cf(ACCOUNT+'/workers/scripts/'+name+'/subdomain','POST',{'enabled':True}))
MANAGED={'GAME','RELEASE','DISC_RELEASE','TEXPACK'}
def release_bindings(release,disc=None):
 b=[{'type':'r2_bucket','name':'GAME','bucket_name':BUCKET},{'type':'plain_text','name':'RELEASE','text':release}]
 pack=ROOT/'deployment/texpack.json'
 if pack.exists():b.append({'type':'plain_text','name':'TEXPACK','text':json.loads(pack.read_text())['prefix']})
 return b+([{'type':'plain_text','name':'DISC_RELEASE','text':disc}] if disc and disc!=release else [])
def kept(name):
 # the Worker's bindings this script does not manage (the live Worker's D1 PRESENCE)
 r=cf(ACCOUNT+'/workers/scripts/'+name+'/settings')
 return [b for b in r['result']['bindings'] if b['name'] not in MANAGED] if r.get('success') else []
def verify(worker):
 # the page, the scripts, the build (a range) and the game folder (its list and a range of its first file)
 base='https://'+worker+'.'+checked(cf(ACCOUNT+'/workers/subdomain'))['subdomain']+'.workers.dev/'
 for attempt in range(6):
  try:
   for path in ['','nfs5-page.js','build/nfs5.js','disc/manifest.json']:
    with urllib.request.urlopen(base+path,timeout=30) as r:
     assert r.status==200 and r.headers['Cross-Origin-Embedder-Policy']=='require-corp',(path,r.status)
     if path=='disc/manifest.json':first=json.loads(r.read())[0]['path']
   for path,magic in [('build/nfs5.wasm',b'\x00asm\x01\x00\x00\x00'),('disc/'+urllib.parse.quote(first),None)]:
    with urllib.request.urlopen(urllib.request.Request(base+path,headers={'Range':'bytes=0-7'}),timeout=30) as r:
     data=r.read();assert r.status==206 and len(data)==8 and (magic is None or data==magic),(path,r.status)
   return base
  except Exception:
   if attempt==5:raise
   time.sleep(5)
def files_of(with_disc):
 files={}
 for name in ['index.html','nfs5-page.js','audio-worklet.js','gpu.js']:
  files[name]=SOURCE/'recon/host/web'/name
 for name in ['nfs5.js','nfs5.wasm','default-saves.zip']:
  path=SOURCE/'recon/host/obj-web'/name
  if path.exists():files['build/'+name]=path
 if with_disc:
  manifest=[]
  for path in sorted(DISC.rglob('*')):
   if path.is_file() and not path.name.startswith('.'):
    rel=path.relative_to(DISC).as_posix();files['disc/'+rel]=path;manifest.append({'path':rel,'size':path.stat().st_size})
  files['disc/manifest.json']=json.dumps(manifest).encode()
 return files
def upload_all(files,prefix=None):
 buckets=checked(cf(ACCOUNT+'/r2/buckets'))
 if not any(b['name']==BUCKET for b in buckets.get('buckets',[])):checked(cf(ACCOUNT+'/r2/buckets','POST',{'name':BUCKET}))
 bindings=[{'type':'r2_bucket','name':'GAME','bucket_name':BUCKET},{'type':'plain_text','name':'RELEASE','text':prefix or RELEASE}]   # the uploader takes keys under this prefix only
 token=secrets.token_urlsafe(40)
 uploader='nfspu-game-upload'
 deploy(uploader,(ROOT/'deployment/upload-worker.mjs').read_text(),bindings+[{'type':'secret_text','name':'UPLOAD_TOKEN','text':token}])
 sub=checked(cf(ACCOUNT+'/workers/subdomain'))['subdomain']
 def upload(item):
  key,path=item;body=path if isinstance(path,bytes) else path.read_bytes()
  mime='application/wasm' if key.endswith('.wasm') else mimetypes.guess_type(key)[0] or 'application/octet-stream'
  url='https://'+uploader+'.'+sub+'.workers.dev/'+urllib.parse.quote((prefix or RELEASE)+'/'+key,safe='/')
  if len(body)>90*1024*1024:
   def send(query,data):
    req=urllib.request.Request(url+query,data=data,method='PUT',headers={'Authorization':'Bearer '+token,'Content-Type':mime})
    with urllib.request.urlopen(req,timeout=180) as r:return json.loads(r.read() or b'{}')
   mid=send('?action=create',b'')['uploadId'];parts=[]
   for n,start in enumerate(range(0,len(body),32*1024*1024),1):
    parts.append(send('?action=part&id='+urllib.parse.quote(mid,safe='')+'&part='+str(n),body[start:start+32*1024*1024]))
   send('?action=complete&id='+urllib.parse.quote(mid,safe=''),json.dumps(parts).encode());return
  for attempt in range(4):
   try:
    req=urllib.request.Request(url,data=body,method='PUT',headers={'Authorization':'Bearer '+token,'Content-Type':mime})
    with urllib.request.urlopen(req,timeout=180) as r:
     if r.status!=204:raise RuntimeError('Upload status '+str(r.status))
    return
   except Exception:
    if attempt==3:raise
    time.sleep(2*(attempt+1))
 try:
  with ThreadPoolExecutor(max_workers=8) as pool:
   for i,future in enumerate(as_completed([pool.submit(upload,item) for item in files.items()]),1):
    future.result()
    if i%100==0:print('Uploaded',i,'/',len(files),flush=True)
 finally:
  checked(cf(ACCOUNT+'/workers/scripts/'+uploader,'DELETE'))
def go_live(release,disc,files=None):
 # the live Worker on a release; both domains already point at it (connected on the first deploy)
 live_file=ROOT/'deployment/game-release.json'
 before=json.loads(live_file.read_text()) if live_file.exists() else {}
 source=ROOT/'deployment/releases'/(release+'.mjs')
 if not source.exists():raise SystemExit(f'no Worker kept for {release}: {source}')
 deploy('nfspu-game',source.read_text(),release_bindings(release,disc)+kept('nfspu-game'))
 base=verify('nfspu-game')
 for domain in ['nfspu.xyz','nfspu.online']:
  zone=checked(cf('/zones?name='+domain))[0]
  checked(cf(ACCOUNT+'/workers/domains','PUT',{'override_existing_origin':True,'hostname':domain,'service':'nfspu-game','environment':'production','zone_id':zone['id']}))
  print('Connected',domain,flush=True)
 live={'release':release,'disc':disc,'worker':'nfspu-game','preview':base,'previous':{k:before[k] for k in ('release','disc') if before.get(k)}}
 if files:live['files']=files
 live_file.write_text(json.dumps(live,indent=2))
 print('Live:',release,'game folder',disc,flush=True)
def keep_worker():
 # this release's Worker (its pages), for --promote and a later --rollback
 (ROOT/'deployment/releases').mkdir(exist_ok=True)
 source=ROOT/'deployment/releases'/(RELEASE+'.mjs')
 source.write_text((ROOT/'deployment/game-worker.mjs').read_text())
 return source
def main():
 live_file,preview_file=ROOT/'deployment/game-release.json',ROOT/'deployment/game-preview.json'
 live=json.loads(live_file.read_text()) if live_file.exists() else {}
 mode=sys.argv[1] if len(sys.argv)>1 else ''
 if mode=='--texpack':
  src=Path(sys.argv[2]).expanduser()
  names=sorted(f.stem for f in src.glob('*.nfp'))
  prefix='texpack-'+time.strftime('%Y%m%d')+'-'+hashlib.sha256('\n'.join(names).encode()).hexdigest()[:8]
  files={f'{n}.nfp':src/f'{n}.nfp' for n in names}
  files['index.json']=json.dumps(names).encode()
  upload_all(files,prefix)
  (ROOT/'deployment/texpack.json').write_text(json.dumps({'prefix':prefix,'images':len(names)},indent=2))
  print('Texture pack uploaded:',prefix,len(names),'images',flush=True)
 elif mode=='--preview':
  disc=live.get('disc') or live['release']
  files=files_of(False)
  source=keep_worker()
  upload_all(files)
  deploy('nfspu-game-preview',source.read_text(),release_bindings(RELEASE,disc))
  base=verify('nfspu-game-preview')
  preview_file.write_text(json.dumps({'release':RELEASE,'disc':disc,'worker':'nfspu-game-preview','preview':base,'files':len(files)},indent=2))
  print('Preview verified:',base,flush=True)
 elif mode=='--promote':
  p=json.loads(preview_file.read_text())
  go_live(p['release'],p['disc'],p['files'])
 elif mode=='--rollback':
  go_live(live['previous']['release'],live['previous'].get('disc') or live['previous']['release'])
 elif mode=='':
  files=files_of(True)
  keep_worker()
  upload_all(files)
  go_live(RELEASE,RELEASE,len(files))
 else:raise SystemExit(__doc__)
if __name__=='__main__':main()
