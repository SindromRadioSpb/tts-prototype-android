"""Remote 25/50 search parity: synthetic catalogue and actual E2E envelope only."""
import contextlib
import csv
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools/knowledge-local'))
from bridge import Library
from catalog_db import connect,refresh,append_page,atom
from remote_router import RemoteRouter,MAX_SEARCH_OFFSET,MAX_RESPONSE_BYTES,MAX_HIT_BYTES

class RemoteSearchParity(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup)
        root=Path(tmp.name).resolve();self.source=root/'sources';self.source.mkdir()
        self.index=root/'index';self.index.mkdir();self.catalog=self.index/'catalog.csv'
        self.rows=[];self.hits=[]
        for n in range(60):
            path=self.source/f'synthetic-{n}.txt'
            path.write_bytes(f'fixture text {n}'.encode())
            sha=hashlib.sha256(path.read_bytes()).hexdigest()
            self.rows.append(dict(status='saved',id=str(n),title=f'Fixture {n}',author='Synthetic',year='2026',
                                  local=path.name,sha256=sha,title_ru=f'Книга {n}'))
        self.write_catalog(self.rows)
        with contextlib.closing(connect(self.index)) as db:
            refresh(db,self.index,self.catalog,root=self.source)
            with db:
                for row in self.rows:
                    path=self.source/row['local'];st=path.stat();sha=row['sha256']
                    db.execute("UPDATE files SET active=1,status='ready',bytes=?,modified_ns=? WHERE sha=?",(st.st_size,st.st_mtime_ns,sha))
                    db.execute('UPDATE docs SET active=1,count=10 WHERE sha=?',(sha,))
                    for n in range(10):
                        pid=append_page(db,sha,n,f'txt:{n+1}',None,'карандаш бумага',0)
                        if n==0:self.hits.append(dict(sha256=sha,anchor='txt:1',revision=pid,
                          title='Fixture',author='Synthetic',metadata={'format':'txt'}))
        self.lib=Library(self.index,self.catalog,source_root=self.source)
        self.addCleanup(self.lib.engine.close)
        self.router=RemoteRouter(self.lib,'fixture-session')
        self.addCleanup(self.router.close)
        for _ in range(300):
            if self.lib.engine.lex.ready:break
            time.sleep(.05)
        self.assertTrue(self.lib.engine.lex.ready)

    def write_catalog(self,rows):
        with self.catalog.open('w',encoding='utf8',newline='') as f:
            writer=csv.DictWriter(f,fieldnames=list(self.rows[0]),delimiter=';')
            writer.writeheader();writer.writerows(rows)

    def test_actual_lexical_pagination_beyond_old_cap_and_catalog_browse(self):
        base={'query':'"карандаш бумага"','field':'text','mode':'lexical'}
        first=self.router.dispatch('search',dict(base,limit=25))
        self.assertEqual(first['total'],600);self.assertTrue(first['totalExact'])
        self.assertTrue(first['indexCounts']);self.assertEqual(first['matchedDocuments'],60)
        self.assertEqual(first['countUnit'],'pages');self.assertEqual(first['nextOffset'],25)
        self.assertEqual(len(first['hits']),25);self.assertEqual(first['skippedUnavailable'],0)
        second=self.router.dispatch('search',dict(base,offset=25,limit=50))
        self.assertEqual(len(second['hits']),50);self.assertEqual(second['nextOffset'],75)
        late=self.router.dispatch('search',dict(base,offset=550,limit=50))
        self.assertEqual(len(late['hits']),50);self.assertEqual(late['total'],600);self.assertFalse(late['more'])
        self.assertFalse(late['capReached']);self.assertIsNone(late['nextOffset'])
        browse=self.router.dispatch('search',dict(query='',field='text',mode='hybrid',limit=50))
        self.assertEqual(browse['mode'],'lexical');self.assertEqual(browse['countUnit'],'documents')
        self.assertEqual(browse['total'],60);self.assertEqual(len(browse['hits']),50)
        tail=self.router.dispatch('search',dict(query='',limit=50,offset=50))
        self.assertEqual(len(tail['hits']),10);self.assertFalse(tail['more'])
        self.assertEqual(len({h['handle'] for h in browse['hits']}),50)

    def test_worst_unicode_50_actual_aead_and_json_envelope(self):
        emoji='\U0001f9ea'
        hits=[]
        for old in self.hits[:50]:
            h=dict(old,title=emoji*300,author=emoji*160,snippet=emoji*300,printed=emoji*50,
                   metadata={'format':'txt','title_ru':emoji*240,'author_ru':emoji*160,'year':emoji*40,
                             'section':emoji*160,'description_ru':emoji*420,'note_ru':emoji*180,
                             'source_url':'https://private.invalid','path':'C:/secret'})
            hits.append(h)
        result=dict(hits=hits,mode='lexical',more=True,total=600,totalExact=True,matchedPages=600,
                    matchedDocuments=60,lexicalTotal=600,lexicalTotalExact=True,countScope='exact')
        with patch.object(self.lib,'operate',return_value=result):
            remote=self.router.dispatch('search',dict(query='synthetic',limit=50))
        self.assertEqual(len(remote['hits']),50)
        self.assertTrue(all(h.get('displayTrimmed') for h in remote['hits']))
        self.assertTrue(all(len(json.dumps(h,ensure_ascii=False,separators=(',',':')).encode('utf8'))<=MAX_HIT_BYTES for h in remote['hits']))
        payload=json.dumps({'ok':True,**remote},ensure_ascii=False,separators=(',',':')).encode('utf8')
        self.assertLessEqual(len(payload),MAX_RESPONSE_BYTES)
        self.assertNotIn(b'private.invalid',payload);self.assertNotIn(b'C:/secret',payload)
        # Real production WebCrypto helper creates and verifies the directional
        # AEAD, then embeds the base64url ciphertext in the PC JSON wire envelope.
        script="""
        import fs from 'node:fs';import assert from 'node:assert/strict';
        import * as k from './public/js/knowledge/remote-crypto.mjs';
        const payload=JSON.parse(fs.readFileSync(0,'utf8')),req='5'.repeat(32);
        const ctx={accountBinding:'a'.repeat(64),pcId:'1'.repeat(32),profileId:'2'.repeat(32),phoneId:'3'.repeat(32),sessionId:'4'.repeat(32),generation:1};
        const p=await k.generateEphemeralKey(),r=await k.generateEphemeralKey();
        const tuple=k.sessionTranscript(ctx,p.publicKey,k.randomSecret(),r.publicKey,k.randomSecret(),Math.floor(Date.now()/1000)+300);
        const pc=await k.deriveSession(r.privateKey,p.publicKey,tuple,'pc'),phone=await k.deriveSession(p.privateKey,r.publicKey,tuple,'phone');
        const packet=await k.encryptEnvelope(pc,req,payload);
        assert.deepEqual(await k.decryptEnvelope(phone,req,packet.seq,packet.ciphertext),payload);
        const wire=Buffer.byteLength(JSON.stringify({kind:'response',pcId:ctx.pcId,phoneId:ctx.phoneId,sessionId:ctx.sessionId,requestId:req,payload:packet}),'utf8');
        assert.ok(wire<=256*1024);assert.ok(Buffer.byteLength(JSON.stringify(payload),'utf8')<=128*1024);
        console.log(JSON.stringify({wire,plaintext:Buffer.byteLength(JSON.stringify(payload),'utf8')}));
        """
        run=subprocess.run(['node','--input-type=module','-e',script],input=payload,cwd=ROOT,
                           stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=15,check=True)
        sizes=json.loads(run.stdout)
        print('Worst Unicode page: plaintext=%d bytes, actual encrypted wire=%d bytes' % (sizes['plaintext'],sizes['wire']))
        self.assertGreater(sizes['wire'],sizes['plaintext'])
        self.assertLessEqual(sizes['wire'],256*1024)

    def test_stale_manifest_withholds_counts_and_paginates_past_whole_skipped_slice(self):
        result=dict(hits=[self.hits[0]],mode='hybrid',more=True,total=None,totalExact=False,
                    matchedPages=610,matchedDocuments=60,lexicalTotal=600,lexicalTotalExact=True,countScope='semantic-shortlist')
        # Removed document not yet refreshed: current catalogue filtering still
        # applies, while index-level aggregate numbers are withheld.
        self.write_catalog(self.rows[1:])
        with patch.object(self.lib,'operate',return_value=result):
            data=self.router.dispatch('search',dict(query='x',limit=50,offset=600))
            self.assertEqual(data['hits'],[]);self.assertTrue(data['more']);self.assertEqual(data['nextOffset'],650)
            self.assertEqual(data['scanned'],1);self.assertEqual(data['skippedUnavailable'],1)
            self.assertFalse(data['indexCounts']);self.assertIsNone(data['total']);self.assertFalse(data['totalExact'])
            self.assertNotIn('matchedPages',data);self.assertFalse(data['lexicalTotalExact'])
            cap=self.router.dispatch('search',dict(query='x',limit=50,offset=MAX_SEARCH_OFFSET-10))
            self.assertTrue(cap['capReached']);self.assertFalse(cap['more']);self.assertIsNone(cap['nextOffset'])
            with self.assertRaises(ValueError):self.router.dispatch('search',dict(query='x',offset=MAX_SEARCH_OFFSET+1))
            with self.assertRaises(ValueError):self.router.dispatch('search',dict(query='x',limit=51))

    def test_status_only_bounded_snapshot_counters(self):
        atom(self.index/'text-status.json',dict(state='ready',pages=600,documents=60,ocrPending=2,ocrPages=3,
            counts={'ready':60,'error':1,'pending':2,'secret':900},path='C:/private',pid=1234))
        atom(self.index/'neural-status.json',dict(pages=598,vectors=1196,device='private-machine',process=123))
        status=self.router.dispatch('status',{})
        self.assertTrue(status['indexStatsSnapshot']);self.assertEqual(status['indexedFiles'],60);self.assertEqual(status['embedded'],598)
        self.assertEqual(status['vectors'],1196);self.assertEqual(status['ocrPages'],3)
        self.assertNotIn('path',status);self.assertNotIn('pid',status);self.assertNotIn('device',status);self.assertNotIn('process',status)

if __name__=='__main__':unittest.main()
