"""Explicitly re-review a locally pinned legacy ASR ZIP, without full ASR or upload."""
import contextlib, datetime, json, math, re, tempfile, zipfile
from pathlib import Path

import asr_preflight
from audio_only_preflight import inventory_for_missing_caption, CAPTION_INVENTORY_HOLDS
from batch_asr import WarmBackend, tool

SAFE_LIMIT=50*1024*1024
ZIP_LIMIT=128*1024*1024
MEMBERS=set(tool.ALLOWED)|{"manifest.json"}
REQUIRED={"manifest.json","raw/segments.json","raw/segments.jsonl","raw/windows.jsonl",
          "review.json","qc.json","transcript.txt","transcript.srt","transcript.vtt"}

class EvidenceError(ValueError):
    pass
class LockBusy(Exception):
    pass

def _inside(path, parent):
    return path.parent.resolve()==parent.resolve() and not path.is_symlink()

def _manifest_for(z):
    names=z.namelist()
    if (len(names)!=len(set(names)) or not REQUIRED<=set(names)<=MEMBERS
        or any(f.file_size>SAFE_LIMIT or f.flag_bits&1 for f in z.infolist())
        or sum(f.file_size for f in z.infolist())>ZIP_LIMIT):
        raise EvidenceError("Архив не соответствует формату ASR.")
    try:
        manifest=json.loads(z.read("manifest.json"))
    except (zipfile.BadZipFile,UnicodeError,ValueError):
        raise EvidenceError("Manifest ASR повреждён.") from None
    if (not isinstance(manifest,dict) or manifest.get("status")!="completed" or manifest.get("completed") is not True
        or manifest.get("processing_profile")!="windowed-review" or manifest.get("generator_exhausted") is not True
        or set(manifest.get("files",{}))!=set(names)-{"manifest.json"}):
        raise EvidenceError("Требуется полный оконный архив с контрольными суммами.")
    for name,info in manifest["files"].items():
        data=z.read(name)
        if not isinstance(info,dict) or info.get("bytes")!=len(data) or info.get("sha256")!=asr_preflight.hashlib.sha256(data).hexdigest():
            raise EvidenceError("Контрольные суммы содержимого архива не совпали.")
    return manifest

def _validate_model(m):
    x=m.get("model") or {}
    return (x.get("id")==tool.MODEL_ID and x.get("commit")==tool.REVISION and x.get("model_bin_sha256")==tool.MODEL_SHA
            and x.get("asset_sha256")==tool.MODEL_ASSET_PINS)

def _verify_canonical(work,z,m):
    raw=json.loads(z.read("raw/segments.json"))
    rows=raw.get("segments");duration=m["pcm"]["duration_seconds"]
    other=[json.loads(v) for v in z.read("raw/segments.jsonl").splitlines() if v.strip()]
    if (not isinstance(rows,list) or not rows or other!=rows or any(not isinstance(r,dict) for r in rows)
        or not asr_preflight.number(duration) or not 0<duration<=7200):
        raise EvidenceError("Исходная таблица строк или длительность повреждены.")
    raw_windows=[json.loads(v) for v in z.read("raw/windows.jsonl").splitlines() if v.strip()]
    if len(raw_windows)!=math.ceil(duration/15) or any(not isinstance(w,dict) or w.get("window_index")!=i or
          w.get("status") not in {"decoded","skipped_review_pending"} or
          not asr_preflight.number(w.get("core_start")) or not asr_preflight.number(w.get("core_end")) or
          abs(w["core_start"]-i*15)>1/16000 or abs(w["core_end"]-min(duration,(i+1)*15))>1/16000
          or (w.get("status")=="decoded" and not isinstance(w.get("model_segments_absolute"),list))
          for i,w in enumerate(raw_windows)):
        raise EvidenceError("Не хватает неизменённых исходных окон распознавания.")
    review=json.loads(z.read("review.json"))
    gap=review.get("gap_retry")
    if not isinstance(gap,dict) or not isinstance(gap.get("attempts"),list) or not isinstance(gap.get("recovered_words"),int):
        raise EvidenceError("Нет совместимых данных о прежних перепроверках.")
    if "preflight_v1" in review:
        raise EvidenceError("Этот архив уже имеет новую схему перепроверки.")
    for name in ("raw/windows.jsonl","review.json","run.log","README.txt"):
        if name in z.namelist():
            (work/name).parent.mkdir(parents=True,exist_ok=True)
            (work/name).write_bytes(z.read(name))
    return rows,raw.get("transcription_info"),duration

