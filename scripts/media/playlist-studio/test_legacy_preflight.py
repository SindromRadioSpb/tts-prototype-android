import json,pathlib,tempfile,threading,unittest,zipfile,hashlib
from unittest.mock import patch
import legacy_preflight as q
from asr_preflight import digest,verified_archive
VID="abcdefghijk"
def word(t,a,b,p=.98):return dict(word=t,start=a,end=b,probability=p)
def row(*w):return dict(id=1,text=''.join(x["word"] for x in w),start=w[0]["start"],end=w[-1]["end"],words=list(w),avg_logprob=-.2)
def j(data):return json.dumps(data,ensure_ascii=False).encode('utf8')
def legacy(p,source,rows):
 windows=dict(window_index=0,core_start=0,core_end=6,status="decoded",model_segments_absolute=[])
 by={"raw/segments.json":j(dict(schema_version=1,segments=rows,transcription_info={})),
     "raw/segments.jsonl":b"\n".join(j(r) for r in rows), "qc.json":b"{}", "review.json":j({"gap_retry":{"attempts":[],"recovered_words":0}}),
     "raw/windows.jsonl":j(windows), "transcript.srt":b"legacy", "transcript.vtt":b"legacy","transcript.txt":b"legacy"}
 m=dict(schema_version=1,status='completed',completed=True,generator_exhausted=True,processing_profile='windowed-review',
        archive_name=p.name, files={k:dict(bytes=len(x),sha256=hashlib.sha256(x).hexdigest()) for k,x in by.items()},
        audio=dict(bytes=source.stat().st_size,sha256=digest(source)),pcm=dict(duration_seconds=6),
        model=dict(id=q.tool.MODEL_ID,commit=q.tool.REVISION,model_bin_sha256=q.tool.MODEL_SHA,asset_sha256=q.tool.MODEL_ASSET_PINS))
 with zipfile.ZipFile(p,'x') as z:
  z.writestr('manifest.json',j(m))
  for k,x in by.items():z.writestr(k,x)
def cap(body):
 b=("WEBVTT\nKind: captions\nLanguage: iw\n\n"+body).encode("utf-8")
 return dict(state="ok",language="iw-orig",url="https://www.youtube.com/watch?v="+VID,_raw=b,text=b.decode("utf-8"),sha256=hashlib.sha256(b).hexdigest())
