"""Offline synthetic bridge regression; never opens a real user's files or Explorer."""
import contextlib
import csv
import hashlib
import http.client
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.parse import quote

import fitz

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools/knowledge-local'))
from bridge import Bridge, Library, PRODUCTION
from catalog_db import connect, refresh, append_page

class Originals(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name).resolve()
        self.source=self.root/'private-source'
        self.source.mkdir()
        self.data=self.root/'index'
        self.data.mkdir()
        self.catalog=self.data/'catalog.csv'
        self.pdf=self.source/'ספר עם רווח.pdf'
        self.html=self.source/'example.html'
        with fitz.open() as doc:
            doc.new_page().insert_text((30,60),'Synthetic original')
            self.pdf.write_bytes(doc.tobytes())
        self.html.write_bytes(b'<script>window.bad=true</script>')
        self.entries=[(self.pdf,'pdf:1'),(self.html,'html:1')]
        self.sha={path:hashlib.sha256(path.read_bytes()).hexdigest() for path,_ in self.entries}
        self.write_catalog()
        with contextlib.closing(connect(self.data)) as db:
            files=refresh(db,self.data,self.catalog,root=self.source)
            with db:
                for path,sha,_ in files:
                    db.execute("UPDATE files SET status='ready', bytes=? WHERE path=?",(Path(path).stat().st_size,path))
                    db.execute('UPDATE docs SET active=1,count=1 WHERE sha=?',(sha,))
                for path,anchor in self.entries:append_page(db,self.sha[path],0,anchor,None,'Synthetic',0)
        with patch('bridge.Retrieval'):
            self.lib=Library(self.data,self.catalog,source_root=self.source)
            self.server=Bridge(self.lib,0)
        threading.Thread(target=self.server.serve_forever,daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        status,_,body=self.request('pair',{'owner':'owner','code':self.lib.access.code},token='')
        self.assertEqual(status,200)
        self.token=json.loads(body)['token']

    def write_catalog(self,exclude=None):
        with self.catalog.open('w',encoding='utf-8',newline='') as f:
            writer=csv.writer(f,delimiter=';')
            writer.writerow(['status','id','title','local','sha256','title_ru','author_ru','year','section','description_ru','source'])
            for i,(path,_) in enumerate(self.entries):
                if path!=exclude:writer.writerow(['saved',str(i),path.stem,path.name,self.sha[path],'Русское название','Русский автор','2025','История','Русское описание','https://example.invalid/synthetic'])

    def test_reader_metadata_from_verified_snapshot(self):
        status,_,raw=self.request('page',{'owner':'owner','sha256':self.sha[self.pdf],'anchor':'pdf:1'})
        self.assertEqual(status,200)
        data=json.loads(raw)
        self.assertEqual(data['metadata'],dict(format='pdf',title_ru='Русское название',author_ru='Русский автор',year='2025',section='История',description_ru='Русское описание'))
        self.assertNotIn('source_url',data['metadata'])
        self.assertNotIn('local',data['metadata'])

    def request(self,action,body,token=None,origin=PRODUCTION,method='POST',host=None):
        c=http.client.HTTPConnection('127.0.0.1',self.server.server_port,timeout=5)
        headers={'Origin':origin,'Content-Type':'application/json','Authorization':'Bearer '+(self.token if token is None else token),'Access-Control-Request-Method':'POST'}
        if host:headers['Host']=host
        try:
            c.request(method,'/v1/'+action,json.dumps(body),headers)
            result=c.getresponse()
            return result.status,{k.lower():v for k,v in result.getheaders()},result.read()
        finally:c.close()

    def target(self,path=None):
        path=path or self.pdf
        return {'owner':'owner','sha256':self.sha[path],'anchor':dict(self.entries)[path],'userGesture':True}

    def test_pdf_file_and_existing_page_render(self):
        status,headers,body=self.request('file',self.target())
        self.assertEqual(status,200)
        self.assertEqual(headers['content-type'],'application/pdf')
        self.assertEqual(headers['cache-control'],'private, no-store')
        self.assertEqual(headers['x-content-type-options'],'nosniff')
        self.assertIn('Content-Disposition',headers['access-control-expose-headers'])
        self.assertIn(quote(self.pdf.name,safe=''),headers['content-disposition'])
        self.assertNotIn('private-source',str(headers))
        self.assertEqual(body,self.pdf.read_bytes())
        status,headers,body=self.request('original',self.target())
        self.assertEqual(status,200)
        self.assertTrue(body.startswith(b'\x89PNG'))
        status,_,body=self.request('page',self.target())
        result=json.loads(body)
        self.assertTrue(result['canDownload'] and result['canPrintFile'])
        self.assertEqual(result['fileName'],self.pdf.name)
        self.assertEqual(result['fileBytes'],self.pdf.stat().st_size)
        self.assertNotIn(str(self.source),body.decode())
        status,headers,body=self.request('file',self.target(self.html))
        self.assertEqual(status,200)
        self.assertEqual(headers['content-type'],'application/octet-stream')
        self.assertTrue(headers['content-disposition'].startswith('attachment;'))
        self.assertEqual(body,self.html.read_bytes())

    def test_intent_binding_and_allowlist(self):
        for body in [dict(self.target(),userGesture=False),dict(self.target(),path='/arbitrary'),dict(self.target(),anchor='pdf:404')]:
            self.assertEqual(self.request('file',body)[0],400)
        self.assertEqual(self.request('file',self.target(),origin='https://foreign.invalid')[0],403)
        self.assertEqual(self.request('file',self.target(),host='localhost')[0],403)
        self.assertEqual(self.request('file',self.target(),token='invalid')[0],401)
        self.assertEqual(self.request('file',dict(self.target(),owner='other'))[0],401)
        self.assertEqual(self.request('file',self.target(),method='OPTIONS')[0],204)

    def test_changed_file_and_live_catalogue_fail_closed(self):
        self.pdf.write_bytes(b'modified before read')
        self.assertEqual(self.request('file',self.target())[0],400)
        self.write_catalog(exclude=self.html)
        # Still active in SQLite, but removed from live catalogue.
        self.assertEqual(self.request('file',self.target(self.html))[0],400)
        self.assertFalse(json.loads(self.request('page',self.target(self.html))[2])['canDownload'])

    def test_escape_and_inactive_files(self):
        other=self.root/'not-in-library.html'
        other.write_bytes(self.html.read_bytes())
        self.html.unlink()
        try:self.html.symlink_to(other)
        except (OSError,NotImplementedError):self.skipTest('symlink unavailable')
        self.assertEqual(self.request('file',self.target(self.html))[0],400)
        with contextlib.closing(connect(self.data)) as db,db:db.execute("UPDATE files SET active=0 WHERE sha=?",(self.sha[self.pdf],))
        self.assertEqual(self.request('file',self.target())[0],400)

    def test_document_info_active_pages_and_verified_source(self):
        data={'owner':'owner','sha256':self.sha[self.pdf]}
        with contextlib.closing(connect(self.data)) as db,db:
            held=append_page(db,self.sha[self.pdf],1,'pdf:2',None,'',1)
            pid=append_page(db,self.sha[self.pdf],2,'pdf:3',None,'Old',0)
            db.execute('UPDATE pages SET active=0 WHERE pid=?',(pid,))
        status,_,body=self.request('document-info',data)
        result=json.loads(body)
        self.assertEqual(status,200)
        self.assertEqual(set(result),{'ok','sha256','documentId','editionId','count','firstAnchor','sourceVerified','snapshotSha256'})
        self.assertEqual((result['count'],result['firstAnchor'],result['sourceVerified']),(2,'pdf:1',True))
        self.assertTrue(json.loads(self.request('page',dict(self.target(),anchor='pdf:2'))[2])['needsOcr'])
        fingerprint=result['snapshotSha256']
        self.assertRegex(fingerprint,r'^[0-9a-f]{64}$')
        self.assertEqual(json.loads(self.request('document-info',data)[2])['snapshotSha256'],fingerprint)
        # An inactive historical row never contributes to the active snapshot.
        with contextlib.closing(connect(self.data)) as db,db:
            db.execute("UPDATE pages SET body='Historical text corrected' WHERE pid=?",(pid,))
        self.assertEqual(json.loads(self.request('document-info',data)[2])['snapshotSha256'],fingerprint)
        # An active held-OCR row must contribute, even though it is not exposed
        # as usable page text. The indexed raw text can change in place without
        # changing the original file SHA, locator, revision or count.
        with contextlib.closing(connect(self.data)) as db,db:
            db.execute("UPDATE pages SET body='Held OCR changed' WHERE pid=?",(held,))
        status,_,changed_body=self.request('document-info',data)
        changed=json.loads(changed_body)
        self.assertEqual(status,200)
        self.assertRegex(changed['snapshotSha256'],r'^[0-9a-f]{64}$')
        self.assertNotEqual(changed['snapshotSha256'],fingerprint)
        self.assertEqual({k:v for k,v in changed.items() if k!='snapshotSha256'},
                         {k:v for k,v in result.items() if k!='snapshotSha256'})
        self.assertEqual(hashlib.sha256(self.pdf.read_bytes()).hexdigest(),result['sha256'])
        self.assertNotIn('Held OCR changed',changed_body.decode())
        self.assertNotIn(str(self.source),changed_body.decode())
        self.write_catalog(exclude=self.pdf)
        unavailable=json.loads(self.request('document-info',data)[2])
        self.assertFalse(unavailable['sourceVerified'])
        self.assertNotIn('snapshotSha256',unavailable)
        self.assertEqual(self.request('document-info',dict(data,path='/arbitrary'))[0],400)
        self.assertEqual(self.request('document-info',data,token='wrong')[0],401)

    def test_limit_and_explicit_local_reveal(self):
        with patch('bridge.FILE_LIMIT',8):
            status,_,body=self.request('file',self.target())
            self.assertEqual((status,json.loads(body)['error']),(400,'file-too-large'))
            status,_,body=self.request('page',self.target())
            self.assertFalse(json.loads(body)['canDownload'])
        with patch('bridge.windows_reveal_supported',return_value=False),patch('bridge.reveal_in_explorer') as reveal:
            self.assertEqual(self.request('reveal',self.target())[0],400)
            reveal.assert_not_called()
        with patch('bridge.windows_reveal_supported',return_value=True),patch('bridge.reveal_in_explorer') as reveal:
            self.assertEqual(self.request('reveal',dict(self.target(),userGesture=False))[0],400)
            reveal.assert_not_called()
            status,_,body=self.request('reveal',self.target())
            self.assertEqual((status,json.loads(body)),(200,{'ok':True}))
            reveal.assert_called_once_with(self.pdf)
            self.lib.access.revoke_all()
            self.assertEqual(self.request('reveal',self.target())[0],401)
            self.assertEqual(reveal.call_count,1)

if __name__=='__main__':unittest.main()
