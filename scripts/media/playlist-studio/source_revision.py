"""Explicit local ASR source revision selection. No network or transcript edits."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import uuid
import zipfile

import asr_preflight as preflight
import folders

SHA = re.compile(r"[0-9a-f]{64}\Z")
OP = re.compile(r"[0-9a-f]{32}\Z")
MAX_ZIP = 50 * 1024 * 1024
MAX_MEMBER = 160 * 1024 * 1024
ALLOWED = {"manifest.json","raw/segments.json","raw/segments.jsonl","raw/windows.jsonl",
           "transcript.txt","transcript.srt","transcript.vtt","review.json","qc.json",
           "README.txt","report.txt","run.log"}
REQUIRED = {"manifest.json","raw/segments.json","raw/segments.jsonl","raw/windows.jsonl",
            "transcript.srt","review.json","qc.json"}
MODEL_ID = "ivrit-ai/whisper-large-v3-ct2"
MODEL_COMMIT = "e9ed4a4a98d761b0f617d668303de2c514236c66"
MODEL_PINS = {
    "model.bin":"765965efd777190f76e8b337520056f00d68e48bb99b2f95d28670b2364a02ce",
    "config.json":"806f7e8837f03fca9aedfefc226a2bf5a3eff974402962776a5b1ef574aa8afc",
    "tokenizer.json":"6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca",
    "vocabulary.json":"c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1",
}

TURBO_ID="ivrit-ai/whisper-large-v3-turbo-ct2"
TURBO_COMMIT="72ad623a37947395efcc3933132353790e5a12f5"
TURBO_PINS={
    "model.bin":"db2a2265aa012c16c7db9edda3d699c99f984efdd3f2e22a72a8ce7e9720f3a2",
    "config.json":"c805eff43fc2a1d00d5cfa315e4b2230895f34994257c185959808a116e7c4f0",
    "tokenizer.json":"297b13372ac43916285644fb9687add3cc62ee2a1adb60da3dc25cc94c1871fd",
    "vocabulary.json":"c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1",
}
PROFILES={
    "full-v3":(MODEL_ID,MODEL_COMMIT,MODEL_PINS,"pinned_full_v3_native_windowed_preflight"),
    "turbo":(TURBO_ID,TURBO_COMMIT,TURBO_PINS,"pinned_turbo_native_windowed_preflight"),
}
def model_profile(model):
    for profile,(mid,commit,pins,_) in PROFILES.items():
        if (model.get("id")==mid and model.get("commit")==commit and model.get("asset_sha256")==pins
            and model.get("expected_asset_sha256")==pins and model.get("model_bin_sha256")==pins["model.bin"]):
            return profile
    return None

class RevisionError(ValueError):
    pass

def need(ok, message="Недействительные доказательства ревизии ASR."):
    if not ok:
        raise RevisionError(message)

def valid_sha(v):
    return isinstance(v,str) and SHA.fullmatch(v) is not None

def within(root, path):
    root,path=Path(root).absolute(),Path(path).absolute()
    try: rel=path.relative_to(root)
    except ValueError: raise RevisionError("Файл ревизии находится вне плейлиста.") from None
    need(not folders.linked(root) and not any(x in (".","..") for x in rel.parts))
    current=root
    for piece in rel.parts:
        current=current/piece
        need(not folders.linked(current),"Ссылки и точки подключения в пути ревизии запрещены.")
    need(path.resolve().is_relative_to(root.resolve()))
    return path

def relpath(root,path):
    return within(root,path).relative_to(Path(root).absolute()).as_posix()

def from_rel(root,value):
    need(isinstance(value,str) and value and not Path(value).is_absolute())
    return within(root,Path(root)/value)

def state_path(root,vid):
    need(isinstance(vid,str) and preflight.VID.fullmatch(vid))
    return within(root,Path(root)/".source-revisions"/(vid+".json"))

def read_json(path,limit=2_000_000):
    need(not folders.linked(path) and path.is_file() and path.stat().st_size<=limit)
    data=json.loads(path.read_bytes())
    need(isinstance(data,dict))
    return data

def read_state(root,vid):
    file=state_path(root,vid)
    if not file.exists(): return None,None
    raw=file.read_bytes()
    need(len(raw)<=1_000_000)
    d=json.loads(raw)
    need(isinstance(d,dict) and d.get("schema_version")==1 and d.get("video_id")==vid
         and d.get("status") in {"running","candidate","held","selected"}
         and isinstance(d.get("operation_id"),str) and OP.fullmatch(d["operation_id"])
         and isinstance(d.get("history"),list) and len(d["history"])<=64)
    return d,hashlib.sha256(raw).hexdigest()

def has_state(root,vid):
    try:return state_path(root,vid).exists()
    except (OSError,ValueError):return True

@contextlib.contextmanager
def guard(root,vid,*,operation=None):
    """One video CAS/ingress lock; never lock/delete the ASR archives."""
    directory=state_path(root,vid).parent
    directory.mkdir(exist_ok=True)
    need(operation is None or isinstance(operation,str) and OP.fullmatch(operation))
    path=within(root,directory/(vid+("-"+operation if operation else "")+".lock"))
    with path.open("a+b") as lock:
        if os.name=="nt":
            import msvcrt
            lock.seek(0,2)
            if lock.tell()==0:lock.write(b"1");lock.flush()
            lock.seek(0)
            try:msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
            except OSError:raise RevisionError("Ревизия или передача уже выполняется.") from None
        else:
            import fcntl
            try:fcntl.flock(lock.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
            except OSError:raise RevisionError("Ревизия или передача уже выполняется.") from None
        try:yield
        finally:
            if os.name=="nt":
                lock.seek(0);msvcrt.locking(lock.fileno(),msvcrt.LK_UNLCK,1)
            else:fcntl.flock(lock.fileno(),fcntl.LOCK_UN)

def write_state(root,vid,d):
    path=state_path(root,vid)
    path.parent.mkdir(exist_ok=True)
    with tempfile.NamedTemporaryFile("wb",dir=path.parent,delete=False) as tmp:
        tmp.write(json.dumps(d,ensure_ascii=False,sort_keys=True,indent=2).encode("utf8"))
        tmp.flush();os.fsync(tmp.fileno())
        name=tmp.name
    try:os.replace(name,path)
    finally:
        if Path(name).exists():Path(name).unlink()
    return read_state(root,vid)[1]

def checked_audio_only(report,proof,vid,raw_bytes,duration):
    """Mirror existing asrAudioOnlyEvidence and windowsCover; no new admission."""
    from audio_only_preflight import _json_hash,_full_window_coverage
    need(report.get("mode")==proof.get("mode")=="audio_only")
    for k in ("video_id","caption","inventory","canonical_rows","bounded_target_count","targeted_unique_seconds",
              "raw_windows_sha256","raw_windows_file_sha256","vad_sha256","human_audio_verified","independent_lexical_validation"):
        need(report.get(k)==proof.get(k))
    inv=report["inventory"];tracks=inv["track_languages"];caption=report["caption"]
    need(set(inv)=={"availability","extractor","live_status","track_languages","video_id"}
         and inv["video_id"]==report["video_id"]==vid and inv["extractor"]=="Youtube"
         and inv["availability"]=="public" and inv["live_status"] in {"not_live","was_live"}
         and set(tracks)=={"automatic","manual"} and caption["state"]=="confirmed_absent"
         and caption["inventory_sha256"]==_json_hash(inv)
         and report["human_audio_verified"] is False and report["independent_lexical_validation"] is False)
    for g in tracks.values():
        need(isinstance(g,list) and len(g)<=1024 and g==sorted(set(g))
             and all(isinstance(x,str) and re.fullmatch(r"[A-Za-z0-9_-]{1,40}",x) and not re.match(r"^(iw|he|heb)(?:$|[-_])",x,re.I) for x in g))
    need(all(report.get(k) is None and proof.get(k) is None for k in ("caption_sha256","caption_language","caption_url")))
    count=report["bounded_target_count"];seconds=report["targeted_unique_seconds"]
    need(type(count) is int and 0<=count<=6 and preflight.number(seconds) and 0<=seconds<=60 and (count==0)==(seconds==0)
         and type(report["canonical_rows"]) is int and 1<=report["canonical_rows"]<=30000
         and all(valid_sha(report[x]) for x in ("raw_windows_sha256","raw_windows_file_sha256","vad_sha256"))
         and hashlib.sha256(raw_bytes).hexdigest()==report["raw_windows_file_sha256"]
         and _full_window_coverage([json.loads(x) for x in raw_bytes.splitlines() if x.strip()],duration))
    return caption["inventory_sha256"]

def archive_info(root,vid,path,*,require_ready=True):
    path=within(root,path)
    need(path.is_file() and path.stat().st_size<=MAX_ZIP
         and re.fullmatch(re.escape(vid)+r"_ASR(?:_[0-9]+)?\.zip",path.name))
    sha=preflight.digest(path)
    with zipfile.ZipFile(path) as z:
        infos=z.infolist()
        names={i.filename for i in infos}
        need(len(names)==len(infos) and REQUIRED<=names<=ALLOWED
             and sum(i.file_size for i in infos)<=MAX_MEMBER and z.getinfo("manifest.json").file_size<=1024*1024)
        m=json.loads(z.read("manifest.json"))
        need(m.get("completed") is True and m.get("status")=="completed"
             and m.get("processing_profile")=="windowed-review" and m.get("archive_name")==path.name
             and m.get("effective_transcribe_options",{}).get("language")=="he")
        audio,pcm,model=m.get("audio",{}),m.get("pcm",{}),m.get("model",{})
        need(valid_sha(audio.get("sha256")) and valid_sha(pcm.get("sha256"))
             and pcm.get("belongs_to_audio_sha256")==audio["sha256"]
             and pcm.get("sample_rate")==16000 and pcm.get("channels")==1 and pcm.get("sample_format")=="float32_le"
             and isinstance(pcm.get("samples"),int) and pcm["samples"]>0
             and pcm.get("bytes")==pcm["samples"]*4
             and preflight.number(pcm.get("duration_seconds"))
             and abs(pcm["duration_seconds"]-pcm["samples"]/16000)<=1/16000
             and model_profile(model) in PROFILES
             and m.get("execution_kind")=="cuda_real_windowed_review" and m.get("compute",{}).get("effective_type")=="float16")
        for name in names-{"manifest.json"}:
            b=z.read(name); record=m.get("files",{}).get(name,{})
            need(record.get("bytes")==len(b) and record.get("sha256")==hashlib.sha256(b).hexdigest())
        raw=json.loads(z.read("raw/segments.json"));rows=raw.get("segments") if isinstance(raw,dict) else raw
        need(isinstance(rows,list) and len(rows)==m.get("segments") and len(rows)>0
             and [json.loads(x) for x in z.read("raw/segments.jsonl").splitlines() if x.strip()]==rows
             and all(preflight.number(r.get("start")) and preflight.number(r.get("end")) and 0<=r["start"]<r["end"]<=pcm["duration_seconds"]+.001 for r in rows)
             and (not require_ready or preflight.baseline_valid(rows,pcm["duration_seconds"])))
        report=json.loads(z.read("review.json")).get("preflight_v1")
        raw_bytes=z.read("raw/windows.jsonl")
    projection=[[r.get("text"),r.get("start"),r.get("end"),[(w.get("word"),w.get("start"),w.get("end")) for w in r.get("words",[]) or []]] for r in rows]
    fingerprint=hashlib.sha256(json.dumps(projection,ensure_ascii=False,separators=(",",":")).encode("utf8")).hexdigest()
    result=dict(path=relpath(root,path),sha256=sha,content_sha256=fingerprint,audio_sha256=audio["sha256"],
                pcm_sha256=pcm["sha256"],audio_bytes=audio.get("bytes"),samples=pcm["samples"],model=model,rows=len(rows))
    if require_ready:
        p=preflight.proof_path(path)
        need(preflight.verified_archive(path))
        proof=read_json(p)
        need(proof.get("archive_sha256")==sha and proof.get("source_audio_sha256")==audio["sha256"]
             and proof.get("model")==model and proof.get("unresolved_issue_indices")==[]
             and proof.get("human_audio_verified") is False and proof.get("canonical_rows")==len(rows))
        need(isinstance(report,dict) and report.get("schema_version")==1 and report.get("status")=="ready"
             and report.get("source_audio_sha256")==audio["sha256"] and report.get("human_audio_verified") is False
             and report.get("canonical_rows")==len(rows) and report.get("unresolved_issue_indices")==[])
        if report.get("mode")=="audio_only":
            inventory=checked_audio_only(report,proof,vid,raw_bytes,pcm["duration_seconds"])
            result.update(proof_sha256=preflight.digest(p),inventory_sha256=inventory)
        else:
            vtt=proof.get("vtt",{})
            caption=path.with_name(path.name+".original.iw-orig.vtt")
            need(report.get("caption_language")=="iw-orig" and report.get("caption_url")=="https://www.youtube.com/watch?v="+vid
                 and valid_sha(report.get("caption_sha256")) and vtt.get("sha256")==report["caption_sha256"]
                 and vtt.get("language")=="iw-orig" and vtt.get("url")==report["caption_url"]
                 and within(root,caption).is_file() and preflight.digest(caption)==report["caption_sha256"])
            result.update(proof_sha256=preflight.digest(p),caption_sha256=report["caption_sha256"])
    need(preflight.digest(path)==sha,"Архив изменился во время сверки.")
    return result

def audio_pin(root,vid,path,meta):
    path=within(root,path)
    need(path.is_file() and path.stem==vid and path.stat().st_size==meta["audio_bytes"]
         and preflight.digest(path)==meta["audio_sha256"])
    return relpath(root,path)

def assert_same(left,right):
    need(all(left[k]==right[k] for k in ("audio_sha256","pcm_sha256","audio_bytes","samples")),
         "Аудио или PCM не совпадает с исходником.")

def history(old):
    if not old:return []
    prior={k:v for k,v in old.items() if k!="history"}
    items=old["history"]+[prior]
    need(len(items)<=64,"Достигнут предел сохранённых ревизий.")
    return items

def begin(root,vid,parent,audio,expected,*,authorized_parent,reason,expected_parent_sha=None,profile="full-v3"):
    """Parent must be a currently registered exact archive, not a loose file."""
    with guard(root,vid):
        old,token=read_state(root,vid);need(token==expected,"Выбор устарел. Обновите список.")
        need(not old or old["status"]!="running","Сначала завершите или возобновите предыдущую операцию.")
        need(authorized_parent(parent),"Исходник отсутствует в подтверждённых версиях.")
        need(profile in PROFILES,"Unsupported model profile.")
        parent_ready=preflight.verified_archive(parent)
        pin=archive_info(root,vid,parent,require_ready=parent_ready)
        need(expected_parent_sha is None or pin["sha256"]==expected_parent_sha,"Parent changed since preview.")
        source=audio_pin(root,vid,audio,pin)
        op=uuid.uuid4().hex
        directory=within(root,Path(parent).parent/".source-revisions"/op)
        d=dict(schema_version=1,video_id=vid,operation_id=op,status="running",parent=pin,
               audio_path=source,output_dir=relpath(root,directory),model_profile=profile,
               reason=str(reason)[:500],parent_preflight_ready=parent_ready,history=history(old))
        token=write_state(root,vid,d)
        directory.mkdir(parents=True,exist_ok=False)
        return d,token

def revalidate_parent(root,vid,state,authorized_parent):
    path=from_rel(root,state["parent"]["path"])
    need(authorized_parent(path),"Исходная версия больше не числится в плейлисте.")
    need(archive_info(root,vid,path,require_ready=state.get("parent_preflight_ready",True))==state["parent"],"Исходный архив или его доказательство изменились.")
    need(audio_pin(root,vid,from_rel(root,state["audio_path"]),state["parent"])==state["audio_path"])
    return path

def verify_candidate(root,vid,state):
    directory=from_rel(root,state["output_dir"])
    evidence_path=within(root,directory/"revision-evidence.json")
    evidence=read_json(evidence_path)
    profile=state.get("model_profile")
    need(profile in PROFILES)
    need(evidence.get("schema")=="lp-source-revision-runner-v1" and evidence.get("method")==PROFILES[profile][3]
         and evidence.get("human_audio_verified") is False and evidence.get("unresolved")==[]
         and evidence.get("status")=="ready" and evidence.get("video_id")==vid
         and evidence.get("model_profile")==profile
         and evidence.get("parent_archive_sha256")==state["parent"]["sha256"]
         and evidence.get("source_audio_sha256")==state["parent"]["audio_sha256"]
         and evidence.get("pcm_sha256")==state["parent"]["pcm_sha256"]
         and isinstance(evidence.get("zip"),str) and Path(evidence["zip"]).name==evidence["zip"])
    # Use the runner's original-view/model/evidence validation, in addition to
    # validating all server contract ZIP member hashes in archive_info.
    from revision_runner import validate_ready, identity
    expected=identity(from_rel(root,state["audio_path"]),from_rel(root,state["parent"]["path"]),vid,profile)
    validate_ready(directory,evidence,expected)
    candidate=archive_info(root,vid,directory/evidence["zip"])
    need(candidate["sha256"]==evidence.get("archive_sha256") and candidate["sha256"]!=state["parent"]["sha256"]
         and model_profile(candidate["model"])==profile and candidate["model"]==evidence.get("model") and candidate["proof_sha256"]==evidence.get("proof_sha256")
         and evidence.get("proof_path")==evidence["zip"]+".preflight.json")
    need(candidate["content_sha256"]!=state["parent"]["content_sha256"],"Новая расшифровка не изменила текст или временные границы.")
    assert_same(state["parent"],candidate)
    candidate["evidence_sha256"]=preflight.digest(evidence_path)
    return candidate

def complete(root,vid,expected,authorized_parent,*,cancelled=False):
    with guard(root,vid):
        d,token=read_state(root,vid);need(token==expected and d["status"]=="running","Операция ревизии устарела.")
        try:
            revalidate_parent(root,vid,d,authorized_parent)
            if cancelled:raise RevisionError("Остановлено; исходная версия оставлена на удержании.")
            d["candidate"]=verify_candidate(root,vid,d)
            d["status"]="candidate";d["editorial_status"]="awaiting_owner_review"
        except (OSError,ValueError,TypeError,KeyError,zipfile.BadZipFile) as e:
            d["status"]="held";d["hold_reason"]=str(e)[:180];d.pop("candidate",None)
        return d,write_state(root,vid,d)

def confirm(root,vid,expected,candidate_sha,authorized_parent):
    with guard(root,vid):
        d,token=read_state(root,vid);need(token==expected and d["status"]=="candidate","Предпросмотр ревизии устарел.")
        revalidate_parent(root,vid,d,authorized_parent)
        candidate=verify_candidate(root,vid,d)
        need(candidate==d["candidate"] and candidate["sha256"]==candidate_sha,"Кандидат изменился после просмотра.")
        d["status"]="selected";d["selected_sha256"]=candidate_sha;d["editorial_status"]="owner_confirmed"
        return d,write_state(root,vid,d)

def select_existing(root,vid,expected,parent,candidate,audio,authorized_parent,authorized_candidate,*,expected_candidate_sha=None):
    """Resolve real sibling ambiguity, with explicit exact SHA and fresh checks."""
    with guard(root,vid):
        old,token=read_state(root,vid);need(token==expected,"Предпросмотр устарел.")
        need(not old,"Удержанная ревизия не может быть заменена старой версией.")
        need(authorized_parent(parent) and authorized_candidate(candidate))
        p=archive_info(root,vid,parent,require_ready=False)
        c=archive_info(root,vid,candidate)
        need(expected_candidate_sha is None or c["sha256"]==expected_candidate_sha,"Candidate changed since preview.")
        assert_same(p,c)
        source=audio_pin(root,vid,audio,p)
        op=uuid.uuid4().hex
        d=dict(schema_version=1,video_id=vid,operation_id=op,status="selected",parent=p,
               audio_path=source,candidate=c,selected_sha256=c["sha256"],editorial_status="owner_confirmed",existing=True,history=history(old))
        return d,write_state(root,vid,d)

def reselect_previous(root,vid,expected,previous_operation,candidate_sha,authorized_parent):
    """Owner explicitly reviews and reselects a prior technical candidate.
    A prior implicit READY archive or diagnostic HOLD is never eligible."""
    with guard(root,vid):
        current,token=read_state(root,vid)
        need(current and token==expected and current["status"]!="running","Revision changed since preview.")
        old=next((x for x in reversed(current["history"]) if x.get("operation_id")==previous_operation
                  and x.get("status") in {"candidate","selected"} and not x.get("existing")
                  and x.get("candidate",{}).get("sha256")==candidate_sha),None)
        need(old,"Prior exact technical candidate not registered.")
        revalidate_parent(root,vid,old,authorized_parent)
        candidate=verify_candidate(root,vid,old)
        need(candidate==old["candidate"] and candidate["sha256"]==candidate_sha)
        d=dict(old,history=history(current),status="selected",selected_sha256=candidate_sha,editorial_status="owner_confirmed")
        return d,write_state(root,vid,d)

def keep_prior(root,vid,expected,authorized_parent):
    """Retain prior immutable archive, explicitly terminate candidate review.
    Retention is not editorial approval and cannot authorize transfer."""
    current,token=read_state(root,vid)
    need(current and token==expected,"Revision changed since preview.")
    with guard(root,vid,operation=current["operation_id"]):
        with guard(root,vid):
            d,token=read_state(root,vid)
            need(token==expected and d["status"] in {"running","candidate","held","selected"})
            revalidate_parent(root,vid,d,authorized_parent)
            d["history"]=history(d)
            d["status"]="held"
            d["hold_reason"]="Прежний исходник сохранён; передача заблокирована до новой редакторской проверки."
            d["editorial_status"]="prior_retained_not_approved"
            d.pop("candidate",None);d.pop("selected_sha256",None)
            return d,write_state(root,vid,d)

def selected(root,vid,authorized_parent,authorized_candidate):
    d,_=read_state(root,vid)
    if not d or d["status"]!="selected":return None
    need(d.get("editorial_status")=="owner_confirmed")
    if d.get("existing"):
        path=from_rel(root,d["parent"]["path"]);need(authorized_parent(path))
        need(archive_info(root,vid,path,require_ready=False)==d["parent"])
        audio_pin(root,vid,from_rel(root,d["audio_path"]),d["parent"])
        path=from_rel(root,d["candidate"]["path"]);need(authorized_candidate(path))
        c=archive_info(root,vid,path);assert_same(d["parent"],c)
    else:
        revalidate_parent(root,vid,d,authorized_parent)
        c=verify_candidate(root,vid,d)
    need(c==d["candidate"] and c["sha256"]==d["selected_sha256"])
    return from_rel(root,c["path"])
