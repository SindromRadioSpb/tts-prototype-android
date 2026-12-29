"""Conservative Hebrew text-layer QC. Never modify a source or its initial evidence."""
from pathlib import Path
import argparse
from contextlib import closing
import time
from catalog_db import append_page, atom, connect, confirmed
from neural_audit import BAD, GLYPH, classify
from neural_repair import candidate

def reason(body):
    flags,_=classify(body)
    if 'mixed' in flags:return None
    for key in ('reverse','fragmented','joined','encodingRisk'):
        if key in flags:return key
    if 'badGlyphs' in flags:
        bad=len(BAD.findall(body))+len(GLYPH.findall(body))
        letters=sum(c.isalpha() for c in GLYPH.sub('',body))
        if bad>letters*.35 or letters<10:return 'damaged'
    return None

def inspect_layer(page,body,flag):
    if flag not in ('reverse','fragmented'):return None
    return candidate(page,body)

def review(folder,catalog):
    """One-time repair pass for pre-QC profiles. Re-open only suspected errors."""
    import fitz
    from build import priority
    priority()
    fitz.TOOLS.mupdf_display_errors(False)
    fitz.TOOLS.mupdf_display_warnings(False)
    root=catalog.resolve(strict=True).parent
    with closing(connect(folder)) as db:
        db.execute('CREATE TABLE IF NOT EXISTS layout_review(pid INTEGER PRIMARY KEY,reason TEXT,new_pid INTEGER,at REAL)')
        db.commit()
        upto=db.execute('SELECT MAX(pid) FROM pages').fetchone()[0] or 0
        stats={'checked':0,'corrected':0,'ocr':0,'unavailable':0,'through':upto}
        state=folder/'layout-status.json'
        prior=0
        while prior<upto:
            if (folder/'paused').exists():time.sleep(3);continue
            rows=db.execute("""SELECT p.pid,p.body,p.sha,p.n,p.anchor,p.printed FROM pages p JOIN docs d ON d.sha=p.sha
              WHERE p.pid>? AND p.pid<=? AND d.active=1 AND p.active=1 AND p.needs_ocr=0 AND p.ocr=0
                AND p.original_layer IS NULL AND d.format='pdf' ORDER BY p.pid LIMIT 3000""",(prior,upto)).fetchall()
            if not rows:break
            prior=rows[-1]['pid']
            problems={}
            for p in rows:
                flag=reason(p['body'])
                if flag:problems.setdefault(p['sha'],[]).append((p,flag))
            for sha,items in problems.items():
                file=db.execute("SELECT path FROM files WHERE sha=? AND status='ready' AND active=1 LIMIT 1",(sha,)).fetchone()
                if not file:continue
                try:
                    data,_=confirmed(root,file[0],sha)
                    pdf=fitz.open(stream=data,filetype='pdf')
                except (OSError,ValueError,RuntimeError):
                    stats['unavailable']+=len(items);continue
                with pdf:
                    for p,flag in items:
                        try:
                            page=pdf[p['n']]
                            if page.get_text('text',sort=False)!=p['body']:
                                stats['unavailable']+=1;continue
                            fixed=inspect_layer(page,p['body'],flag)
                        except (ValueError,RuntimeError,IndexError):
                            stats['unavailable']+=1;continue
                        with db:
                            if db.execute('UPDATE pages SET active=0 WHERE pid=? AND active=1',(p['pid'],)).rowcount!=1:continue
                            new=append_page(db,sha,p['n'],p['anchor'],p['printed'],fixed or p['body'],
                                            int(not fixed),original=p['body'])
                            db.execute('INSERT INTO layout_review VALUES(?,?,?,?)',(p['pid'],flag,new,time.time()))
                            stats['corrected' if fixed else 'ocr']+=1
            stats['checked']+=len(rows)
            atom(state,{**stats,'last':prior,'state':'running'})
        atom(state,{**stats,'last':prior,'state':'complete'})
        print(stats)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--data',type=Path,required=True)
    parser.add_argument('--catalog',type=Path,required=True)
    args=parser.parse_args()
    review(args.data,args.catalog)
