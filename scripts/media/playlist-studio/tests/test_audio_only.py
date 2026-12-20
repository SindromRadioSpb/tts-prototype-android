import json, pathlib, subprocess, sys, threading, unittest
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))
from audio_only_preflight import confirm_missing_track, inventory_for_missing_caption, run_audio_only
VID='abcdefghijk'; SHA='a'*64


class InventoryHandoffTests(unittest.TestCase):
 def test_positively_distinguish_missing_from_unreadable_alternate_or_unknown(self):
  from unittest.mock import patch
  missing = {"state": "vtt_unavailable"}
  for reason in ("confirmed_absent", "original_track_present", "alternative_hebrew_track_present",
                 "inventory_unknown", "provider_paused", "cancelled"):
   with self.subTest(reason=reason), patch("audio_only_preflight.confirm_missing_track",
                                          return_value={"state": reason}) as queried:
    outcome = inventory_for_missing_caption(missing, VID, yt_dlp="fixture-executable")
    expected = {"confirmed_absent": "audio_only", "provider_paused": "network_paused"}.get(reason, reason)
    self.assertEqual(outcome["state"], expected)
    self.assertEqual("inventory" in outcome, reason == "confirmed_absent")
    self.assertEqual(queried.call_args.kwargs["yt_dlp"], "fixture-executable")
  with patch("audio_only_preflight.confirm_missing_track") as queried:
   for reason in ("ok", "network_paused", "network_review_required", "vtt_no_word_anchors", "vtt_invalid"):
    self.assertEqual(inventory_for_missing_caption({"state": reason}, VID), {"state": reason})
   queried.assert_not_called()

def inv(available='public',tracks=None,subs=None,rc=0,error='',remove=()):
 a=dict(id=VID,extractor_key='Youtube',availability=available,duration=10,live_status='not_live',automatic_captions=tracks if tracks is not None else {},subtitles=subs if subs is not None else {})
 for k in remove:a.pop(k)
 def fake(args,**kw):
  assert "--skip-download" in args and "--ignore-config" in args and "--cookies" not in args
  return subprocess.CompletedProcess(args,rc,json.dumps(a),error)
 return confirm_missing_track(VID,runner=fake)
def word(t,a,b,p=.999):
 return dict(word=t,start=a,end=b,probability=p)
def row(*parts):
 return dict(text=''.join(x['word'] for x in parts),start=parts[0]['start'],end=parts[-1]['end'],words=list(parts),avg_logprob=-.2)
