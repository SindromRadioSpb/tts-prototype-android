import json, pathlib, subprocess, tempfile, threading, unittest, sys
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))
import asr_preflight as q

def load_synthetic_batch_adapter():
 # Exercise the checked-in adapter without importing any installed model/backend.
 import importlib.util
 from types import SimpleNamespace
 from unittest.mock import patch
 class WindowFixture:
  def transcribe(self, pcm): raise AssertionError("Must be mocked")
 tool = SimpleNamespace(RealBackend=object, RunLock=None, run_job=None,
                        APP_ROOT=pathlib.Path("synthetic-engine"),
                        save_json=lambda path, value: path.write_text(json.dumps(value), encoding="utf-8"))
 windows = SimpleNamespace(make_backend=lambda *_: WindowFixture)
 spec = importlib.util.spec_from_file_location("_synthetic_batch_adapter", pathlib.Path(q.__file__).with_name("batch_asr.py"))
 adapter = importlib.util.module_from_spec(spec)
 with patch.dict(sys.modules, {"asr_tool": tool, "windowed_backend": windows}), patch.object(sys, "path", list(sys.path)):
  spec.loader.exec_module(adapter)
 return adapter
def word(text,a,b,p=.98):
 return dict(word=text,start=a,end=b,probability=p)
def row(parts,a=None,b=None):
 return dict(text="".join(w["word"] for w in parts),start=parts[0]["start"] if a is None else a,end=parts[-1]["end"] if b is None else b,words=parts,avg_logprob=-.2)
def cues(*ls):
 return dict(state="ok",text="WEBVTT\nKind: captions\nLanguage: iw\n\n"+"\n\n".join(ls),sha256="fixture")
