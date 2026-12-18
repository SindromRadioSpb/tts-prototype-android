'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../public/js/media-package-core');
const P = require('../public/js/playback-source');
const R = require('../public/js/row-word-timing');

// Entirely synthetic data; no lesson identifiers, source transcript or network.
const YOUTUBE = 'https://www.youtube.com/watch?v=AbCdEfGhI12';
const caption = [
  '1\r\n00:00:02,625 --> 00:00:03,900\r\nשלום חבר',
  '2\r\n00:28:13,890 --> 00:28:15,500\r\nאני קורא היום',
  '3\r\n00:28:15,320 --> 00:28:17,030\r\nאת הספר',
  '4\r\n01:17:04,090 --> 01:17:05,710\r\nזאת השורה האחרונה',
].join('\r\n\r\n');
const rows = ['שלום חבר', 'אני קורא היום', 'את הספר', 'זאת השורה האחרונה']
  .map(he_plain => ({ he_plain }));

const entries = () => C.parseSubtitles(caption).segments.map(({start_ms,end_ms},o) =>
  ({o,t:start_ms/1000,end:end_ms/1000}));

test('synthetic SRT keeps line intervals, including natural overlap, without inventing word times', () => {
  const srt = C.parseSubtitles(caption);
  assert.equal(srt.format,'srt');
  assert.deepEqual(srt.segments.map(s=>s.text),rows.map(r=>r.he_plain));
  assert.deepEqual(C.validateSegments(srt.segments).warnings.filter(w=>w.code==='SEGMENT_OVERLAP'),
    [{code:'SEGMENT_OVERLAP',left_index:1,right_index:2,amount_ms:180}]);
  assert.deepEqual(entries().map(e=>[e.t,e.end]),[[2.625,3.9],[1693.89,1695.5],[1695.32,1697.03],[4624.09,4625.71]]);
  assert.equal(R.layerFromPassport({timing:{entries:entries()}},rows.map(r=>r.he_plain.split(' '))),null);
});

test('query t bookmarks a scene, not the clock; signed offsets change playback projection once', async () => {
  const audio = {timing:{entries:entries()}};
  for (const offset_ms of [0,1250,-1250]) {
    const record=P.append(null,{url:YOUTUBE+'&t=1695s',offset_ms});
    assert.equal(P.selected(record).source.url,YOUTUBE);
    assert.equal(P.selected(record).offset_ms,offset_ms);
    const expected=entries().map(e=>({...e,t:e.t+offset_ms/1000,end:e.end+offset_ms/1000}));
    const meta={source_meta_json:JSON.stringify({playback_source:record})};
    for(let open=0; open<2; open++){
      const view=await P.playbackAudio(audio,rows,meta,'youtube');
      assert.equal(view.playbackReason,null);
      assert.deepEqual(view.timing.entries,expected);
      assert.deepEqual(audio.timing.entries,entries());
    }
  }
});

test('a backwards or empty interval is invalid, and a negative offset never clips the beginning', async () => {
  const audio={timing:{entries:entries()}};
  assert.equal(P.safeEntries({timing:{entries:[...entries().slice(0,2),{o:2,t:1,end:2}]}},4),null);
  assert.equal(P.safeEntries({timing:{entries:[{o:0,t:1,end:1}]}},4),null);
  const record=P.append(null,{url:YOUTUBE,offset_ms:-3000});
  const result=await P.youtubeView(audio,rows,record);
  assert.equal(result.reason,'PLAYBACK_OFFSET_OUTSIDE');
  assert.equal(result.entries,null);
});

test('word playback across an internal merge is still one table row, with ordinary fallback on invalid layer', () => {
  const words=['אני','קורא','היום'];
  const merged=[{w:'אני',s:1693890,e:1694200},{w:'קורא',s:1694200,e:1694500},
    {w:'היום',s:1694900,e:1695300}];
  const layer=R.buildLayer([{order_index:0,words}],[[1693890,1695500]],merged);
  const intervals=R.wordsFor(layer,0,words);
  assert.deepEqual(intervals,[[1693890,1694200],[1694200,1694500],[1694900,1695300]]);
  assert.equal(R.activeWord(intervals,1694999),2);
  assert.equal(R.wordsFor(layer,0,['אני','קורא','כאן','היום']),null);
  assert.equal(R.activeWord(null,1694999),-1);
});

const importTiming = (format,raw,opts={}) => R.importPersonalTiming({
  format,raw,rows,videoId:'AbCdEfGhI12',parseSubtitles:C.parseSubtitles,...opts,
});
const inputLines = () => entries().map((e,n) => ({
  line:n+1,start:e.t,end:e.end,text:rows[n].he_plain,
}));
const timingJson = (lines,more={}) => JSON.stringify({source:YOUTUBE,offset_seconds:0,lines,...more});

test('assistant SRT and real VTT inline cues use the same source clock but only VTT highlights words', () => {
  const plain=importTiming('srt',caption);
  assert.equal(plain.matchedRows,4);
  assert.equal(plain.matchedWords,0);
  assert.equal(plain.wordLayer,null);
  const parsed=C.parseSubtitles(caption);
  parsed.segments[1].text='אני <00:28:14.200>קורא <00:28:14.870>היום';
  const vtt=C.serializeSubtitles('vtt',parsed.segments);
  const timed=importTiming('vtt',vtt);
  assert.deepEqual(timed.entries,plain.entries);
  assert.equal(timed.matchedWords,3);
  assert.deepEqual(R.wordsFor(timed.wordLayer,1,['אני','קורא','היום']),
    [[1693890,1694200],[1694200,1694870],[1694870,1695500]]);
});

test('assistant JSON accepts independent source intervals, declines suspect word/timing rows and preserves valid neighbors', () => {
  const lines=inputLines();
  const clean=[{word:'אני',start:1693.89,end:1694.2},
    {word:'קורא',start:1694.2,end:1694.5},{word:'היום',start:1694.9,end:1695.3}];
  lines[1].words=clean;
  lines[2].words=[{word:'את',start:1695.32,end:1695.5},{word:'הפרק',start:1695.5,end:1696}];
  lines[3].text='שורה אחרת';
  const json=timingJson(lines,{offset_seconds:1.25,source:YOUTUBE+'&t=1695s'});
  const expected=importTiming('json',json,{offsetSeconds:1.25});
  assert.equal(expected.matchedRows,3);
  assert.equal(expected.matchedWords,3);
  assert.equal(expected.entries[1].t,1693.89,'the importer must not apply offset to persisted timing');
  assert.equal(expected.entries[1].end_o,2);
  assert.ok(expected.wordFallbackRows.length===1);
  assert.ok(expected.unmatchedRows.length===1);
  assert.equal(R.wordsFor(expected.wordLayer,2,['את','הספר']),null,'same-size substitution must not produce a wrong highlight');
  const shifted=R.shiftWordTiming(expected.wordLayer,1250,4);
  assert.equal(R.wordsFor(shifted,1,['אני','קורא','היום'])[0][0],1695140);
  assert.deepEqual(importTiming('json',json,{offsetSeconds:1.25}),expected);
  assert.throws(()=>importTiming('json',json),/OFFSET_MISMATCH/);
  assert.throws(()=>importTiming('json',json,{offsetSeconds:1.25,videoId:'Different12'}),/WRONG_VIDEO/);
  assert.throws(()=>importTiming('json',timingJson([lines[0],lines[0]])),/DUPLICATE_LINE/);
  assert.throws(()=>importTiming('srt',caption,{rows:rows.slice(0,3)}),/ROW_COUNT_MISMATCH/);
});
