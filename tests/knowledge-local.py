"""Standard library only. Smoke suites never open an operator's catalogue."""
import contextlib
import hashlib
import http.client
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools/knowledge-local'))
from bridge import Bridge, Library, Access, PRODUCTION
import catalog_db as store
from build import folder_catalog,extract,store as save,import_ocr
from retrieval import utf16

class TestLocal(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder=Path(tmp.name).resolve()
        self.data=self.folder/'index'
        self.data.mkdir()
        self.source=self.folder/'source'
        self.source.mkdir()
        self.file=self.source/'a.txt'
        self.file.write_text('ראשון\nבקרת־איכות\nאחרון',encoding='utf-8')
        self.db=store.connect(self.data)
        self.addCleanup(self.db.close)
        self.registry=self.data/'folder.csv'
        folder_catalog(self.source,self.registry,self.data)
        self.path,self.sha,_=store.refresh(self.db,self.data,self.registry,root=self.source)[0]

    def add_doc(self):
        task=(self.source,self.path,self.sha,False)
        save(self.db,task,extract(task))
        self.assertEqual(self.db.execute('select count(*) from pages').fetchone()[0],3)

    def test_unchanged_reopen_and_sha(self):
        self.add_doc()
        original=list(map(tuple,self.db.execute('select pid,anchor,body from pages order by n')))
        self.assertEqual(original[1][1:],('txt:2','בקרת־איכות'))
        self.add_doc()
        self.assertEqual(list(map(tuple,self.db.execute('select pid,anchor,body from pages order by n'))),original)
        self.assertEqual(self.db.execute("select count(*) from terms where terms match ?",('"בקרת איכות"',)).fetchone()[0],1)
        self.file.write_text('different',encoding='utf-8')
        self.assertRaisesRegex(ValueError,'sha-mismatch',store.confirmed,self.source,self.file,self.sha)
        folder_catalog(self.source,self.registry,self.data)
        store.refresh(self.db,self.data,self.registry,root=self.source)
        self.assertEqual(self.db.execute('select active from docs where sha=?',(self.sha,)).fetchone()[0],0)
        self.assertEqual(utf16('א🌍ב'),4)

    def test_rare_vocalization_survives_the_candidate_limit(self):
        import time,unicodedata
        from retrieval import Retrieval
        self.add_doc()
        with self.db:
            for n in range(4,320):
                store.append_page(self.db,self.sha,n,'txt:'+str(n+1),None,'ספר ספר ספר ספר',0)
            for n,body in enumerate(['אבג סֵפֶר חדש','🌍 '+unicodedata.normalize('NFC','סַפָּר')+' בעיר'],320):
                store.append_page(self.db,self.sha,n,'txt:'+str(n+1),None,body,0)
        engine=Retrieval(self.data)
        try:
            for _ in range(300):
                if engine.lex.ready:break
                time.sleep(.05)
            self.assertTrue(engine.lex.ready)
            for word,n in [('סַפָּר',322),('סֵפֶר',321),('"סַפָּר"',322)]:
                result=engine.query(self.db,dict(query=word,mode='lexical',limit=15))['hits']
                self.assertEqual(result[0]['anchor'],'txt:'+str(n))
                self.assertEqual(result[0]['reading'],'pointed')
                if not word.startswith('"'):
                    self.assertTrue(any(h.get('reading')=='unpointed' for h in result))
                else:self.assertEqual(len(result),1)
        finally:engine.close()

    def test_paths_and_unconfirmed_rows(self):
        self.registry.write_text('status;id;title;local;sha256\n'+'\n'.join(
            f'{status};test;title;{name};{self.sha}' for status,name in
            [('online','online.pdf'),('failed','lost.pdf'),('review','unknown.html'),
             ('saved','../other.pdf'),('saved','report.csv'),('saved','a.txt')]),encoding='utf-8')
        rows=store.refresh(self.db,self.data,self.registry)
        self.assertEqual(len(rows),1)
        self.assertEqual(rows[0][0],str(self.registry.parent/'a.txt'))
        self.assertRaises(ValueError,store.safe_source,self.source,self.registry)

    def test_display_rename_race(self):
        with patch('catalog_db.os.replace',side_effect=PermissionError()),patch('catalog_db.time.sleep'):
            store.atom(self.data/'text-status.json',{})
            self.assertRaises(PermissionError,store.atom,self.data/'paired-account.json',{})

    def test_rollback_transaction(self):
        self.add_doc()
        with self.assertRaises(sqlite3.IntegrityError):
            with self.db:
                store.append_page(self.db,self.sha,3,'txt:4',None,'מפתח',0)
                store.append_page(self.db,self.sha,3,'txt:5',None,'כפול',0)
        self.assertEqual(self.db.execute("select count(*) from terms where terms match 'מפתח'").fetchone()[0],0)

    def test_host_cors_auth_and_revocation(self):
        self.add_doc()
        with patch('bridge.Retrieval'):
            lib=Library(self.data,self.registry,source_root=self.source)
            srv=Bridge(lib,0)
        thread=threading.Thread(target=srv.serve_forever,daemon=True);thread.start()
        self.addCleanup(srv.server_close);self.addCleanup(srv.shutdown)
        def request(action,body,token='',origin=PRODUCTION,host='',method='POST'):
            conn=http.client.HTTPConnection('127.0.0.1',srv.server_port,timeout=5)
            headers={'Content-Type':'application/json','Origin':origin,'Authorization':'Bearer '+token,
                     'Access-Control-Request-Method':'POST'}
            if host:headers['Host']=host
            try:
                conn.request(method,'/v1/'+action,json.dumps(body),headers)
                r=conn.getresponse()
                self.assertEqual(r.getheader('Cache-Control'),'private, no-store')
                return r.status,json.loads(r.read() or b'{}'),r.getheader('Access-Control-Allow-Origin')
            finally:conn.close()
        owner={'owner':'personA'}
        pair={**owner,'code':lib.access.code}
        self.assertEqual(request('pair',pair,origin='https://foreign.invalid')[::2],(403,None))
        self.assertEqual(request('pair',pair,host='localhost')[::2],(403,None))
        self.assertEqual(request('pair',{},method='OPTIONS')[::2],(204,PRODUCTION))
        self.assertEqual(request('status',owner)[0],401)
        token=request('pair',pair)[1]['token']
        self.assertEqual(request('pair',pair)[0],401)
        self.assertEqual(request('status',{'owner':'personB'},token)[0],401)
        page={**owner,'sha256':self.sha,'anchor':'txt:2'}
        status,body,_=request('page',page,token)
        self.assertEqual(status,200)
        self.assertEqual(body['text'],'בקרת־איכות')
        self.assertNotIn('path',body)
        old=body['revision']
        with self.db:
            self.db.execute('UPDATE pages SET active=0 WHERE pid=?',(old,))
            store.append_page(self.db,self.sha,1,'txt:2',None,'בקרה אחרת',0,ocr=2,quality=87)
        self.assertEqual(request('page',{**page,'revision':old},token)[1]['error'],'version')
        stamp=store.digest(body['text'].encode('utf8'))
        historical=request('page',{**page,'start':0,'end':len(body['text']),'excerptSha256':stamp},token)[1]
        self.assertTrue(historical['historical'])
        self.assertEqual(historical['text'],body['text'])
        self.assertEqual(request('page',{**page,'start':0,'end':3,'excerptSha256':stamp},token)[1]['error'],'version')
        self.assertEqual(request('page',{**page,'anchor':'../file'},token)[0],400)
        self.assertEqual(request('unpair',owner,token)[0],200)
        self.assertEqual(request('page',page,token)[0],401)
        self.assertEqual(request('pair',{'owner':'personB','code':lib.access.issue()})[0],401)

    def test_code_expiry(self):
        now=[100]
        a=Access(self.data,lambda:now[0])
        now[0]+=601
        self.assertRaises(PermissionError,a.authorize,'pair',{'owner':'one','code':a.code},'')

if __name__=='__main__':unittest.main()