class Test(unittest.TestCase):
 def test_genuine_repeated_non_overlapping(self):
  rows=[row([word(" שלום",0,.8)]),row([word(" שלום",.96,1.7)])]
  v=cues("00:00:00.000 --> 00:00:01.900\n<00:00:00.120><c>שלום</c><00:00:01.200><c>שלום</c>")
  canon, r=q.run(rows,v,2,lambda *_:self.fail("unexpected local decode"),threading.Event(),lambda _:None)
  self.assertEqual(r['status'],'ready');self.assertEqual(canon,rows)
 def _observed(self,win,words):
  import copy
  absolute=row(words); local=copy.deepcopy(absolute)
  offset=9 if win==1 else 0
  for r in (local,*local["words"]):
   for k in ("start","end"):r[k]-=offset
  return dict(window_index=win,selected_by_vad=True,status="decoded",
              context_start_sample=offset*16000,context_end_sample=30*16000,
              absolute_offset_seconds=offset,model_segments_absolute=[absolute],model_segments_local=[local])
 def test_source_window_join_keeps_decoder_times_and_requires_two_windows_and_caption(self):
  r0=row([word(" עוד",13.0,13.5),word(" ביש",13.5,14.02)])
  r1=row([word(" מזל",13.98,14.5),word(" שלי",14.5,15.12)])
  exact=[word(" עוד",13.0,13.50),word(" ביש",13.5,14.01),word(" מזל",14.01,14.5),word(" שלי",14.5,15.12)]
  other=[word(" עוד",13.02,13.50),word(" ביש",13.5,14.0),word(" מזל",14.0,14.53),word(" שלי",14.53,15.16)]
  w=[self._observed(0,exact),self._observed(1,other)]
  v=cues("00:00:12.900 --> 00:00:15.900\n<00:00:13.150><c>עוד</c><00:00:13.660><c>ביש</c><00:00:14.400><c>מזל</c><00:00:14.960><c>שלי</c>")
  def analyze(win,vtt):
   return q.run([r0,r1],vtt,20,lambda *_:self.fail("no GPU"),threading.Event(),lambda _:None,max_targets=0,raw_windows=win)
  c,r=analyze(w,v)
  self.assertEqual(r["status"],"ready",r);self.assertEqual(len(c),1)
  self.assertEqual(c[0]["words"],exact);self.assertEqual(c[0]["word_provenance"][2]["raw_word"],exact[2])
  self.assertNotEqual(c[0]["words"][2]["start"],14.400)
  self.assertEqual(r["source_window_repairs"][0]["corroborating_windows"],[0,1])
  self.assertEqual(analyze(w[:1],v)[1]["status"],"review_required")
  w[1]["model_segments_local"][0]["words"][2]["start"]+=.02
  self.assertEqual(analyze(w,v)[1]["status"],"review_required")
  changed=cues("00:00:12.900 --> 00:00:15.900\n<00:00:13.150><c>עוד</c><00:00:13.660><c>ביש</c><00:00:14.400><c>שלום</c><00:00:14.960><c>שלי</c>")
  self.assertEqual(analyze(w,changed)[1]["status"],"review_required")
  split_at=v["text"].index("<00:00:14.400>")
  prefix,suffix=v["text"][:split_at],v["text"][split_at:]
  first=prefix.replace("\n<00:00:13.150>","\n&gt;&gt; <00:00:13.150>")
  for speaker_change in (
      first+"\n&gt;&gt; "+suffix,
      first+"\n<v second>"+suffix+"</v>",
      prefix+"\n\n00:00:14.030 --> 00:00:15.900\n&gt;&gt; "+suffix,
      prefix+"\n&gt;&gt; "+suffix,
  ):
   with self.subTest(speaker_change=speaker_change):
    c,p=analyze([self._observed(0,exact),self._observed(1,other)],dict(v,text=speaker_change))
    self.assertEqual(p["status"],"review_required")
    self.assertFalse(p["source_window_repairs"])
    self.assertEqual(c,[r0,r1])
  import copy
  conflict=copy.deepcopy(exact)
  conflict[2]["word"]=" \u05dc\u05e9\u05dc"
  accepted=[self._observed(0,exact),self._observed(1,other)]
  c,p=analyze(accepted+[self._observed(2,conflict)],v)
  self.assertEqual(p["status"],"review_required")
  self.assertFalse(p["source_window_repairs"])
  conflict[2]["probability"]=.4
  self.assertEqual(analyze(accepted+[self._observed(2,conflict)],v)[1]["status"],"ready")
  timing=copy.deepcopy(exact)
  timing[1]["end"]=14.30;timing[2]["start"]=14.30
  self.assertEqual(analyze(accepted+[self._observed(2,timing)],v)[1]["status"],"review_required")
 def test_jittered_duplicate_requires_same_observed_event_and_scoped_caption(self):
  keep=[word(" אה,",13.7,14.04),word(" השינה.",14.15,15.4)]
  other=[word(" אה,",13.7,14.02),word(" השינה.",14.60,15.4)]
  rows=[row(keep),row([other[1]])]
  v=cues("00:00:14.960 --> 00:00:16.000\n&gt;&gt; השינה.")
  w=[self._observed(0,keep),self._observed(1,other)]
  def check(rr,vtt,win):
   return q.run(rr,vtt,18,lambda *_:self.fail("no GPU"),threading.Event(),lambda _:None,max_targets=0,raw_windows=win)
  c,p=check(rows,v,w)
  self.assertEqual(p["status"],"ready",p);self.assertEqual(c,rows[:1])
  self.assertEqual(p["source_window_repairs"][0]["removed"],1)
  self.assertEqual(check(rows,v,w[:1])[1]["status"],"review_required")
  mismatch=cues("00:00:14.960 --> 00:00:16.000\n&gt;&gt; משהו אחר.")
  self.assertEqual(check(rows,mismatch,w)[1]["status"],"review_required")
  clean=[rows[0],row([word(" השינה.",15.62,16.3)])]
  c,p=check(clean,v,w);self.assertEqual(c,clean)
  self.assertFalse(p["source_window_repairs"])
 def test_overlap_repeated_holds(self):
  rows=[row([word(" רגע",1,2)]),row([word(" רגע",1.8,2.2)])]
  v=cues("00:00:00.000 --> 00:00:02.900\n<00:00:01.120><c>רגע</c>")
  _,r=q.run(rows,v,3,lambda *_:[],threading.Event(),lambda _:None)
  self.assertEqual(r["status"],"review_required")
  self.assertIn("stitch_duplicate_candidate",{x["code"] for x in r["issues"]})
 def test_rolling_anchors_not_cues(self):
  caption=cues("00:00:01.000 --> 00:00:15.000\nשלום<00:00:02.000><c>עולם</c><00:00:03.000><c>[מוזיקה]</c>","00:00:15.000 --> 00:00:20.000\nשלום עולם<00:00:02.000><c>עולם</c><00:00:16.000><c>עולם</c>")
  self.assertEqual(q.anchors(caption["text"]),[(2.0,"עולמ"),(16.0,"עולמ")])
 def test_two_local_decodes_add_original_times_only(self):
  rows=[row([word(" שלום",.5,1)]),row([word(" שלום",7,8)])]
  v=cues("00:00:03.150 --> 00:00:10.000\n<00:00:03.150><c>בוקר</c><00:00:03.550><c>טוב</c>")
  expected=row([word(' בוקר',3.10,3.42),word(' טוב',3.44,3.78)])
  seen=[]
  def f(a,b,beam):
   seen.append((a,b,beam));return [expected]
  c,r=q.run(rows,v,9,f,threading.Event(),lambda _:None)
  self.assertEqual(r['status'],'ready');self.assertEqual(len(seen),2)
  self.assertEqual(c[1],expected);self.assertNotEqual(c[1]['start'],3.150)
  c,r=q.run(rows,v,9,lambda *_:[],threading.Event(),lambda _:None)
  self.assertEqual(r['status'],'review_required');self.assertEqual(c,rows)
 def test_ambiguous_decodes_and_zero_duration(self):
  rows=[row([word(" שלום",.5,1)]),row([word(" שלום",7,8)])]
  v=cues("00:00:03.000 --> 00:00:09.000\n<00:00:03.050><c>בוקר</c><00:00:03.400><c>טוב</c>")
  def f(_,__,beam):
   return [row([word(' בוקר',3,3.35),word(' טוב',3.4,3.7 if beam==5 else 3.4)])]
  c,r=q.run(rows,v,9,f,threading.Event(),lambda _:None)
  self.assertEqual(r['status'],'review_required');self.assertEqual(c,rows)
 def test_network_refusal_no_retries_or_gpu(self):
  calls=[]
  def deny(args,**_):
   calls.append(args)
   return subprocess.CompletedProcess(args,1,"","HTTP Error 429")
  v=q.fetch("abcdefghijk",runner=deny)
  self.assertEqual(v["state"],"network_paused");self.assertEqual(len(calls),1)
  self.assertIn("--skip-download",calls[0]);self.assertNotIn("--cookies",calls[0])
  _,r=q.run([row([word(" כן",1,2)])],v,5,lambda *_:self.fail("GPU invoked"),threading.Event(),lambda _:None)
  self.assertEqual(r["status"],"review_required")
 def test_archive_requires_matching_technical_proof(self):
  with tempfile.TemporaryDirectory() as p:
   z=pathlib.Path(p)/"demo.zip";z.write_bytes(b"original")
   self.assertFalse(q.verified_archive(z))
   q.proof_path(z).write_text(json.dumps(dict(schema_version=q.VERSION,status="ready",archive_sha256=q.digest(z))),encoding="utf-8")
   self.assertTrue(q.verified_archive(z))
   z.write_bytes(b"new");self.assertFalse(q.verified_archive(z))
 def test_long_gap_only_attempts_targeted_cluster(self):
  rows=[row([word(" כן",1,2)]),row([word(" כן",102,103)])]
  v=cues("00:00:12.000 --> 00:01:21.000\n<00:00:12.100><c>בוקר</c><00:00:12.500><c>טוב</c><00:01:20.000><c>שלום</c><00:01:20.500><c>עולם</c>")
  seen=[]
  _,r=q.run(rows,v,110,lambda a,b,k:seen.append((a,b,k)) or [],threading.Event(),lambda _:None)
  self.assertEqual(r["status"],"review_required");self.assertTrue(seen)
  self.assertTrue(all(b-a<12 for a,b,_ in seen))
 def test_cancel_during_second_decode_discards_recovery(self):
  rows=[row([word(" שלום",.5,1)]),row([word(" שלום",7,8)])]
  v=cues("00:00:03.150 --> 00:00:10.000\n<00:00:03.150><c>בוקר</c><00:00:03.550><c>טוב</c>")
  stop=threading.Event()
  def f(a,b,beam):
   if beam==3:stop.set()
   return [row([word(' בוקר',3.10,3.42),word(' טוב',3.44,3.78)])]
  canon,r=q.run(rows,v,9,f,stop,lambda _:None)
  self.assertEqual(canon,rows);self.assertEqual(r['status'],'cancelled')
  self.assertFalse(r['recovered_issue_indices'])
 def test_malformed_words_are_line_only(self):
  rows=[dict(text='שלום',start=.5,end=1.5,words=[None])]
  v=cues("00:00:00.500 --> 00:00:01.600\n<00:00:00.850><c>שלום</c>")
  c,r=q.run(rows,v,2,lambda *_:[],threading.Event(),lambda _:None)
  self.assertEqual(c[0]['text'],'שלום');self.assertEqual(c[0]['words'],[])
  self.assertEqual(r['line_only_rows'],[0]);self.assertEqual(r['status'],'ready')
  self.assertEqual(rows[0]['words'],[None])
 def test_prior_cancel_spawns_nothing(self):
  eos=threading.Event();eos.set()
  self.assertEqual(q.fetch("abcdefghijk",stop=eos,runner=lambda *_:self.fail("unexpected start"))["state"],"cancelled")
 def test_duplicate_same_source_word_interval_only(self):
  rows=[row([word(" מה",1,1.25), word(" קרה",1.25,2)]),row([word(" קרה",1.25,2)])]
  v=cues("00:00:01.000 --> 00:00:02.500\n<00:00:01.150><c>מה</c><00:00:01.300><c>קרה</c>")
  c,r=q.run(rows,v,3,lambda *_:[],threading.Event(),lambda _:None)
  self.assertEqual(c,rows[:1]);self.assertEqual(r["status"],"ready");self.assertEqual(r["exact_duplicate_repairs"][0]["removed"],1)
 def test_lexical_repair_requires_double_local_match(self):
  rows=[row([word(" יש",.5,.8),word(" שעיר",.9,1.15),word(" כאן",1.3,1.6)])]
  v=cues("00:00:00.500 --> 00:00:02.000\n<00:00:00.680><c>יש</c><00:00:00.980><c>סיר</c><00:00:01.410><c>כאן</c>")
  corrected=row([word(" יש",.5,.8),word(" סיר",.91,1.16),word(" כאן",1.3,1.6)])
  c,r=q.run(rows,v,2,lambda *_:[corrected],threading.Event(),lambda _:None)
  self.assertEqual(c[0]["text"],corrected["text"])
  self.assertEqual(c[0]["words"][1]["start"],.91)
  self.assertEqual(rows[0]["text"]," יש שעיר כאן")
 def test_malformed_word_values_line_only(self):
  v=cues("00:00:00.500 --> 00:00:01.600\n<00:00:00.850><c>שלום</c>")
  for w in [dict(word=None,start=.51,end=.77),dict(word="",start=.51,end=.77),dict(word="שלום",start=float("nan"),end=.77)]:
   rows=[dict(text='שלום',start=.5,end=1.5,words=[w])]
   c,r=q.run(rows,v,2,lambda *_:[],threading.Event(),lambda _:None)
   self.assertEqual(c[0]["words"],[]);self.assertEqual(r["line_only_rows"],[0])
 def test_late_cancel_after_technical_complete_refuses_proof(self):
  batch_asr=load_synthetic_batch_adapter()
  from unittest.mock import patch
  with tempfile.TemporaryDirectory() as d:
   d=pathlib.Path(d);archive=d/"abcdefghijk_ASR.zip";archive.write_bytes(b"engine-completed")
   (d/"review.json").write_text(json.dumps({"gap_retry":{"attempts":[],"recovered_words":0}}),encoding="utf-8")
   (d/"abcdefghijk.m4a").write_bytes(b"original audio fixture")
   stopped=threading.Event()
   class Lock:
    def __init__(self,root):self.file=object()
    def __enter__(self): return self
    def __exit__(self,*_):pass
   class Warm:
    model=None
    def release(self):pass
   def return_completed(source,backend_factory,announce):
    b=backend_factory(); b.preflight_original=[dict(text="שלום")]
    b.preflight_result={"schema_version":q.VERSION,"status":"ready","unresolved_issue_indices":[],"issues":[]}
    stopped.set()
    return dict(completed=True,archive=archive,job_dir=d,
                manifest={"timings":{},"audio":{"sha256":q.digest(source)},"model":{},"words":1})
   with patch.object(batch_asr.tool,"RunLock",Lock),patch.object(batch_asr,"WarmBackend",Warm),patch.object(batch_asr.tool,"run_job",return_completed):
    with batch_asr.gpu_batch(stopped,lambda _:None) as recognize:
     out=recognize(d/"abcdefghijk.m4a",dict(state="missing"))
   self.assertEqual(out["preflight_status"],"cancelled")
   self.assertEqual(archive.read_bytes(),b"engine-completed")
   self.assertFalse(q.proof_path(archive).exists())
   self.assertFalse(q.verified_archive(archive))
 def test_fresh_batch_serializes_numpy_decoder_evidence_and_fails_closed_on_unknown(self):
  try:import numpy as np
  except ImportError:self.skipTest("NumPy only required in actual ASR runtime")
  batch_asr=load_synthetic_batch_adapter()
  from unittest.mock import patch
  with tempfile.TemporaryDirectory() as d:
   d=pathlib.Path(d);source=d/"abcdefghijk.m4a";source.write_bytes(b"cache audio")
   archive=d/"abcdefghijk_ASR.zip";archive.write_bytes(b"engine validated ZIP")
   (d/"review.json").write_text(json.dumps({"gap_retry":{"attempts":[],"recovered_words":0}}),encoding="utf-8")
   class Lock:
    def __init__(self,root):self.file=object()
    def __enter__(self):return self
    def __exit__(self,*_):pass
   class Warm:
    model=None
    def release(self):pass
   answer={"decoder_bool":np.bool_(False),"count":np.int64(4),"prob":np.float32(.875)}
   with self.assertRaises(TypeError):json.dumps(answer)
   results=[answer,{"unknown":object()},{"bad_float":float("nan")}]
   def run_job(source,backend_factory,announce):
    b=backend_factory(); b.preflight_original=[dict(text="known")]
    b.preflight_result={"schema_version":q.VERSION,"status":"ready","unresolved_issue_indices":[],"issues":[],
                        "two_pass_attempts":[{"passes":[{"rows":[results.pop(0)]}]}]}
    return dict(completed=True,archive=archive,job_dir=d,manifest={"timings":{},"audio":{"sha256":q.digest(source)},"model":{},"words":1})
   with patch.object(batch_asr.tool,"RunLock",Lock),patch.object(batch_asr,"WarmBackend",Warm),patch.object(batch_asr.tool,"run_job",run_job):
    with batch_asr.gpu_batch(threading.Event(),lambda _:None) as recognize:
     out=recognize(source,dict(state="missing"))
     self.assertEqual(out["preflight_status"],"ready"); self.assertTrue(q.verified_archive(archive))
     raw=json.loads(q.proof_path(archive).read_text(encoding="utf-8"))
     self.assertEqual(raw["two_pass_attempts"][0]["passes"][0]["rows"][0],{"decoder_bool":False,"count":4,"prob":.875})
     q.proof_path(archive).unlink()
     for _ in range(2):
      with self.assertRaisesRegex(RuntimeError,"source ZIP retained, transfer blocked"):recognize(source,dict(state="missing"))
      self.assertFalse(q.verified_archive(archive));self.assertFalse(q.proof_path(archive).exists())
      self.assertFalse(list(d.glob("*.pending")))
      self.assertEqual(archive.read_bytes(),b"engine validated ZIP")
 def test_late_cancel_immediately_after_atomic_proof_commit_revokes(self):
  with tempfile.TemporaryDirectory() as d:
   z=pathlib.Path(d)/"job.zip";z.write_bytes(b"verified-base")
   class StopOnThirdCheck:
    i=0
    def is_set(self):
     self.i+=1
     return self.i>=3
   r=dict(schema_version=q.VERSION,status="ready",archive_sha256=q.digest(z))
   self.assertFalse(q.commit_proof(z,r,StopOnThirdCheck()))
   self.assertFalse(q.verified_archive(z));self.assertFalse(q.proof_path(z).exists())
   self.assertEqual(z.read_bytes(),b"verified-base")
 def test_anchored_leading_negation_is_hard_hold_not_automatic_edit(self):
  source=row([word(" מוכר",1.1,1.32),word(" את",1.4,1.58),word(" הבית",1.7,2.02)],.5,2.5)
  v=cues("00:00:00.500 --> 00:00:02.500\n<00:00:00.800><c>לא</c><00:00:01.100><c>מוכר</c><00:00:01.400><c>את</c><00:00:01.700><c>הבית</c>")
  c,r=q.run([source],v,3,lambda *_:[],threading.Event(),lambda _:None)
  hits=[x for x in r["issues"] if x["code"]=="anchored_edge_negation_disagreement"]
  self.assertEqual([x["edge"] for x in hits],["leading"])
  self.assertEqual(r["status"],"review_required")
  self.assertEqual(c,[source])
 def test_anchor_in_blank_prior_cue_or_other_speaker_not_merged(self):
  source=row([word(" מוכר",1.1,1.32),word(" את",1.4,1.58),word(" הבית",1.7,2.02)],.5,2.5)
  positive="<00:00:01.100><c>מוכר</c><00:00:01.400><c>את</c><00:00:01.700><c>הבית</c>"
  variants=[
    cues("00:00:00.000 --> 00:00:01.000\n<00:00:00.800><c>לא</c>","00:00:01.000 --> 00:00:02.500\n"+positive),
    cues("00:00:00.500 --> 00:00:02.500\n<00:00:00.800><c>לא</c>"+positive.replace("><c>מוכר","><c>&gt;&gt; מוכר",1)),
    cues("00:00:00.000 --> 00:00:02.500\n<00:00:00.400><c>לא</c>"+positive)]
  for v in variants:
   c,r=q.run([source],v,3,lambda *_:[],threading.Event(),lambda _:None)
   self.assertEqual(r["status"],"ready");self.assertEqual(c,[source])
 def test_complete_anchored_vtt_can_flag_source_only_tail(self):
  source=row([word(" מוכר",1.1,1.32),word(" לך",1.4,1.58),word(" לא",1.7,2.02)],.5,2.5)
  v=cues("00:00:00.500 --> 00:00:02.500\n<00:00:01.100><c>מוכר</c><00:00:01.400><c>לך</c>")
  c,r=q.run([source],v,3,lambda *_:[],threading.Event(),lambda _:None)
  hit=next(x for x in r["issues"] if x["code"]=="anchored_edge_negation_disagreement")
  self.assertEqual((hit["edge"],hit["negative_source"]),("trailing","source_only"))
  self.assertEqual(r["status"],"review_required");self.assertEqual(c,[source])
 def test_rolling_unclocked_negation_preserves_two_occurrences(self):
  source=row([word(" לא,",163.20,163.80),word(" אנחנו",163.92,164.32),
              word(" לא",164.32,164.56),word(" באנו",164.56,164.88)])
  continuation=row([word(" להסתכל.",164.88,165.58)])
  steps=[
   "00:02:40.680 --> 00:02:44.309\nמופרע<00:02:42.360><c> ולהסתכל</c><00:02:43.239><c> לא</c><00:02:44.000><c> אנחנו</c>",
   "00:02:44.309 --> 00:02:44.319\nמופרע ולהסתכל לא אנחנו",
   "\n00:02:44.319 --> 00:02:48.509\nמופרע ולהסתכל לא אנחנו\nלא<00:02:44.519><c> באנו</c><00:02:44.920><c> להסתכל</c>"]
  v=cues(*steps)
  self.assertEqual(list(q._rolling_negation_hints(v["text"])),[("לא",164.319,164.519,"אנחנו","באנו")])
  self.assertNotIn((164.319,"לא"),q.anchors(v["text"]))
  def hard_neg(v):
   return [x for x in q.analyze([source,continuation],v,166) if not x.get("advisory")
           and 0 in x["rows"] and x["code"]=="caption_lexical_candidate"]
  self.assertEqual(hard_neg(v),[])
  self.assertTrue(any(x["code"]=="caption_rolling_negation_preserved" and x["advisory"]
                      for x in q.analyze([source,continuation],v,166)))
  for modified in (steps[-1].replace("\nלא<","\n&gt;&gt; לא<"),steps[-1].replace("מופרע ולהסתכל לא אנחנו\n",""),
                   steps[-1].replace("\nלא<","\nכן<")):
   self.assertEqual(list(q._rolling_negation_hints(cues(*steps[:-1],modified)["text"])),[])
   self.assertTrue(hard_neg(cues(*steps[:-1],modified)))
  for n,old,new in [
   (2,"<c> באנו","<c> &gt;&gt; באנו"),    # fresh inline payload
   (2,"\nמופרע","\n&gt;&gt; מופרע"),   # echoed payload
   (1,"\nמופרע","\n&gt;&gt; מופרע"),   # display-only bridge
   (0,"<c> אנחנו","<c> &gt;&gt; אנחנו"), # preceding payload
   (2,"<c> באנו","<v Other><c> באנו"),   # semantic WebVTT tag
   (2,"<c> באנו","<c> &#62;&#62; באנו"), # numeric entity
  ]:
   invalid=steps.copy();invalid[n]=invalid[n].replace(old,new,1)
   self.assertEqual(list(q._rolling_negation_hints(cues(*invalid)["text"])),[],(n,new))
 def test_long_rolling_negative_exact_native_bridge_and_actual_words(self):
  # Minimal T4Ug1Us4VbU real shape: native cue starts 146.280;
  # the first clock 147.040 is inside חצופים, not the end of לא.
  # A standalone bidi token before לעולם is part of the raw decoder row.
  source=row([word(" \u202Bאולי",143.52,143.90),word(" כדאי",143.90,144.30),
              word(" לקרוא",144.30,144.64),word(" למר",144.64,144.86),
              word(" כיפרד",144.86,145.26),word(" ים.",145.26,145.50),
              word(" \u202B",145.54,145.82),word("-לעולם",145.82,146.36),
              word(" לא!",146.36,146.50),word(" \u202Bחצופים!",146.70,147.46),
              word(" מה",147.56,148.22),word(" עשיתי,",148.22,148.74),
              word(" נו?!",148.74,149.34)])
  steps=[
   "00:02:22.480 --> 00:02:26.270 align:start position:100%\n \nפעמים<00:02:23.480><c> אולי</c><00:02:23.920><c> כדאי</c><00:02:24.280><c> לקרוא</c><00:02:24.599><c> למרקי</c><00:02:25.040><c> פודם</c><00:02:25.840><c> לעולם</c>",
   "00:02:26.270 --> 00:02:26.280 align:start position:100%\nפעמים אולי כדאי לקרוא למרקי פודם לעולם\n ",
   "00:02:26.280 --> 00:02:30.509 align:start position:100%\nפעמים אולי כדאי לקרוא למרקי פודם לעולם\nלא<00:02:27.040><c> חצופים</c><00:02:28.040><c> מה</c><00:02:28.239><c> עשיתי</c><00:02:28.879><c> נו</c>"]
  v=cues(*steps)
  hint=("לא",146.280,147.040,"לעולמ","חצופימ",145.840)
  self.assertEqual(list(q._rolling_negation_hints(v["text"])),[hint])
  self.assertNotIn((146.280,"לא"),q.anchors(v["text"]))
  def check(r,v):
   return q.run([r],v,151,lambda *_:[],threading.Event(),lambda _:None,max_targets=0)
  canon,proof=check(source,v)
  self.assertEqual(canon,[source])
  self.assertTrue(any(x["code"]=="caption_rolling_negation_preserved" and x["source_word_index"]==7
                      for x in proof["issues"]))
  self.assertFalse(any(x["code"]=="caption_lexical_candidate" and not x.get("advisory") for x in proof["issues"]))
  def hard(r,v):
   _,p=check(r,v)
   self.assertFalse(any(x["code"]=="caption_rolling_negation_preserved" for x in p["issues"]))
   self.assertTrue(any(x["code"]=="caption_lexical_candidate" and not x.get("advisory") for x in p["issues"]))
  for pos,old,new in [
   (2,"\nלא<","\n<"),                   # prefix really missing
   (2,"\nלא<","\nכן<"),                 # prefix polarity changed
   (2,"פעמים אולי כדאי לקרוא למרקי פודם לעולם\n",""), # no exact echo
   (1,"פעמים אולי","אולי"),              # mismatched bridge
   (0,"00:02:25.840","00:02:25.700"),    # left anchor outside actual word
   (2,"00:02:27.040","00:02:27.500"),    # right anchor outside actual word
   (2,"\nלא<","\n&gt;&gt; לא<"),        # speaker conflict
   (2,"<c> חצופים","<v Other><c> חצופים"),
   (1,"פעמים אולי","&gt;&gt; פעמים אולי"),
   (0,"<c> לעולם","<c> [מוזיקה] לעולם"),
  ]:
   changed=steps.copy();changed[pos]=changed[pos].replace(old,new,1)
   hard(source,cues(*changed))
  hard(source,cues(steps[0],steps[2]))    # no 10ms bridge
  import copy
  invalid=copy.deepcopy(source)
  invalid["words"][6]["word"]=" -";invalid["text"]="".join(w["word"] for w in invalid["words"])
  hard(invalid,v)                        # not a standalone bidi marker
  invalid=copy.deepcopy(source)
  invalid["words"][8]["word"]=" אל";invalid["text"]="".join(w["word"] for w in invalid["words"])
  hard(invalid,v)                        # changed source negative
  invalid=copy.deepcopy(source)
  invalid["words"][8]["start"]=146.53;invalid["words"][8]["end"]=146.69
  hard(invalid,v)                        # disjoint source interval
  self.assertFalse(q._confirms_source_negation(source,7,"לא",[hint,hint]))
  repeated=copy.deepcopy(source)
  repeated["words"]+= [word(" לעולם",149.34,149.50),word(" לא",149.50,149.60),word(" חצופים",149.60,149.90)]
  repeated["end"]=149.90;repeated["text"]="".join(w["word"] for w in repeated["words"])
  self.assertFalse(q._confirms_source_negation(repeated,7,"לא",[hint]))
  invalid=copy.deepcopy(source);del invalid["words"][8];invalid["text"]="".join(w["word"] for w in invalid["words"])
  anchored=steps.copy();anchored[2]=anchored[2].replace("\nלא<","\n<00:02:26.360><c>לא</c><",1)
  hard(invalid,cues(*anchored))           # genuinely missing anchored negative
 def test_exact_multiword_window_tail_requires_review_only_when_uncovered(self):
  prefix=[word(" תודה",57.38,58.54,.18),word(" רבה",58.54,59.70,.92),word(" לך,",59.70,59.74,.46)]
  tail=[word(" אדוני",59.74,62.24,.60),word(" היושב",62.24,62.74,.71),word("-ראש.",62.74,63.32,.79)]
  source=row(prefix);source.update(source_window_index=0,source_model_segment_index=0)
  w=self._observed(0,prefix+tail);w["context_end_sample"]=64*16000
  other=row([word(" חובבנים.",64.08,64.98)])
  v=cues("00:01:04.199 --> 00:01:08.350\nחובבנים<00:01:05.199><c> היי</c>")
  def check(rows):
   return q.run(rows,v,66,lambda *_:[],threading.Event(),lambda _:None,raw_windows=[w])
  canonical,proof=check([source,other])
  hits=[x for x in proof["issues"] if x["code"]=="source_tail_uncovered"]
  self.assertEqual([(x["start"],x["end"],x["source_words"]) for x in hits],[(59.74,63.32,[w["word"] for w in tail])])
  self.assertEqual(proof["status"],"review_required")
  self.assertEqual(canonical,[source,other])
  for covered in ([source,row(tail),other],[source,row(tail[:1]),row(tail[1:]),other]):
   _,proof=check(covered)
   self.assertFalse(any(x["code"]=="source_tail_uncovered" for x in proof["issues"]))
  _,proof=check([source,row([word(" שלום",59.74,62.24)]),row(tail[1:]),other])
  self.assertTrue(any(x["code"]=="source_tail_uncovered" for x in proof["issues"]))
  changed=row(prefix);changed.update(source_window_index=0,source_model_segment_index=1)
  _,proof=check([changed,other])
  self.assertFalse(any(x["code"]=="source_tail_uncovered" for x in proof["issues"]))
 def test_exact_shared_engine_path_embeds_ready_evidence_without_exporting_vtt_bytes(self):
  batch_asr=load_synthetic_batch_adapter()
  from unittest.mock import patch
  with tempfile.TemporaryDirectory() as d:
   folder=pathlib.Path(d);(folder/"raw").mkdir()
   (folder/"raw"/"windows.jsonl").write_text("",encoding="utf-8")
   (folder/"review.json").write_text(json.dumps({"gap_retry":{"attempts":[],"recovered_words":0}}),encoding="utf-8")
   rows=[row([word(" שלום",.10,.70)])]
   status={"schema_version":q.VERSION,"status":"ready","unresolved_issue_indices":[],"issues":[]}
   backend=batch_asr.WarmBackend.__new__(batch_asr.WarmBackend);backend.job=folder;backend.event=lambda _:None
   backend.preflight_stop=threading.Event();backend.preflight_source_sha="a"*64
   backend.preflight_vtt={"state":"ok","language":"iw-orig","sha256":"b"*64,"url":"https://www.youtube.com/watch?v=abcdefghijk","_raw":b"external VTT bytes"}
   with patch.dict(sys.modules, {"numpy": object()}), patch.object(batch_asr.Windowed,"transcribe",lambda this,pcm:(iter(rows),{})), patch.object(q,"run",return_value=(rows,status)):
    stream,_=backend.transcribe([0]*16000);self.assertEqual(list(stream),rows)
   review=json.loads((folder/"review.json").read_text(encoding="utf-8"))
   proof=review["preflight_v1"];self.assertEqual(proof["source_audio_sha256"],"a"*64)
   self.assertEqual(proof["caption_sha256"],"b"*64);self.assertEqual(proof["unresolved_issue_indices"],[])
   self.assertEqual(proof["canonical_rows"],1);self.assertFalse(proof["human_audio_verified"])
   self.assertNotIn("external VTT bytes",json.dumps(review))
if __name__=="__main__":unittest.main()
