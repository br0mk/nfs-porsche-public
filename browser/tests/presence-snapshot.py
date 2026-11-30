"""Exercise the actual SQL: concurrent stale refreshes do not scan visitors twice."""
from pathlib import Path
import re, sqlite3, json
source=Path('deployment/presence.mjs').read_text()
count=re.search(r'const countSQL=`(.*?)`;',source,re.S)[1]
refresh=re.search(r'const refreshSQL=`(.*?)`;',source,re.S)[1].replace('${countSQL}',count)
db=sqlite3.connect(':memory:');db.executescript(Path('deployment/presence-schema.sql').read_text())
now=1000000
db.executemany('INSERT INTO presence VALUES (?,?)',[(str(i),now-i*100) for i in range(1000)])
args=(now-90,now-300,now-900,now-3600,now-86400,now,now-60)
steps=[0]
def step():steps[0]+=1;return 0
db.set_progress_handler(step,1)
db.execute(refresh,args);fresh_steps=steps[0];snapshot=db.execute('SELECT counts FROM presence_counts').fetchone()[0]
assert json.loads(snapshot)=={'daily':865,'now':1,'min5':4,'min15':10,'min60':37}
steps[0]=0
db.execute(refresh,args);assert steps[0]<fresh_steps/10
assert db.execute('SELECT changes()').fetchone()[0]==0
# A heartbeat does not invalidate the shared snapshot; the next minute refresh includes it.
db.execute('INSERT INTO presence VALUES (?,?)',('new',now+60))
db.execute(refresh,(now-30,now-240,now-840,now-3540,now-86340,now+60,now))
assert json.loads(db.execute('SELECT counts FROM presence_counts').fetchone()[0])['now']==2
print('PASS: cached counts, one refresh per minute, windows, expired snapshot and no repeat scan')
