"""Isolated local adapter exercise. Optional explicit private data path is strictly read-only."""
import argparse,contextlib,json,os,re,sys,tempfile,threading,time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools/knowledge-local'))
from bridge import Library, Bridge, Access, PORT
from catalog_db import connect, refresh, digest, atom, append_page
from build import store,extract,status

args=argparse.ArgumentParser()
args.add_argument('origin')
args.add_argument('--live',action='store_true')
a=args.parse_args()
if not re.fullmatch(r'http://127\.0\.0\.1:[0-9]{4,5}',a.origin):sys.exit(2)

with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp).resolve()
    if a.live:
        data=Path(os.environ['LP_TEST_PROFILE'])
        catalog=Path(os.environ['LP_TEST_CATALOG'])
        model=Path(os.environ['LP_TEST_MODEL'])
        interpreter=Path(os.environ['LP_TEST_PYTHON'])
    else:
        model=interpreter=None
        data=root/'index'
        data.mkdir()
        catalog=root/'catalog.csv'
        text=('שורה אחת\nתעשיית הנייר בישראל\nשורה שלישית\n'+'ספר ספר ספר\n'*300+
              'פתחתי סֵפֶר חדש.\nהוא סַפָּר מנוסה.').encode('utf8')
        (root/'test.txt').write_bytes(text)
        rows=['status;id;local;sha256;title;author','saved;abc;test.txt;'+digest(text)+';Example;Writer']
        # Unique tiny documents for real exact local pagination/reload tests.
        for n in range(60):
            name=f'reload-{n:02}.txt';body=f'Synthetic reload fixture document number {n:02}'.encode('utf8')
            (root/name).write_bytes(body);rows.append(f'saved;reload{n};{name};{digest(body)};Reload Fixture {n:02};Synthetic')
        catalog.write_text('\n'.join(rows)+'\n',encoding='utf8')
        with contextlib.closing(connect(data)) as db:
            for path,sha,row in refresh(db,data,catalog):
                task=(root,path,sha,False)
                store(db,task,extract(task))
            status(db,data,'ready',time.monotonic(),1)
    class ReadOnly(Library):
        def operate(self,action,data):
            if a.live and action not in ('status','search','original','page'):raise PermissionError()
            return super().operate(action,data)
    lib=ReadOnly(data,catalog,model,interpreter)
    lib.access=Access(root)
    server=Bridge(lib,port=0,origin=a.origin)
    if server.server_port == PORT:
        server.server_close()
        raise RuntimeError('reserved-client-port')
    try:
        for i in range(480):
            if lib.engine.lex.ready and (not a.live or lib.engine.neural.ready):break
            time.sleep(.25)
        if not lib.engine.lex.ready or a.live and not lib.engine.neural.ready:raise RuntimeError('offline-unavailable')
        print(json.dumps({'fixture':lib.access.code,'port':server.server_port}),flush=True)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        sys.stdin.buffer.readline()
    finally:
        server.shutdown()
        server.server_close()
