"""Private search regressions, synthetic documents only."""
import csv
import sys
import tempfile
import time
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools/knowledge-local'))
import catalog_db as store
from retrieval import Retrieval

def csvfile(path, rows):
    with path.open('w',encoding='utf-8',newline='') as f:
        writer=csv.DictWriter(f,fieldnames=list(rows[0]),delimiter=';')
        writer.writeheader()
        writer.writerows(rows)

class TestPremiumSearch(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root=Path(tmp.name).resolve()
        self.index=root/'index';self.index.mkdir()
        self.source=root/'books';self.source.mkdir()
        sub=self.source/'Отчёты библиотеки';sub.mkdir()
        rows=[]
        for i in range(3):
            path=self.source/f'{i}.txt';path.write_text(str(i))
            rows.append(dict(status='saved',id=f'id{i}',title=f'כותרת {i}',author='מחבר',year='2000',local=path.name,
                sha256=store.digest(path.read_bytes()),source='https://example.com/source',note='Примечание'))
        self.rows=rows
        csvfile(self.source/'Каталог.csv',rows)
        self.db=store.connect(self.index);self.addCleanup(self.db.close)
        store.refresh(self.db,self.index,self.source/'Каталог.csv',root=self.source)
        with self.db:
            self.db.execute("UPDATE files SET status='ready'")
            self.db.execute('UPDATE docs SET active=1')
            for i,row in enumerate(rows):
                for n in range(125):
                    body='карандаш бумага' if n<120 else 'карандаш на бумаге'
                    store.append_page(self.db,row['sha256'],n,f'txt:{n+1}',None,body,0)
                store.append_page(self.db,row['sha256'],125,'txt:126',None,'карандаш бумага',1)
        csvfile(sub/'Мастер-реестр.csv',[
            dict(id='id0',title=rows[0]['title'],author=rows[0]['author'],year='2000',status='file',
                titleRu='Рукопись',topic='Литература',description='Описание документа',url='https://example.com/other'),
            dict(id='id1',title='не совпадает',author=rows[1]['author'],year='2000',status='file',
                titleRu='Неверный заголовок',topic='Литература',description='Неверно',url='https://example.com/other'),
            dict(id='id2',title=rows[2]['title'],author=rows[2]['author'],year='2000',status='online',
                titleRu='Не локально',topic='Литература',description='Неверно',url='https://example.com/other')])
        self.engine=Retrieval(self.index);self.addCleanup(self.engine.close)
        for _ in range(300):
            if self.engine.lex.ready:break
            time.sleep(.05)
        self.assertTrue(self.engine.lex.ready)

    def test_exact_pages_and_pagination(self):
        params=dict(query='"карандаш бумага"',field='text',mode='lexical')
        first=self.engine.query(self.db,params)
        self.assertEqual(first['total'],360)
        self.assertEqual(first['matchedDocuments'],3)
        self.assertEqual(first['lexicalTotal'],360)
        self.assertTrue(first['lexicalTotalExact'])
        self.assertEqual(first['countScope'],'exact')
        self.assertEqual(len(first['hits']),25)
        second=self.engine.query(self.db,dict(params,offset=25,limit=50))
        self.assertEqual(len(second['hits']),50)
        a={h['revision'] for h in first['hits']}
        b={h['revision'] for h in second['hits']}
        self.assertFalse(a&b)
        last=self.engine.query(self.db,dict(params,offset=350,limit=25))
        self.assertEqual(len(last['hits']),10)
        self.assertFalse(last['more'])

    def test_metadata_existing_snapshot(self):
        value=store.catalog_metadata(self.index,self.db)
        self.assertEqual(value[self.rows[0]['sha256']]['title_ru'],'Рукопись')
        self.assertEqual(value[self.rows[0]['sha256']]['description_ru'],'Описание документа')
        self.assertEqual(value[self.rows[1]['sha256']]['note_ru'],'Примечание')
        for row in self.rows[1:]:self.assertNotIn('title_ru',value[row['sha256']])
        hit=self.engine.query(self.db,dict(query='Рукопись',field='title'))['hits'][0]
        self.assertEqual(hit['metadata']['title_ru'],'Рукопись')
        self.assertEqual(hit['metadata']['format'],'txt')
        self.assertEqual(hit['metadata']['source_url'],'https://example.com/source')
        self.assertNotIn('local',hit['metadata'])
        self.assertNotIn('path',hit['metadata'])

    def test_non_exact_scope_has_no_global_total(self):
        result=self.engine.response('semantic',[dict(sha256='a')]*2,0,25,'semantic-shortlist')
        self.assertIsNone(result['total'])
        self.assertFalse(result['totalExact'])
        self.assertEqual(result['matchedPages'],2)
        self.assertEqual(result['matchedDocuments'],1)

if __name__=='__main__':unittest.main()
