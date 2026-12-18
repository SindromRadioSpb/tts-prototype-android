import concurrent.futures, hashlib, json, subprocess, time, urllib.request
from pathlib import Path
base='https://linguistpro.kolosei.com'
def fetch(route):
    req=urllib.request.Request(base+route+('&' if '?' in route else '?')+'verify='+str(time.time_ns()),headers={'Cache-Control':'no-cache'})
    return urllib.request.urlopen(req,timeout=35).read()
for attempt in range(3):
    cfg=json.loads(fetch('/api/client-config'))
    health=json.loads(fetch('/healthz'))
    assert cfg['version']=='3.11.1055',cfg['version']
    assert health['ok'] and health['db']['ready'] and health['migrations']['ready']
    print('3.11.1055 health and DB ready')
    time.sleep(2)
paths=subprocess.check_output(['git','diff','--name-only','13ef13b2...64c16beb','--','public'],text=True).splitlines()
def check(path):
    route='/'+path.removeprefix('public/')
    data=fetch(route)
    digest=hashlib.sha256(data).hexdigest()
    assert digest==hashlib.sha256(subprocess.check_output(['git','show','64c16beb:'+path])).hexdigest(),route
    for key,value in cfg['shellIntegrity'].items():
        if key.split('?')[0]==route: assert value==digest,key
    return route
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    for route in pool.map(check,paths): print('Verified',route)