def span(a,b):return [round(a*16000),round(b*16000)]
def windows(d=10,obs=()):
 return [dict(window_index=i,core_start=i*15,core_end=min(d,(i+1)*15),
        status='decoded' if i==0 else 'skipped_review_pending',model_segments_absolute=list(obs) if i==0 else [])
        for i in range((d+14)//15)]
def run(r,v=(),decode=lambda *_:[],d=10,w=None,i=None,stop=None):
 return run_audio_only(r,d,windows(d) if w is None else w,list(v),decode,stop or threading.Event(),
                       lambda _:None,inv() if i is None else i,video_id=VID,source_audio_sha256=SHA)
class Test(unittest.TestCase):
 def test_positive_inventory_absence_only(self):
  self.assertEqual(inv()['state'],'confirmed_absent')
  self.assertEqual(inv(remove=('subtitles',))['state'],'inventory_unknown')
  self.assertEqual(inv(available='unlisted')['state'],'inventory_unknown')
  self.assertEqual(inv(rc=1,error='HTTP Error 429')['state'],'provider_paused')
  self.assertEqual(inv(subs={'he':[{}]})['state'],'alternative_hebrew_track_present')
  self.assertEqual(inv(tracks={'iw-orig':[{}]})['state'],'original_track_present')
 def test_clean_silence_or_unvoiced_effect_no_guess(self):
  original=[row(word(' שלום',1,2)),row(word(' שלום',7,8))]
  c,p=run(original,[span(1.1,1.7),span(7.1,7.6)],decode=lambda *_:self.fail("spurious rerun"))
  self.assertEqual(p['status'],'ready');self.assertEqual(c,original)
  self.assertEqual(p['caption']['state'],'confirmed_absent');self.assertNotIn('caption_sha256',p['caption'])
  self.assertFalse(p['human_audio_verified'])
 def test_real_short_reply_can_be_recovered(self):
  original=[row(word(' שלום',1,2)),row(word(' תודה',7,8))]
  out=[]
  def decode(a,b,beam):
   out.append((a,b,beam))
   return [row(word(' כן',4.005 if beam==5 else 4.025,4.36,.98))]
  c,p=run(original,[span(4.04,4.36)],decode)
  self.assertEqual(p['status'],'ready');self.assertEqual(c[1]['words'][0]['start'],4.005)
  self.assertEqual([z[2] for z in out],[5,3]);self.assertNotEqual(out[0][:2],out[1][:2])
  self.assertEqual(p['recoveries'][0]['pass0_word_indices'],[(0,0)])
 def test_long_gap_bounded_then_held(self):
  original=[row(word(' שלום',1,2)),row(word(' שלום',91,92))]
  seen=[]
  def decode(a,b,beam):
   seen.append((a,b,beam))
   return [row(word(' כן',3.12,3.60))]
  c,p=run(original,[span(3,4),span(89,90)],decode,d=100)
  self.assertEqual(p['status'],'review_required');self.assertEqual(c,original)
  self.assertTrue(seen);self.assertTrue(all(b-a<=12 for a,b,_ in seen))
 def test_music_noise_and_model_disagreement_not_inserted(self):
  original=[row(word(' שלום',1,2)),row(word(' שלום',7,8))]
  for decoder in [lambda *_:[],lambda a,b,k:[row(word(' שלום' if k==5 else ' שלום לא',4.02,4.60))]]:
   c,p=run(original,[span(4.08,4.55)],decoder)
   self.assertEqual(c,original);self.assertEqual(p['status'],'review_required')
 def test_no_gap_recovery_if_discarded_weak_word(self):
  original=[row(word(' שלום',1,2)),row(word(' שלום',7,8))]
  def decode(a,b,k):
   return [row(word(' כן',4.05,4.18),word(' אמ',4.19,4.23,.60),word(' תודה',4.26,4.41))]
  c,p=run(original,[span(4.05,4.41)],decode)
  self.assertEqual(c,original);self.assertEqual(p['status'],'review_required')
 def test_low_confidence_existing_row_only_clears_on_same_words(self):
  source=row(word(' מוכר',1,1.38,.41),word(' בית',1.4,1.7,.4))
  source['avg_logprob']=-1
  c,p=run([source],[],lambda *_:[row(word(' מוכר',1,1.4),word(' בית',1.41,1.68))])
  self.assertEqual(c,[source]);self.assertEqual(p['status'],'ready')
  c,p=run([source],[],lambda *_:[row(word(' לא',1.01,1.18),word(' מוכר',1.19,1.4),word(' בית',1.44,1.68))])
  self.assertEqual(c,[source]);self.assertEqual(p['status'],'review_required')
 def test_raw_negation_alternative_holds(self):
  original=[row(word(' מוכר',1,1.4),word(' בית',1.55,2.1))]
  alternative=row(word(' לא',1.07,1.21),word(' מוכר',1.22,1.54),word(' בית',1.55,2.08))
  c,p=run(original,w=windows(obs=[alternative]))
  self.assertEqual(c,original);self.assertEqual(p['status'],'review_required')
  self.assertTrue(any(i['code']=='raw_window_negation_disagreement' for i in p['issues']))
 def test_tampered_inventory_coverage_stop_none(self):
  original=[row(word(' שלום',1,2))]
  i=inv();i['inventory']['video_id']='00000000000'
  for kw in [dict(i=i),dict(w=[]),dict(v=[[2,float('nan')]])]:
   c,p=run(original,**kw)
   self.assertEqual(c,original);self.assertEqual(p['status'],'review_required')
  stop=threading.Event();stop.set()
  c,p=run(original,stop=stop)
  self.assertEqual(c,original);self.assertEqual(p['status'],'cancelled')
 def test_invalid_word_layer_is_line_only(self):
  source=dict(text='שלום',start=1,end=2,words=[word(None,1.2,1.3)])
  c,p=run([source])
  self.assertEqual(p['status'],'ready');self.assertEqual(c[0]['words'],[]);self.assertEqual(p['line_only_rows'],[0])
 def test_exact_sample_threshold(self):
  r=[row(word(' שלום',1,2)),row(word(' תודה',7,8))]
  for stop_samples,state in ((52799,'ready'),(52800,'review_required'),(52801,'review_required')):
   with self.subTest(stop_samples=stop_samples):
    _,p=run(r,[[48000,stop_samples]])
    self.assertEqual(p['status'],state)
    self.assertEqual(any(x['code']=='uncovered_audio_speech' for x in p['issues']),stop_samples>=52800)
 def test_raw_negation_at_edge_or_bounded_overlap(self):
  r=[row(word(' מוכר',1,1.4),word(' בית',1.55,2.1))]
  for start in (.80,.91,1.0):
   m=row(word(' לא',start,1.16),word(' מוכר',1.20,1.51),word(' בית',1.58,2.05))
   _,p=run(r,w=windows(obs=[m]))
   self.assertTrue(any(x['code']=='raw_window_negation_disagreement' for x in p['issues']))
   self.assertEqual(p['status'],'review_required')
 def test_raw_negation_not_borrowed_from_prior_turn(self):
  inside=row(word(' מוכר',1.20,1.51),word(' בית',1.58,2.05))
  r=[row(word(' לא',.72,.98)),row(word(' מוכר',1,1.4),word(' בית',1.55,2.1))]
  for observations in ([row(word(' לא',.91,1.16)),inside],
                       [row(word(' לא',.80,1.16),*inside['words'])],
                       [row(word(' לא',.78,1.0),*inside['words'])]):
   _,p=run(r,w=windows(obs=observations))
   self.assertFalse(any(x['code']=='raw_window_negation_disagreement' for x in p['issues']))
if __name__=='__main__':unittest.main()
