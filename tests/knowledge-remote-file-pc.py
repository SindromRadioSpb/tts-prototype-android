"""Synthetic R2 source and PC consent tests, no real profile/files/network."""
import contextlib,csv,hashlib,os,sys,tempfile,time,unittest
from pathlib import Path
from unittest.mock import Mock,patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools/knowledge-local'))
from bridge import Library
from catalog_db import connect,refresh,append_page
from remote_router import RemoteRouter
from remote_source import VerifiedStream,FILE_CHUNK,MAX_ORIGINAL_BYTES
from remote_worker import RemoteWorker

class FilePC(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup);self.base=Path(temp.name).resolve()
        self.root=self.base/'src';self.root.mkdir();self.data=self.base/'index';self.data.mkdir();self.catalog=self.data/'catalog.csv'
        self.allowed=False;self.epoch=1
    def fixture(self,size):
        self.file=self.root/'synthetic.txt';self.file.write_bytes(b'x'*size);self.sha=hashlib.sha256(self.file.read_bytes()).hexdigest()
        with self.catalog.open('w',encoding='utf8',newline='') as f:
            w=csv.writer(f,delimiter=';');w.writerow(['status','id','title','local','sha256']);w.writerow(['saved','fixture','Synthetic',self.file.name,self.sha])
        with contextlib.closing(connect(self.data)) as db:
            refresh(db,self.data,self.catalog,root=self.root)
            with db:
                st=self.file.stat();db.execute("UPDATE files SET status='ready',bytes=?,modified_ns=?",(st.st_size,st.st_mtime_ns));db.execute('UPDATE docs SET active=1,count=1')
                rev=append_page(db,self.sha,0,'txt:1',None,'Synthetic text',0)
        with patch('bridge.Retrieval'):self.lib=Library(self.data,self.catalog,source_root=self.root)
        self.lib.engine.neural=None;self.lib.engine.query.return_value={'hits':[dict(sha256=self.sha,anchor='txt:1',revision=rev,title='Synthetic',author='',metadata={'format':'txt'},snippet='text')],'more':False}
        self.router=RemoteRouter(self.lib,'session',file_allowed=lambda:self.epoch if self.allowed else False);self.addCleanup(self.router.close)
        self.handle=self.router.dispatch('search',{'query':'synthetic'})['hits'][0]['handle']
    def prepare(self):return self.router.dispatch('file_prepare',{'handle':self.handle})
    def accept(self,m):return self.router.dispatch('file_accept',{'transferId':m['transferId'],'manifestSha256':self.router.file_manifest_hash(m)})
    def test_exact_multibatch_consent_and_ack(self):
        self.fixture(FILE_CHUNK*8+1)
        self.assertFalse(self.router.dispatch('status',{})['canDownload'])
        self.assertEqual(self.router.dispatch('page',{'handle':self.handle})['downloadReason'],'permission')
        with self.assertRaises(ValueError):self.prepare()
        self.allowed=True;m=self.prepare();page=self.router.dispatch('page',{'handle':self.handle});self.assertTrue(page['canDownload']);self.assertEqual(page['downloadReason'],'eligible')
        with self.assertRaises(ValueError):self.router.next_file_batch(m['transferId'],0)
        with self.assertRaises(ValueError):self.router.dispatch('file_accept',{'transferId':m['transferId'],'manifestSha256':'0'*64})
        self.accept(m);first=self.router.next_file_batch(m['transferId'],0);self.assertEqual(len(first),8)
        with self.assertRaises(ValueError):self.router.next_file_batch(m['transferId'],8)
        self.assertFalse(self.router.file_acked(m['transferId'],8));tail=self.router.next_file_batch(m['transferId'],8);self.assertEqual(tail,[b'x'])
        self.assertTrue(self.router.file_acked(m['transferId'],9));self.assertEqual(hashlib.sha256(b''.join(first+tail)).hexdigest(),m['sha256']);self.assertIsNone(self.router.file_transfer)
        self.file.write_bytes(b'y')
    def test_revocation_releases_and_same_size_tamper(self):
        self.fixture(FILE_CHUNK+1);self.allowed=True;m=self.prepare();self.accept(m)
        before=self.file.stat()
        try:self.file.write_bytes(b'y'*before.st_size);os.utime(self.file,ns=(before.st_atime_ns,before.st_mtime_ns))
        except PermissionError:
            self.allowed=False;self.epoch+=1;self.router.expire_file();self.file.write_bytes(b'y');return
        with self.assertRaises(ValueError):self.router.next_file_batch(m['transferId'],0)
        self.assertIsNone(self.router.file_transfer)
    def test_boundary_and_limited_memory_stream(self):
        path=self.root/'large.txt';size=MAX_ORIGINAL_BYTES;digest=hashlib.sha256();block=b'z'*(1024*1024)
        with path.open('wb') as f:
            for _ in range(size//len(block)):f.write(block);digest.update(block)
        stream=VerifiedStream(self.root,path,digest.hexdigest());self.addCleanup(stream.close)
        total=0;actual=hashlib.sha256()
        for _ in range(32):
            batch=stream.batch(8);self.assertEqual(len(batch),8)
            for frame in batch:total+=len(frame);actual.update(frame)
        self.assertEqual(total,size);self.assertEqual(actual.hexdigest(),digest.hexdigest());stream.close()
        with path.open('ab') as f:f.write(b'x')
        with self.assertRaises(ValueError):VerifiedStream(self.root,path,digest.hexdigest())
    def test_local_permission_not_inherited_from_raster(self):
        self.fixture(1);self.lib.engine.neural=Mock(ready=True)
        self.lib.engine.query.return_value['mode']='lexical'
        self.assertEqual(self.router.dispatch('search',{'query':'synthetic','mode':'semantic'})['mode'],'lexical')
        worker=RemoteWorker(self.lib,transport=lambda *_:self.fail('network'),desktop_unlocked=lambda:True)
        worker._binding=Mock(return_value=('a','b','c'));worker.account,worker.profile,worker.local_key='a','b','c';worker.claimed=True;worker.generation=1;worker.phones={'phone'};worker.allow_render=True
        self.assertFalse(worker._file_consent('phone',1));worker.set_file_allowed(True);self.assertTrue(worker._file_consent('phone',1));worker.set_file_allowed(False);self.assertFalse(worker._file_consent('phone',1));worker.disable();self.assertFalse(worker.snapshot()['allowFile'])

if __name__=='__main__':unittest.main(verbosity=2)
