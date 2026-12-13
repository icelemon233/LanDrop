"""Exercise old/new/old frozen applications against synthetic loopback-only state."""
from __future__ import annotations
import argparse
import http.cookiejar
import json
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import build_opener, HTTPCookieProcessor, ProxyHandler, Request
from uuid import uuid4

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from landrop.runtime import RuntimeStore
parser=argparse.ArgumentParser()
parser.add_argument('--old',type=Path,required=True)
parser.add_argument('--new',type=Path,required=True)
parser.add_argument('--report',type=Path,required=True)
args=parser.parse_args()
directory=root/'.local'/('data-roundtrip-'+uuid4().hex)
directory.mkdir(parents=True)
payload=directory/'synthetic.txt';payload.write_text('Cinna synthetic rollback fixture','utf-8')
phases=[]
for index,exe in enumerate([args.old,args.new,args.old]):
    resources=exe.parent/'resources'
    if (resources/'service/LanDrop.Service.exe').is_file():
        result=subprocess.check_output(['node',str(root/'scripts/data-roundtrip-phase.mjs'),str(resources.resolve()),str(directory.resolve()),str(index)],cwd=root,text=True,encoding='utf-8')
        phases.append(json.loads(result))
        continue
    process=subprocess.Popen([str(exe),'--headless','--state-dir',str(directory),'--test-data','--qa-loopback','--port','0'],cwd=directory,creationflags=subprocess.CREATE_NO_WINDOW)
    client=build_opener(ProxyHandler({}),HTTPCookieProcessor(http.cookiejar.CookieJar()))
    def post(path,data):
        request=Request(base+path,data=json.dumps(data).encode(),headers={'Content-Type':'application/json','X-LanDrop':'1'})
        with client.open(request,timeout=10) as response:return json.load(response)
    try:
        deadline=time.monotonic()+45
        info=None
        while info is None:
            if process.poll() is not None or time.monotonic()>deadline:raise RuntimeError('Isolated service did not start')
            info=RuntimeStore(directory/'runtime.json').read()
            if info is None:time.sleep(.2)
        base=f'http://127.0.0.1:{info.port}'
        with client.open(base+'/api/health',timeout=10) as response:health=json.load(response)
        assert health['pid']==info.pid
        post('/api/session',{'role':'admin','token':info.secret})
        with client.open(base+'/api/state',timeout=10) as response:before=json.load(response)
        if index==0:
            post('/api/admin/computer-name',{'name':'旧版合成资料'})
            post('/api/admin/add-files',{'paths':[str(payload)]})
        elif index==1:
            assert before['computer']=='旧版合成资料' and len(before['files'])==1
            post('/api/admin/computer-name',{'name':'新版合成资料'})
        else:
            assert before['computer']=='新版合成资料' and len(before['files'])==1
            assert payload.read_text('utf-8')=='Cinna synthetic rollback fixture'
            settings=json.loads((directory/'settings.json').read_text('utf-8'))
            assert settings['preferences']['windowCloseBehavior']=='exit'
            assert settings['preferences']['windowTheme']=='dark'
            assert before['settingsStatus']['protected'] is False
            post('/api/admin/computer-name',{'name':'回退后合成资料'})
            restored=json.loads((directory/'settings.json').read_text('utf-8'))
            assert restored['preferences']['windowCloseBehavior']=='exit' and restored['preferences']['windowTheme']=='dark'
        phases.append({'version':health['version'],'passed':True})
        post('/api/admin/shutdown',{})
        assert process.wait(timeout=30)==0
    finally:
        if process.poll() is None:
            subprocess.run([str(exe),'--prepare-upgrade','--state-dir',str(directory),'--test-data','--headless'],timeout=40,creationflags=subprocess.CREATE_NO_WINDOW)
            process.wait(timeout=30)
args.report.write_text(json.dumps({'passed':True,'phases':phases,'data':'synthetic settings and a synthetic shared-file entry only','userDataTouched':False},indent=2),'utf-8')