def _pcm(source,work,manifest):
    import numpy as np
    private=work/"private";private.mkdir()
    pcm_path=private/"source.pcm"
    n=tool.decode(source,pcm_path,private)
    proof=manifest["pcm"]
    if (proof.get("bytes")!=n or proof.get("sample_rate")!=16000 or proof.get("channels")!=1 or proof.get("sample_format")!="float32_le"
        or proof.get("samples")*4!=n or proof.get("belongs_to_audio_sha256")!=manifest["audio"]["sha256"]
        or asr_preflight.digest(pcm_path)!=proof.get("sha256")):
        raise EvidenceError("Декодированная дорожка не совпадает с исходным PCM архива.")
    return np.fromfile(pcm_path,dtype="<f4")

def _new_archive_name(parent,vid):
    for n in range(1,10000):
        name=f"{vid}_ASR_{n}.zip"
        p=parent/name
        if not p.exists() and not asr_preflight.proof_path(p).exists():return p
    raise EvidenceError("Не удалось выбрать свободное имя архива.")

def _render(work, m, rows, info, vid, parent_sha, proof, name):
    raw=work/"raw"
    with (raw/"segments.jsonl").open("x",encoding="utf-8") as f:
        for row in rows:f.write(json.dumps(row,ensure_ascii=False,allow_nan=False)+"\n")
    tool.write_views(work,rows,info)
    validation=tool.verify_outputs(work,rows,m["pcm"]["duration_seconds"])
    tool.save_json(work/"qc.json",tool.qc(rows,m["pcm"]["duration_seconds"]))
    (work/"report.txt").write_text("Derived from verified legacy windowed ASR. Targeted preflight only, no full ASR or human verification.\n",
                                  encoding="utf-8")
    names=[k for k in tool.ALLOWED if (work/k).is_file()]
    if any(not tool.privacy_ok(work/k) for k in names):
        raise EvidenceError("Выходные данные недоступны для безопасного экспорта.")
    manifest=dict(m,archive_name=name,validation=validation,segments=len(rows),words=sum(len(r.get("words") or []) for r in rows),
                  finished_utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                  legacy_preflight={"parent_sha256":parent_sha,"schema_version":1,"targeted_only":True,
                                    "target_attempts":len(proof.get("two_pass_attempts",proof.get("attempts",[])))})
    manifest["files"]={k:dict(bytes=(work/k).stat().st_size,sha256=asr_preflight.digest(work/k)) for k in names}
    tool.save_json(work/"manifest.json",manifest)
    out=work/"prepared.zip"
    with zipfile.ZipFile(out,"x",compression=zipfile.ZIP_DEFLATED) as z:
        z.write(work/"manifest.json","manifest.json")
        for k in names:z.write(work/k,k)
    with zipfile.ZipFile(out) as z: _manifest_for(z)
    if out.stat().st_size>SAFE_LIMIT:
        raise EvidenceError("Новый архив слишком большой для передачи.")
    return out