class Review(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory()
  self.addCleanup(self.tmp.cleanup)
  self.root=pathlib.Path(self.tmp.name);self.src=self.root/(VID+'.m4a');self.src.write_bytes(b'audio-fixture')
  self.old=self.root/(VID+'_ASR.zip')
  self.rows=[row(word(" שלום",1,2)),row(word(" עולם",4,5))]
  legacy(self.old,self.src,self.rows)
  self.sha=digest(self.old)
  self.stop=threading.Event()
 def run_legacy(self,v=None,**params):
  v=v or cap("00:00:01.000 --> 00:00:06.000\n<00:00:01.100><c>שלום</c><00:00:04.360><c>עולם</c>")
  kw=dict(source_sha256=self.sha,stop=self.stop,notify=lambda *_:None,
          _pcm_reader=lambda *_:range(96000),_caption_reader=lambda _:v,
          _diagnostics_dir=self.root/"local-evidence")
  kw.update(params)
  with patch.object(q.tool,"run_job",side_effect=AssertionError("full ASR is prohibited")):
   return q.review_legacy(self.old,self.src,VID,**kw)
 def test_new_ready_zip_parent_unmodified(self):
  out=self.run_legacy(target_decode=lambda *_:self.fail("unexpected retry"))
  self.assertEqual(out["status"],"ready",out)
  new=self.root/out["zip"]
  self.assertNotEqual(new,self.old);self.assertEqual(digest(self.old),self.sha)
  self.assertTrue(verified_archive(new))
  with zipfile.ZipFile(new) as z, zipfile.ZipFile(self.old) as original:
   m=json.loads(z.read("manifest.json"))
   self.assertEqual(m["legacy_preflight"]["parent_sha256"],self.sha)
   self.assertEqual(z.read("raw/windows.jsonl"),original.read("raw/windows.jsonl"))
   self.assertEqual(json.loads(z.read("review.json"))["preflight_v1"]["status"],"ready")
 def test_tamper_audio_or_pin_rejected_before_caption(self):
  self.src.write_bytes(b'tampered-audio')
  r=self.run_legacy(_caption_reader=lambda _:self.fail("network before SHA checks"))
  self.assertEqual(r["status"],"review_required");self.assertEqual(digest(self.old),self.sha)
  r=self.run_legacy(source_sha256="a"*64,_caption_reader=lambda _:self.fail("network before SHA checks"))
  self.assertEqual(r["status"],"review_required")
 def test_disputed_gap_holds_without_derived_archive(self):
  v=cap("00:00:01.000 --> 00:00:06.000\n<00:00:02.400><c>בוקר</c><00:00:03.000><c>טוב</c>")
  seen=[]
  r=self.run_legacy(v,target_decode=lambda a,b,k:seen.append((a,b,k)) or [])
  self.assertEqual(r["status"],"review_required");self.assertEqual(digest(self.old),self.sha)
  self.assertTrue(seen);self.assertTrue(all(b-a<12 for a,b,k in seen))
  self.assertEqual(list(self.root.glob("*.zip")),[self.old])
 def test_held_ab_evidence_is_atomic_local_and_does_not_leak_auxiliary_fields(self):
  v=cap("00:00:01.000 --> 00:00:06.000\n<00:00:02.400><c>בוקר</c><00:00:03.000><c>טוב</c>")
  def decode(a,b,beam):
   w=row(word(" בוקר",2.35,2.70),word(" טוב" if beam==5 else " רע",2.75,3.30))
   return [dict(w,_preflight_origin={"sample_start":int(a*16000),"sample_end":int(b*16000),
              "segment_index":0,"secret":"never-copy-me"},private_attachment="never-copy-me")]
  r=self.run_legacy(v,target_decode=decode)
  self.assertEqual(r["status"],"review_required",r);self.assertEqual(r["diagnostic_status"],"saved_local")
  reports=list((self.root/"local-evidence").glob("*"))
  self.assertEqual(len(reports),1);self.assertEqual(reports[0].stem,r["diagnostic_id"])
  txt=reports[0].read_text(encoding="utf-8"); report=json.loads(txt)
  self.assertNotIn("never-copy-me",txt);self.assertNotIn(str(self.root),txt)
  self.assertEqual(report["source_archive_sha256"],self.sha)
  self.assertFalse(report["human_audio_verified"]);self.assertTrue(report["local_only"])
  self.assertEqual(report["caption"]["sha256"],v["sha256"])
  issue=next(x for x in report["issues"] if x["code"]=="uncovered_caption_speech_candidate")
  self.assertEqual(issue["decision"],"unresolved")
  attempt=report["targeted_attempts"][issue["attempt_ids"][0]]
  self.assertEqual(attempt["decision"],"decoder_lexical_disagreement")
  self.assertEqual([x["rows"][0]["text"].strip() for x in attempt["passes"]],["בוקר טוב","בוקר רע"])
  self.assertEqual([x["rows"][0]["words"][1]["end"] for x in attempt["passes"]],[3.30,3.30])
  self.assertEqual(digest(self.old),self.sha);self.assertEqual(list(self.root.glob("*.zip")),[self.old])
 def test_held_diagnostics_failure_does_not_create_ready_archive(self):
  f=self.root/"file-not-dir";f.write_text("untouched",encoding="utf-8")
  v=cap("00:00:01.000 --> 00:00:06.000\n<00:00:02.400><c>בוקר</c><00:00:03.000><c>טוב</c>")
  r=self.run_legacy(v,target_decode=lambda *_:[],_diagnostics_dir=f)
  self.assertEqual(r["status"],"review_required");self.assertEqual(r["diagnostic_status"],"not_saved")
  self.assertNotIn("diagnostic_id",r);self.assertEqual(f.read_text(encoding="utf-8"),"untouched")
  self.assertEqual(list(self.root.glob("*.zip")),[self.old])
 def test_cancel_after_file_rename_reverts_only_new(self):
  def stop_on_commit(*_):
   self.stop.set()
   return False
  with patch.object(q.asr_preflight,"commit_proof",side_effect=stop_on_commit):
   r=self.run_legacy(target_decode=lambda *_:self.fail("unexpected retry"))
  self.assertEqual(r["status"],"cancelled");self.assertEqual(digest(self.old),self.sha)
  self.assertEqual(list(self.root.glob("*.zip")),[self.old])
  self.assertEqual(self.src.read_bytes(),b'audio-fixture')
 def test_429_cannot_enable_audio_only(self):
  r=self.run_legacy({"state":"network_paused"},_pcm_reader=lambda *_:self.fail("audio work on refusal"))
  self.assertEqual(r["status"],"network_paused");self.assertEqual(digest(self.old),self.sha)
 def test_exact_word_recovery_derived_provenance(self):
  v=cap("00:00:01.000 --> 00:00:06.000\n<00:00:02.450><c>בוקר</c><00:00:02.780><c>טוב</c>")
  observed=row(word(" בוקר",2.40,2.73),word(" טוב",2.75,3.0))
  seen=[]
  def decode(a,b,k):
   seen.append((a,b,k))
   local=row(word(" בוקר",2.40-a,2.73-a),word(" טוב",2.75-a,3.0-a))
   return [dict(observed,_preflight_origin=dict(local_model_segments=[local],
                sample_start=round(a*16000),sample_end=round(b*16000),segment_index=0))]
  outcome=self.run_legacy(v,target_decode=decode)
  self.assertEqual(outcome["status"],"ready",outcome)
  with zipfile.ZipFile(self.root/outcome["zip"]) as z:
   work=json.loads(z.read("raw/segments.json"))["segments"]
   self.assertEqual(work[1]["words"][0]["start"],2.40)
   self.assertEqual(work[1]["word_provenance"][0]["raw_word"],work[1]["words"][0])
   review=json.loads(z.read("review.json")); retry=review["gap_retry"]["attempts"][0]
   self.assertEqual(work[1]["word_provenance"][0]["retry_index"],0)
   self.assertEqual(retry["accepted"],2)
  self.assertEqual([k for a,b,k in seen],[5,3]);self.assertEqual(digest(self.old),self.sha)
 def test_busy_never_claims_ready_or_loads_model(self):
  v=cap("00:00:01.000 --> 00:00:06.000\n<00:00:02.450><c>בוקר</c><00:00:02.780><c>טוב</c>")
  class Busy:
   def __init__(self,*_):pass
   def __enter__(self): raise q.tool.UserIssue("busy","busy")
   def __exit__(self,*_):pass
  with patch.object(q.tool,"RunLock",Busy),patch.object(q.WarmBackend,"load",side_effect=AssertionError("GPU touched")):
   r=self.run_legacy(v)
  self.assertEqual(r["status"],"busy",r)
  self.assertEqual(digest(self.old),self.sha)
 def test_shared_audio_only_ready_embedded_proof(self):
  import audio_only_preflight as ao
  import batch_asr
  inventory=dict(video_id=VID,extractor="Youtube",availability="public",live_status="not_live",
                 track_languages=dict(automatic=[],manual=[]))
  v=dict(state="audio_only",video_id=VID,inventory=dict(state="confirmed_absent",inventory=inventory,
         inventory_sha256=ao._json_hash(inventory)))
  with patch.object(batch_asr.audio_only_preflight,"vad_intervals_from_pcm",return_value=[[17600,30400],[65600,76800]]):
   r=self.run_legacy(v,target_decode=lambda *_:self.fail("no cue mismatch"))
  self.assertEqual(r["status"],"ready",r);self.assertTrue(verified_archive(self.root/r["zip"]))
  with zipfile.ZipFile(self.root/r["zip"]) as z:
   proof=json.loads(z.read("review.json"))["preflight_v1"]
   self.assertEqual(proof["mode"],"audio_only")
   self.assertEqual(proof["caption"]["state"],"confirmed_absent")
   self.assertNotIn("caption_sha256",proof)
   self.assertEqual(proof["raw_windows_file_sha256"],hashlib.sha256(z.read("raw/windows.jsonl")).hexdigest())
  self.assertEqual(digest(self.old),self.sha)
 def test_network_missing_inventory_or_invalid_track_holds(self):
  for response,expected in [({"state":"network_review_required"},"network_review_required"),
                            ({"state":"inventory_unknown"},"review_required"),
                            ({"state":"alternative_hebrew_track_present"},"review_required")]:
   r=self.run_legacy(response,_pcm_reader=lambda *_:self.fail("PCM on unsupported network response"))
   self.assertEqual(r["status"],expected,r)
   self.assertEqual(list(self.root.glob("*.zip")),[self.old])
if __name__=="__main__":unittest.main()
