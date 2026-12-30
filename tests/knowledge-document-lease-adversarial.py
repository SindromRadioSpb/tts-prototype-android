"""Independent adversarial document lease checks. Synthetic local DB and files only."""
import contextlib,csv,hashlib,importlib.util,os,sys,time,unittest
from pathlib import Path
src=Path(__file__).with_name('knowledge-remote-document-pc.py')
spec=importlib.util.spec_from_file_location('fixture_doc_pc',src)
mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
from catalog_db import connect
from remote_router import RemoteRouter
class DocumentLeaseAdversarial(unittest.TestCase):
    def setUp(self):
        self.f=mod.DocPlan('test_exact_segments_coverage_and_opaque_scope')
        self.f.setUp();self.addCleanup(self.f.doCleanups)
    def test_catalog_remove_and_document_id_mutation_release(self):
        f=self.f;f.fixture(['\u05e9\u05dc\u05d5\u05dd','\u05e2\u05d5\u05dc\u05dd'])
        info=f.info()
        old=f.catalog.read_bytes()
        f.catalog.write_text('status;id;title;local;sha256\n',encoding='utf8')
        with self.assertRaises(ValueError):f.page(info,0)
        self.assertIsNone(f.router.document)
        f.catalog.write_bytes(old);info=f.info()
        with contextlib.closing(connect(f.data)) as db,db:db.execute("UPDATE docs SET document_id=?",('f'*8+'-'+'f'*4+'-'+'f'*4+'-'+'f'*4+'-'+'f'*12,))
        with self.assertRaises(ValueError):f.page(info,0)
        self.assertIsNone(f.router.document)
    def test_same_revision_text_mutation_reject_and_release(self):
        f=self.f;f.fixture(['\u05e9\u05dc\u05d5\u05dd','\u05e2\u05d5\u05dc\u05dd'])
        info=f.info()
        with contextlib.closing(connect(f.data)) as db,db:
            db.execute('UPDATE pages SET body=? WHERE pid=?',('\u05d1\u05d9\u05ea',f.ids[1]))
        with self.assertRaises(ValueError):f.page(info,1)
        self.assertIsNone(f.router.document)
        f.file.write_bytes(b'after lease release')
    def test_idle_time_session_close_and_other_handle_replay(self):
        f=self.f;f.fixture(['\u05e9\u05dc\u05d5\u05dd'])
        info=f.info()
        f.now+=121
        with self.assertRaises(ValueError):f.page(info,0)
        self.assertIsNone(f.router.document)
        self.assertEqual(f.router.dispatch('document_cancel',{'documentHandle':info['documentHandle']}),{'cancelled':True})
        f.handle=f.router.dispatch('search',{'query':'synthetic'})['hits'][0]['handle'];info=f.info();another=f.info()
        self.assertNotEqual(info['documentHandle'],another['documentHandle'])
        with self.assertRaises(ValueError):f.page(info,0)
        self.assertTrue(f.page(another,0)['text'])
        f.router.close()
        with self.assertRaises(ValueError):f.page(another,0)
        f.file.write_bytes(b'after close')
    def test_no_data_without_grant_and_malformed_index(self):
        f=self.f;f.fixture(['\u05e9\u05dc\u05d5\u05dd'])
        f.allowed=False
        with self.assertRaises(ValueError):f.info()
        f.allowed=True;info=f.info()
        for i,s in [(True,0),(0,True),(-1,0),(1,0),(0,-1)]:
            with self.subTest(i=i,s=s),self.assertRaises(ValueError):f.page(info,i,s)
        with self.assertRaises(ValueError):f.router.dispatch('document_page',{'documentHandle':info['documentHandle'],'index':0,'segment':0,'sha256':f.sha})
        with self.assertRaises(ValueError):f.router.dispatch('document_info',{'handle':f.handle,'path':'C:/private'})
    def test_no_path_filename_or_original_file_bytes_in_result(self):
        f=self.f;f.fixture(['\u05e9\u05dc\u05d5\u05dd'])
        info=f.info();page=f.page(info,0)
        forbidden={'path','local','filename','fileName','bytes','registered','stream','raw'}
        self.assertFalse(set(info)&forbidden);self.assertFalse(set(page)&forbidden)
        self.assertEqual(page['totalLength'],4)
        self.assertEqual(page['textSha256'],hashlib.sha256(page['text'].encode('utf8')).hexdigest())
if __name__=='__main__':unittest.main(verbosity=2)
