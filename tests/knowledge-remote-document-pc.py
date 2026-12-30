"""Synthetic document plan source capability tests (no real profile or data)."""
import contextlib,csv,hashlib,json,os,sys,tempfile,time,unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools/knowledge-local'))
from bridge import Library
from catalog_db import connect,refresh,append_page
from remote_router import RemoteRouter,MAX_RESPONSE_BYTES
from remote_source import VerifiedStream

class DocPlan(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup);self.base=Path(tmp.name).resolve()
        self.root=self.base/'src';self.root.mkdir();self.data=self.base/'index';self.data.mkdir();self.catalog=self.data/'catalog.csv'
        self.allowed=True;self.now=time.monotonic()
    def fixture(self,texts,source_size=1024):
        self.file=self.root/'synthetic.txt';self.file.write_bytes(b'x'*source_size);self.sha=hashlib.sha256(self.file.read_bytes()).hexdigest()
        with self.catalog.open('w',encoding='utf8',newline='') as f:
            w=csv.writer(f,delimiter=';');w.writerow(['status','id','title','local','sha256']);w.writerow(['saved','fixture','Synthetic',self.file.name,self.sha])
        with contextlib.closing(connect(self.data)) as db:
            refresh(db,self.data,self.catalog,root=self.root)
            with db:
                st=self.file.stat();db.execute("UPDATE files SET status='ready',bytes=?,modified_ns=?",(st.st_size,st.st_mtime_ns));db.execute('UPDATE docs SET active=1,count=?',(len(texts),))
                self.ids=[]
                for i,text in enumerate(texts):
                    self.ids.append(append_page(db,self.sha,i,f'txt:{i+1}',None,text or '',0))
                    if text is None:db.execute('UPDATE pages SET needs_ocr=1 WHERE pid=?',(self.ids[-1],))
        with patch('bridge.Retrieval'):self.lib=Library(self.data,self.catalog,source_root=self.root)
        self.lib.engine.neural=None;self.lib.engine.query.return_value={'hits':[dict(sha256=self.sha,anchor='txt:1',revision=self.ids[0],title='Synthetic',author='',metadata={'format':'txt'},snippet='text')],'more':False}
        self.router=RemoteRouter(self.lib,'session',clock=lambda:self.now,document_allowed=lambda:self.allowed);self.addCleanup(self.router.close)
        self.handle=self.router.dispatch('search',{'query':'synthetic'})['hits'][0]['handle']
    def info(self):return self.router.dispatch('document_info',{'handle':self.handle})
    def page(self,info,i,segment=0):return self.router.dispatch('document_page',{'documentHandle':info['documentHandle'],'index':i,'segment':segment})
    def test_exact_segments_coverage_and_opaque_scope(self):
        long='שלום 🌊́ '*4000;self.fixture(['שלום',None,long]);info=self.info()
        self.assertEqual((info['count'],info['readableCount'],info['missingCount']),(3,2,1));self.assertTrue(info['sourceVerified']);self.assertNotIn('path',info)
        first=self.page(info,0);self.assertEqual(first['text'],'שלום');self.assertEqual(first['next'],'txt:2');self.assertIsNone(first['prev']);self.assertNotIn('physical',first)
        blank=self.page(info,1);self.assertTrue(blank['needsOcr']);self.assertEqual(blank['text'],'')
        pieces=[];start=self.page(info,2)
        for idx in range(start['segments']):
            x=self.page(info,2,idx);self.assertEqual(x['segment'],idx);self.assertEqual(x['textSha256'],start['textSha256']);self.assertLess(len(json.dumps(x,ensure_ascii=False).encode('utf8')),MAX_RESPONSE_BYTES);pieces.append(x['text'])
        reconstructed=''.join(pieces);self.assertEqual(reconstructed,long);self.assertEqual(start['totalLength'],len(long.encode('utf-16-le'))//2);self.assertEqual(start['textSha256'],hashlib.sha256(long.encode()).hexdigest())
        other=RemoteRouter(self.lib,'other')
        with self.assertRaises(ValueError):other.dispatch('document_page',{'documentHandle':info['documentHandle'],'index':0,'segment':0})
        other.close()
        for action,args in [('document_info',{'handle':self.handle,'sha256':self.sha}),('document_page',{'documentHandle':info['documentHandle'],'index':0,'segment':0,'path':'x'}),('document_page',{'documentHandle':info['documentHandle'],'index':True,'segment':0})]:
            with self.assertRaises(ValueError):self.router.dispatch(action,args)
        self.router.dispatch('document_cancel',{'documentHandle':info['documentHandle']});self.assertIsNone(self.router.document);self.file.write_bytes(b'x')
    def test_stale_active_revision_and_revoke_release(self):
        self.fixture(['שלום','תודה']);info=self.info()
        with contextlib.closing(connect(self.data)) as db,db:
            db.execute('UPDATE pages SET active=0 WHERE pid=?',(self.ids[1],));append_page(db,self.sha,1,'txt:2',None,'שינוי',0)
        with self.assertRaises(ValueError):self.page(info,0)
        self.assertIsNone(self.router.document)
        info=self.info();self.allowed=False
        with self.assertRaises(ValueError):self.page(info,0)
        self.assertIsNone(self.router.document);self.file.write_bytes(b'x')
    def test_incomplete_index_and_source_tamper(self):
        self.fixture(['שלום','תודה'])
        with contextlib.closing(connect(self.data)) as db,db:db.execute('UPDATE docs SET count=3')
        with self.assertRaises(ValueError):self.info()
        with contextlib.closing(connect(self.data)) as db,db:db.execute('UPDATE docs SET count=2')
        info=self.info();before=self.file.stat()
        try:self.file.write_bytes(b'y'*before.st_size);os.utime(self.file,ns=(before.st_atime_ns,before.st_mtime_ns))
        except PermissionError:
            self.router.dispatch('document_cancel',{'documentHandle':info['documentHandle']});self.file.write_bytes(b'y');return
        with self.assertRaises(ValueError):self.page(info,0)
    def test_document_snapshot_validate_held_and_revision(self):
        self.fixture(['שלום',None,'בדיקה'])
        info=self.info();params={'documentHandle':info['documentHandle']}
        first=self.router.dispatch('document_validate',params)
        self.assertEqual(first['snapshotSha256'],info['snapshotSha256'])
        self.assertNotIn('text',first);self.assertNotIn('path',first)
        other=RemoteRouter(self.lib,'other')
        with self.assertRaises(ValueError):other.dispatch('document_validate',params)
        other.close()
        with self.assertRaises(ValueError):self.router.dispatch('document_validate',{**params,'path':'x'})
        # Held OCR content changes under the same pid: fingerprint must fail
        # even though sanitized page text is empty, original source unchanged.
        with contextlib.closing(connect(self.data)) as db,db:
            db.execute("UPDATE pages SET body='held change' WHERE pid=?",(self.ids[1],))
        with self.assertRaises(ValueError):self.router.dispatch('document_validate',params)
        self.assertIsNone(self.router.document)
        second=self.info();self.assertNotEqual(second['snapshotSha256'],info['snapshotSha256'])
        with contextlib.closing(connect(self.data)) as db:
            local=self.lib.document_info(db,{'sha256':self.sha})
            self.assertEqual(local['snapshotSha256'],second['snapshotSha256'])
        with contextlib.closing(connect(self.data)) as db,db:
            db.execute('UPDATE pages SET active=0 WHERE pid=?',(self.ids[2],));append_page(db,self.sha,2,'txt:3',None,'changed',0)
        with self.assertRaises(ValueError):self.router.dispatch('document_validate',{'documentHandle':second['documentHandle']})
        self.assertIsNone(self.router.document)
        third=self.info();self.allowed=False
        with self.assertRaises(ValueError):self.router.dispatch('document_validate',{'documentHandle':third['documentHandle']})
        self.assertIsNone(self.router.document)
    def test_document_snapshot_validate_original(self):
        self.fixture(['שלום','בדיקה']);info=self.info();before=self.file.stat()
        try:
            self.file.write_bytes(b'y'*before.st_size);os.utime(self.file,ns=(before.st_atime_ns,before.st_mtime_ns))
        except PermissionError:
            # Windows verified descriptor prevents source modification. An
            # independently failed digest check still cancels the lease.
            with patch.object(self.router.document['stream'],'_digest',side_effect=ValueError('version')):
                with self.assertRaises(ValueError):self.router.dispatch('document_validate',{'documentHandle':info['documentHandle']})
            self.assertIsNone(self.router.document);return
        with self.assertRaises(ValueError):self.router.dispatch('document_validate',{'documentHandle':info['documentHandle']})
        self.assertIsNone(self.router.document)
    def test_bounded_synthetic_timing(self):
        self.fixture(['שלום עולם '*100]*100,5*1024*1024)
        start=time.perf_counter();lease=VerifiedStream(self.root,self.file,self.sha);verified=time.perf_counter()-start;lease.close()
        start=time.perf_counter();info=self.info();planned=time.perf_counter()-start
        start=time.perf_counter();pages=[self.page(info,i) for i in range(50)];elapsed=time.perf_counter()-start
        start=time.perf_counter();sum(len(json.dumps(v,ensure_ascii=False).encode()) for v in pages);serialized=time.perf_counter()-start
        print(f'5MiB synthetic SHA lease {verified*1000:.1f}ms; 100-page plan {planned*1000:.1f}ms; 50 page retrievals avg {elapsed*1000/50:.1f}ms; JSON avg {serialized*1000/50:.2f}ms')
        self.assertEqual(len(pages),50)

if __name__=='__main__':unittest.main(verbosity=2)