def review_legacy(archive_path, source_audio, video_id, *, source_sha256, stop, notify,
                  yt_dlp="yt-dlp.exe", target_decode=None, _pcm_reader=_pcm, _caption_reader=None):
    """Return outcome for one explicitly selected ZIP; never set checkpoint or upload."""
    p=Path(archive_path);source=Path(source_audio)
    def result(status,**values):
        return dict(status=status,parent_archive_sha256=source_sha256,**values)
    if stop.is_set():return result("cancelled")
    if (not asr_preflight.VID.fullmatch(video_id) or not re.fullmatch(r"[0-9a-f]{64}",str(source_sha256))
        or not re.fullmatch(re.escape(video_id)+r"_ASR(?:_[0-9]+)?\.zip",p.name)
        or source.stem!=video_id or not _inside(source,p.parent) or p.is_symlink() or not p.is_file()
        or not source.is_file()):
        return result("review_required",reason="Не совпадает явно выбранный архив и исходная дорожка.")
    backend=None;ready=None;prepared_sha=None;published=False
    made_caption=None
    try:
        if p.stat().st_size>SAFE_LIMIT or asr_preflight.digest(p)!=source_sha256:
            raise EvidenceError("Исходный архив изменился после выбора.")
        with tempfile.TemporaryDirectory(prefix=".lp-recheck-",dir=p.parent) as name:
            work=Path(name)
            with zipfile.ZipFile(p) as z:
                manifest=_manifest_for(z)
                if manifest.get("archive_name")!=p.name or not _validate_model(manifest):
                    raise EvidenceError("Имя архива или версия исходной модели не подтверждены.")
                audio=manifest["audio"];source_audio_sha=audio["sha256"]
                if source.stat().st_size!=audio["bytes"] or asr_preflight.digest(source)!=source_audio_sha:
                    raise EvidenceError("Аудиофайл не совпадает с исходником архива.")
                rows,info,duration=_verify_canonical(work,z,manifest)
            if stop.is_set():return result("cancelled")
            if _caption_reader is None:
                vtt=asr_preflight.fetch(video_id,stop=stop,yt_dlp=yt_dlp)
                vtt=inventory_for_missing_caption(vtt,video_id,stop=stop,yt_dlp=yt_dlp)
            else:vtt=_caption_reader(video_id)
            caption_status=vtt.get("state")
            if stop.is_set() or caption_status=="cancelled":return result("cancelled")
            if caption_status in {"network_paused","network_review_required"}:
                return result(caption_status,reason="YouTube не подтвердил источник субтитров.")
            if caption_status=="ok":
                payload=vtt.get("_raw")
                if (not isinstance(payload,bytes) or vtt.get("sha256")!=asr_preflight.hashlib.sha256(payload).hexdigest()
                    or vtt.get("url")!="https://www.youtube.com/watch?v="+video_id or vtt.get("language")!="iw-orig"
                    or payload.decode("utf-8-sig")!=vtt.get("text")):
                    raise EvidenceError("Нельзя подтвердить выбранные субтитры изменения.")
            if caption_status not in {"ok","audio_only"} or caption_status in CAPTION_INVENTORY_HOLDS:
                return result("review_required",reason="Не подтверждён источник субтитров или их отсутствие.")
            notify("Читаю исходную дорожку и сверяю PCM; полного распознавания не будет.")
            pcm=_pcm_reader(source,work,manifest)
            if abs(len(pcm)/16000-duration)>1/16000:
                raise EvidenceError("Размер PCM не совпадает с исходными кусками.")
            if stop.is_set():return result("cancelled")
            backend=WarmBackend()
            backend.set_job_context(work,notify)
            backend.preflight_stop,backend.preflight_vtt=stop,vtt
            backend.preflight_source_sha=source_audio_sha
            backend.preflight_result=None
            lock_busy=False
            with contextlib.ExitStack() as resources:
                def decode(start,end,beam):
                    nonlocal lock_busy
                    if lock_busy:raise LockBusy
                    if stop.is_set():return []
                    if target_decode is not None:
                        return target_decode(start,end,beam)
                    if backend.model is None:
                        try:resources.enter_context(tool.RunLock(tool.APP_ROOT))
                        except tool.UserIssue as error:
                            if error.code=="busy":
                                lock_busy=True
                                raise LockBusy from error
                            raise
                        resources.callback(backend.release)
                        tool.configure_environment(tool.APP_ROOT);backend.prepare();backend.load()
                    import dataclasses,numpy as np
                    from batch_asr import windows
                    lo,hi=round(start*16000),round(end*16000)
                    backend.ct2.set_random_seed(tool.SEED)
                    it,_=backend.model.transcribe(np.array(pcm[lo:hi]),**dict(
                        tool.PARAMS,beam_size=beam,vad_filter=False,condition_on_previous_text=False))
                    local=[dataclasses.asdict(s) for s in it]
                    out=windows.absolute_rows(local,lo,hi)
                    for si,row in enumerate(out):
                        row["_preflight_origin"]=dict(local_model_segments=local,sample_start=lo,sample_end=hi,segment_index=si)
                    return out
                gen,details=backend.preflight_from_original(pcm,iter(rows),dict(info or {}),decoder=decode)
                canonical=list(gen)
            if lock_busy:return result("busy",reason="Другая задача использует ASR; исходник сохранён.")
            proof=backend.preflight_result
            if stop.is_set() or proof["status"]=="cancelled":return result("cancelled")
            if proof["status"]!="ready":
                return result("review_required",reason="Остались неподтверждённые фрагменты; старый архив сохранён.",
                              unresolved=len(proof["unresolved_issue_indices"]))
            if asr_preflight.digest(p)!=source_sha256 or asr_preflight.digest(source)!=source_audio_sha:
                raise EvidenceError("Исходный архив или звук изменились во время проверки.")
            new=_new_archive_name(p.parent,video_id)
            bundle=_render(work,manifest,canonical,details,video_id,source_sha256,proof,new.name)
            prepared_sha=asr_preflight.digest(bundle)
            proof.update(archive_sha256=prepared_sha,source_audio_sha256=source_audio_sha,
                         parent_archive_sha256=source_sha256,model=manifest["model"],
                         original_view_sha256=manifest["files"]["raw/segments.json"]["sha256"])
            if stop.is_set():return result("cancelled")
            bundle.rename(new);ready=new
            if vtt.get("state")=="ok":
                vtt_copy=new.with_name(new.name+".original.iw-orig.vtt")
                with vtt_copy.open("xb") as f:f.write(vtt["_raw"])
                made_caption=vtt_copy
            if stop.is_set() or not asr_preflight.commit_proof(new,proof,stop):
                return result("cancelled")
            if stop.is_set():
                asr_preflight.revoke_fresh_proof(new,prepared_sha)
                return result("cancelled")
            published=True
            return result("ready",zip=new.name,archive_sha256=prepared_sha)
    except LockBusy:
        return result("busy",reason="Другая задача использует ASR; исходник сохранён.")
    except EvidenceError as error:
        return result("cancelled" if stop.is_set() else "review_required",reason=str(error))
    except (tool.UserIssue,ValueError,RuntimeError,TypeError,KeyError,AttributeError,OSError,zipfile.BadZipFile):
        if ready is not None and prepared_sha is not None:
            try:asr_preflight.revoke_fresh_proof(ready,prepared_sha)
            except OSError:pass
        return result("cancelled" if stop.is_set() else "review_required",reason="Не удалось безопасно подтвердить архив и первичные данные.")

    finally:
        # Uncommitted fresh output only; never touch the pre-selected original ZIP,
        # external source, peer revisions, or legacy recording.
        if not published and ready is not None and prepared_sha is not None:
            try:
                if ready!=p and ready.is_file() and asr_preflight.digest(ready)==prepared_sha:
                    asr_preflight.revoke_fresh_proof(ready,prepared_sha)
                    if made_caption is not None:made_caption.unlink(missing_ok=True)
                    ready.unlink()
            except (OSError,KeyError,ValueError):
                pass
