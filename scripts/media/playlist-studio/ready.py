"""Pick finished ASR results without touching the active download/recognition queue."""
import contextlib
import hashlib
import json
import math
import subprocess
import tempfile
import asr_preflight
import os
from pathlib import Path
import queue
import re
import threading
import time
import tkinter as tk
from tkinter import messagebox, ttk
import webbrowser
import zipfile

import archive
import folders
import mentor
import source_revision as revisions
from playlist_view import natural_key


def read_snapshot(path):
    # Checkpoints are swapped atomically by the running worker. FILE_SHARE_DELETE
    # permits its rename even if the viewer happens to be reading at that instant.
    if os.name == "nt":
        import _winapi
        import msvcrt
        handle = _winapi.CreateFile(str(path), 0x80000000, 7, 0, 3, 0x80, 0)
        stream = os.fdopen(msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY), "rb")
    else:
        stream = path.open("rb")
    with stream:
        return json.load(stream)


def checkpoint_zip(root, vid, entry):
    if not archive.VIDEO_ID.fullmatch(vid) or entry.get("status") not in {"done", "review"}:
        return None
    name = entry.get("zip")
    if not isinstance(name, str) or not re.fullmatch(re.escape(vid) + r"_ASR(?:_\d+)?\.zip", name):
        return None
    directory = entry.get("folder") or vid
    if not isinstance(directory, str) or Path(directory).name != directory or directory in (".", ".."):
        return None
    folder = root / directory
    path = folder / name
    if not path.is_file() or folders.linked(folder) or folders.linked(path) or folder.resolve().parent != root.resolve():
        return None
    return path


def completed_zip(root, vid, entry):
    path = checkpoint_zip(root, vid, entry)
    return path if path and asr_preflight.verified_archive(path) else None


def receipt_path(source):
    return source.with_name(source.name + ".legacy-review.json")


def run_identity(run_id):
    return hashlib.sha256(json.dumps(run_id, ensure_ascii=True, separators=(",", ":")).encode("ascii")).hexdigest()


def legacy_parent_from_manifest(manifest):
    if not isinstance(manifest, dict):
        raise ValueError("Неверный манифест ASR ZIP.")
    if "legacy_preflight" not in manifest:
        return None
    meta = manifest["legacy_preflight"]
    parent = meta.get("parent_sha256") if isinstance(meta, dict) else None
    if not isinstance(parent, str) or not re.fullmatch(r"[0-9a-f]{64}", parent):
        raise ValueError("Не указан исходник нового ASR ZIP.")
    return parent


def local_manifest(path):
    with zipfile.ZipFile(path) as z:
        if z.getinfo("manifest.json").file_size > 1024 * 1024:
            raise ValueError("Манифест слишком большой.")
        return json.loads(z.read("manifest.json"))


def resolved_review(source, vid, run_id):
    """Read only a local result pinned to this completed row and original ZIP."""
    try:
        receipt = receipt_path(source)
        if folders.linked(receipt) or receipt.stat().st_size > 8192:
            return None
        d = read_snapshot(receipt)
        if d.get("run_sha256") != run_identity(run_id) or d.get("video_id") != vid:
            return None
        if d.get("parent_archive_sha256") != asr_preflight.digest(source):
            return None
        derived = checkpoint_zip(source.parent.parent, vid,
            {"folder": source.parent.name, "zip": d.get("zip"), "status": "done"})
        if not derived or derived == source or not asr_preflight.verified_archive(derived):
            return None
        if asr_preflight.digest(derived) != d.get("archive_sha256") or not valid_result(derived):
            return None
        proof = read_snapshot(asr_preflight.proof_path(derived))
        if (legacy_parent_from_manifest(local_manifest(derived)) != d["parent_archive_sha256"]
            or proof.get("parent_archive_sha256") != d["parent_archive_sha256"]):
            return None
        return derived
    except (OSError, AttributeError, KeyError, ValueError, TypeError, zipfile.BadZipFile):
        return None


def recorded_runs(root):
    """Read only the app's named run snapshots, not loose ZIP discovery."""
    reports = root / "reports"
    paths = [root / "last-run.json"]
    if reports.is_dir() and not folders.linked(reports):
        paths.extend(sorted((p for p in reports.iterdir()
            if re.fullmatch(r"[0-9]{8}-[0-9]{6}-[0-9]{6}\.json",p.name)),reverse=True))
    for path in paths:
        try:
            if folders.linked(path) or path.stat().st_size > 16*1024*1024:
                continue
            data=read_snapshot(path)
            ids,start=data["ids"],data["started"]
            if (not isinstance(start,str) or not start or not isinstance(ids,list) or
                not ids or len(ids)>5000 or any(not isinstance(x,str) or not archive.VIDEO_ID.fullmatch(x) for x in ids)
                or len(ids)!=len(set(ids)) or not isinstance(data.get("results"),dict)):
                continue
            yield (start,tuple(ids)),data,path
        except (OSError,AttributeError,ValueError,KeyError,TypeError):
            continue


def run_graph(root, videos=None):
    """One visit per report; identical live/report aliases are merged by full run identity."""
    graph={}
    active=None
    for ident, data, filename in recorded_runs(root):
        if filename.name=="last-run.json":
            active=(ident,data)
        for vid,row in data["results"].items():
            if (videos is not None and vid not in videos) or vid not in ident[1] or not isinstance(row,dict):
                continue
            if row.get("status") not in {"done","review"} or not row.get("zip"):
                continue
            records=graph.setdefault(vid,{})
            key=(ident,row.get("folder") or vid,row.get("zip"))
            if not isinstance(key[1],str) or not isinstance(key[2],str):
                continue
            if key in records and records[key] is None:
                continue
            old=records.get(key)
            if old is None:
                records[key]=row
            elif isinstance(old,dict):
                pins={x for x in (old.get("preflight_archive_sha256"),row.get("preflight_archive_sha256")) if isinstance(x,str)}
                if len(pins)>1:
                    records[key]=None
                elif pins and not old.get("preflight_archive_sha256"):
                    records[key]=row
    return active,graph


def archive_parent_pin(path, records):
    sha=asr_preflight.digest(path)
    pins={r.get("preflight_archive_sha256") for r in records if isinstance(r.get("preflight_archive_sha256"),str)}
    if pins and pins!={sha}:return None
    receipt=receipt_path(path)
    if receipt.is_file() or folders.linked(receipt):
        try:
            if folders.linked(receipt) or receipt.stat().st_size>8192:return None
            if read_snapshot(receipt).get("parent_archive_sha256")!=sha:return None
        except (OSError,ValueError,TypeError,AttributeError):
            return None
    return sha


def verdict_for(root,vid,records,*,_choices=None,_ignore_revision=False):
    """Resolve one exact source, never pick an arbitrary file or guess between revisions."""
    by_path={}
    for (ident,folder,name),row in records.items():
        if row is None:
            return (None,None,None,"История запуска противоречива",None,set())
        p=checkpoint_zip(root,vid,row)
        if p:by_path.setdefault(p,[]).append((ident,row))
    known=set(by_path)
    if not known:
        return (None,None,None,"Исходный ZIP из отчёта не найден",None,known)
    try:
        accepted=[]; sources=[]; real_parents={}
        for path,runs in by_path.items():
            if not valid_result(path):
                continue
            sha=archive_parent_pin(path,[r for _,r in runs])
            if sha is None:
                return (None,None,None,"Исходный ZIP заменён или его контрольная сумма не подтверждена",None,known)
            manifest_parent=legacy_parent_from_manifest(local_manifest(path))
            if manifest_parent:
                # A reviewed child only enters through its separately recorded parent.
                continue
            real_parents[path]=sha
            ordered=sorted(runs,key=lambda x:x[0])
            found=[]
            for ident,row in ordered:
                derived=resolved_review(path,vid,ident)
                if derived:found.append((derived,ident,row))
            if found:
                for derived,ident,row in found:
                    known.add(derived)
                    accepted.append((derived,path,ident,row,sha))
            elif asr_preflight.verified_archive(path):
                proof=read_snapshot(asr_preflight.proof_path(path))
                if proof.get("parent_archive_sha256") is None:
                    ident,row=ordered[0]
                    accepted.append((path,path,ident,row,sha))
            held=path.with_name(path.name+".legacy-hold.json")
            note="Требует проверки ASR"
            if held.is_file() and not folders.linked(held) and held.stat().st_size<=8192:
                try:
                    h=read_snapshot(held); all_runs={run_identity(i) for i,_ in ordered}
                    if h.get("parent_archive_sha256")==sha and h.get("run_sha256") in all_runs and isinstance(h.get("reason"),str):
                        note=h["reason"][:145]
                        if (h.get("diagnostic_status")=="saved_local" and
                            re.fullmatch(r"[0-9a-f]{16}-[0-9a-f]{32}",str(h.get("diagnostic_id")))):
                            note+=" · Диагностика сохранена на ПК"
                except (OSError,ValueError,TypeError,AttributeError):
                    pass
            ident,row=ordered[0]
            sources.append((path,ident,row,sha,note))
        if _choices is not None:
            _choices.extend(accepted)
            included={x[1] for x in accepted}
            for path,ident,row,sha,_ in sources:
                if path not in included:
                    _choices.append((path,path,ident,dict(row,revision_source_only=True),sha))
        if not _ignore_revision and revisions.has_state(root,vid):
            try:
                state,_=revisions.read_state(root,vid)
                chosen=revisions.selected(root,vid,
                    lambda p:p in real_parents or any(p==entry[0] for entry in accepted),
                    lambda p:any(p==entry[0] for entry in accepted))
                if chosen:
                    parent=revisions.from_rel(root,state["parent"]["path"])
                    match=next((x for x in accepted if parent in x[:2]),None)
                    if match is not None:
                        _,path,ident,row,_=match
                    else:
                        match=next((x for x in sources if parent==x[0]),None)
                        if match is None:raise revisions.RevisionError("Исходная версия не подтверждена.")
                        path,ident,row,_,_=match
                    known.add(chosen)
                    return (chosen,path,ident,None,dict(row,zip=chosen.name,source_revision_sha256=state["selected_sha256"]),known)
                status=state.get("status") if state else None
                reason={"running":"Ревизия не завершена — передача остановлена",
                        "candidate":"Кандидат проверен технически — подтвердите текст",
                        "held":"Ревизия удержана — требуется сверка"}.get(status,"Ревизия требует сверки")
                return (None,None,None,reason,None,known)
            except (OSError,ValueError,KeyError,TypeError,AttributeError,zipfile.BadZipFile):
                return (None,None,None,"Ревизия изменилась или не подтверждена",None,known)
        accepted_sha={asr_preflight.digest(x[0]) for x in accepted}
        if len(set(real_parents.values()))>1 or len(accepted_sha)>1:
            return (None,None,None,"Несколько разных архивов этой строки; нужна отдельная сверка",None,known)
        if accepted:
            out,path,ident,row,sha=min(accepted,key=lambda x:(x[2],str(x[1]),str(x[0])))
            return (out,path,ident,None,dict(row,zip=out.name),known)
        if sources:
            for path,ident,row,sha,note in sorted(sources,key=lambda x:(x[1],str(x[0]))):
                if source_audio(path,vid):
                    return (None,path,ident,note,dict(row),known)
            return (None,None,None,"Нет подтверждённого исходного аудио",None,known)
    except (OSError,AttributeError,ValueError,KeyError,TypeError,zipfile.BadZipFile):
        pass
    return (None,None,None,"Исходные данные не подтверждены",None,known)


def revision_choices(root,vid):
    """Only exact graph-bound ready archives, even when siblings are ambiguous."""
    _,graph=run_graph(root,{vid})
    choices=[]
    if vid in graph:verdict_for(root,vid,graph[vid],_choices=choices,_ignore_revision=True)
    unique={}
    for x in choices:unique.setdefault(asr_preflight.digest(x[0]),x)
    return list(unique.values())


def revision_authorized(root,vid,path,*,candidate_only=False):
    return any((path==entry[0] and (not candidate_only or not entry[3].get("revision_source_only")))
               or (not candidate_only and path==entry[1]) for entry in revision_choices(root,vid))


def approved_catalog_archive(root,vid):
    _,graph=run_graph(root,{vid})
    if vid not in graph:return None
    return verdict_for(root,vid,graph[vid])[0]


def approved_current_legacy(root, vid, expected_parent=None):
    """Keep compatibility: one proof-bearing derivative with an exact historical parent."""
    _,graph=run_graph(root,{vid})
    if vid not in graph:return None
    ready,source,_,_,_,_=verdict_for(root,vid,graph[vid])
    if not ready or ready==source:return None
    try:
        return ready if expected_parent is None or asr_preflight.digest(source)==expected_parent else None
    except OSError:
        return None


# Source recognition can run directly on a combined video/audio MP4. Keep
# CACHED (audio-only download choices) unchanged, but monitor this exact input.
SOURCE_MEDIA_EXTENSIONS = (*archive.CACHED, "mp4")


def source_audio(source, vid):
    """Return only the original ASR input, never a newly extracted substitute."""
    try:
        source = Path(source)
        if (not isinstance(vid, str) or not archive.VIDEO_ID.fullmatch(vid)
                or not re.fullmatch(re.escape(vid) + r"_ASR(?:_\d+)?\.zip", source.name)
                or folders.linked(source) or folders.linked(source.parent)):
            return None
        manifest = local_manifest(source)
        audio = manifest.get("audio", {})
        expected = audio.get("sha256")
        if not isinstance(expected, str) or not re.fullmatch(r"[0-9a-f]{64}", expected):
            return None
        for ext in SOURCE_MEDIA_EXTENSIONS:
            candidate = source.parent / (vid + "." + ext)
            if (not candidate.is_file() or folders.linked(candidate)
                    or candidate.resolve().parent != source.parent.resolve()):
                continue
            if ext == "mp4":
                # Older audio-only inputs continue to follow their existing
                # digest check. MP4 admission also requires complete decoded
                # PCM provenance pinned to the original container and an
                # actual audio+video stream. No extraction or file mutation.
                pcm = manifest.get("pcm", {})
                duration = audio.get("container_duration_seconds")
                if (manifest.get("completed") is not True
                        or manifest.get("generator_exhausted") is not True
                        or manifest.get("archive_state") != "verified_and_placed"
                        or type(audio.get("bytes")) is not int
                        or audio["bytes"] != candidate.stat().st_size
                        or pcm.get("belongs_to_audio_sha256") != expected
                        or not re.fullmatch(r"[0-9a-f]{64}", str(pcm.get("sha256", "")))
                        or pcm.get("sample_rate") != 16000
                        or pcm.get("channels") != 1
                        or pcm.get("sample_format") != "float32_le"
                        or type(pcm.get("samples")) is not int or pcm["samples"] <= 0
                        or pcm.get("bytes") != pcm["samples"] * 4
                        or type(duration) not in (int, float)
                        or not math.isfinite(duration) or duration <= 0
                        or not archive.duration_matches(pcm["samples"] / 16000, duration)):
                    continue
            if asr_preflight.digest(candidate) != expected:
                continue
            if ext == "mp4" and not archive.valid_file(candidate, video=True, expected_duration=duration):
                continue
            return candidate
    except (OSError, AttributeError, KeyError, TypeError, ValueError,
            RuntimeError, subprocess.SubprocessError, zipfile.BadZipFile):
        pass
    return None


@contextlib.contextmanager
def legacy_review_lock(root):
    # Serialize independent Ready windows without writing the live checkpoint.
    lock = root / ".legacy-review.lock"
    if folders.linked(lock):
        yield False
        return
    with lock.open("a+b") as stream:
        stream.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
            return
        try:
            yield True
        finally:
            if os.name == "nt":
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream, fcntl.LOCK_UN)


def review_progress_form(root):
    """Observational status. Only an actually held lock means active."""
    lock=root/".legacy-review.lock"
    active=None
    if lock.is_file() and not folders.linked(lock):
        try:
            with lock.open("r+b") as f:
                f.seek(0)
                if os.name=="nt":
                    import msvcrt
                    try:msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
                    except PermissionError:active=True
                    except OSError as error:
                        active=True if error.errno in {13,36} else None
                    else:
                        msvcrt.locking(f.fileno(),msvcrt.LK_UNLCK,1);active=False
                else:
                    import fcntl
                    try:fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
                    except BlockingIOError:active=True
                    else:
                        fcntl.flock(f,fcntl.LOCK_UN);active=False
        except OSError:
            pass
    elif not lock.exists():
        active=False
    jpath=root/".legacy-review-progress.json"
    try:
        if folders.linked(jpath) or jpath.stat().st_size>1024*1024:raise ValueError("journal")
        snapshot=read_snapshot(jpath)
        if not isinstance(snapshot,dict) or snapshot.get("schema_version")!=1:raise ValueError("journal")
    except (OSError,ValueError,TypeError):
        snapshot=None
    return active,snapshot


def write_review_progress(root,data):
    dest=root/".legacy-review-progress.json"
    if folders.linked(dest):return
    try:
        archive.save(dest,dict(data,updated_utc=int(time.time())))
    except OSError:
        pass


def valid_result(path):
    try:
        with zipfile.ZipFile(path) as z:
            if z.getinfo("manifest.json").file_size > 1024 * 1024:
                return False
            m = json.loads(z.read("manifest.json"))
            return (m.get("completed") is True and m.get("status") == "completed"
                    and m.get("processing_profile") == "windowed-review"
                    and m.get("archive_name") == path.name
                    and {"raw/segments.json", "raw/windows.jsonl", "review.json", "qc.json"} <= set(z.namelist()))
    except (OSError, KeyError, ValueError, zipfile.BadZipFile, RuntimeError):
        return False


class Batch:
    def __init__(self, data):
        self.review_attempted=set()
        self.data = data
        self.root = archive.directory(data)
        self.items = {item["video_id"]: item for item in data["items"] if not item["reason"]}
        self.ready = {}
        self.legacy = {}
        self.review_selection = set()
        self.notices = {}
        self.unbound_count = None
        self.unbound_checked = 0
        self.checked = {}
        self.selection = set()
        self.run_id = None
        self.total = 0
        self.complete = False
        self.rejected = 0

    def update(self):
        if archive.directory(self.data) != self.root:
            raise ValueError("Папка плейлиста изменилась. Откройте окно заново.")
        active,graph=run_graph(self.root,self.items)
        if not active and not graph:
            raise ValueError("Нет сохранённых отчётов о запусках")
        self.run_id=active[0] if active else None
        latest=active[1].get("results",{}) if active else {}
        self.latest_progress=(sum(1 for v in self.run_id[1] if latest.get(v,{}).get("status") in {"done","review","error"}),len(self.run_id[1])) if active else None
        self.total=len(set(graph)|set(self.run_id[1] if self.run_id else ()))
        self.complete=bool(active and active[1].get("complete") is True)
        done,legacy,bound={},{},set()
        self.review_runs={}
        self.review_signatures={}
        self.review_attempted=set()
        def stamp(file):
            try:
                st=file.stat() if file.is_file() and not folders.linked(file) else None
                return (st.st_size,st.st_mtime_ns,st.st_ino) if st else None
            except OSError:return None
        for vid, records in graph.items():
            signature=[]
            for (ident,folder,name),row in records.items():
                parent=checkpoint_zip(self.root,vid,row) if row else None
                receipt=receipt_path(parent) if parent else None
                derived=None
                if receipt and stamp(receipt):
                    try:
                        if receipt.stat().st_size<=8192:
                            derived=checkpoint_zip(self.root,vid,{"zip":read_snapshot(receipt).get("zip"),"folder":folder,"status":"done"})
                    except (OSError,AttributeError,ValueError,TypeError):
                        pass
                hold=parent.with_name(parent.name+".legacy-hold.json") if parent else None
                signature.append((ident,folder,name,row,parent,stamp(parent) if parent else None,stamp(receipt) if receipt else None,
                                  stamp(hold) if hold else None,stamp(asr_preflight.proof_path(parent)) if parent else None,
                                  tuple(stamp(parent.parent/(vid+"."+ext)) for ext in SOURCE_MEDIA_EXTENSIONS) if parent else None,
                                  derived,stamp(derived) if derived else None,stamp(asr_preflight.proof_path(derived)) if derived else None))
            cached=self.checked.get(vid)
            if revisions.has_state(self.root,vid) or not cached or cached[0]!=signature:
                self.checked[vid]=(signature,verdict_for(self.root,vid,records))
            ready,path,ident,reason,row,seen=self.checked[vid][1];bound.update(seen)
            if ready:
                done[vid]=(ready,row)
            else:
                legacy[vid]=(path, reason if reason and reason.endswith("Диагностика сохранена на ПК") else self.notices.get(vid,reason))
                if path:
                    self.review_runs[vid]=ident
                    if reason!="Требует проверки ASR":
                        self.review_attempted.add(vid)
                    self.review_signatures[vid]=next((z[5] for z in signature if z[4]==path),None)
        self.rejected = len(legacy)
        changed = done != self.ready or legacy != self.legacy
        self.ready, self.legacy = done, legacy
        now = time.monotonic()
        if changed or self.unbound_count is None and self.unbound_checked == 0 or now-self.unbound_checked >= 15:
            self.unbound_checked = now
            try:
                count = sum(1 for folder in self.root.iterdir() if folder.is_dir() and not folders.linked(folder)
                            for file in folder.glob("*_ASR*.zip")
                            if file not in bound and file.is_file() and not folders.linked(file)
                            and re.fullmatch(r"[A-Za-z0-9_-]{11}_ASR(?:_\d+)?\.zip", file.name))
            except OSError:
                count = None
            changed = changed or count != self.unbound_count
            self.unbound_count = count
        self.selection.intersection_update(done)
        self.review_selection.intersection_update(vid for vid, (path, _) in legacy.items() if path)
        return changed

    def freeze(self):
        # Never silently reduce the user's selection after a refresh.
        wanted = set(self.selection)
        prior=self.run_id
        pinned={vid:(self.ready[vid][0],asr_preflight.digest(self.ready[vid][0])) for vid in wanted if vid in self.ready}
        self.update()
        if (not wanted or not wanted.issubset(self.ready) or any(
                pinned.get(vid)!=(self.ready[vid][0],asr_preflight.digest(self.ready[vid][0])) for vid in wanted) or prior and prior!=self.run_id and
            not any(ident==prior for ident,_,_ in recorded_runs(self.root))):
            raise ValueError("Состав изменился. Проверьте выбранные архивы.")
        items = tuple(item for vid, item in self.items.items() if vid in wanted)
        return items, {vid: self.ready[vid] for vid in wanted}

    def freeze_reviews(self):
        wanted = set(self.review_selection)
        prior={vid:(self.legacy.get(vid,(None,))[0],self.review_signatures.get(vid)) for vid in wanted}
        self.update()
        if (not wanted or wanted != self.review_selection or
            any(prior[vid]!=(self.legacy[vid][0],self.review_signatures.get(vid)) for vid in wanted)):
            raise ValueError("Состав изменился. Снова выберите архивы для проверки.")
        return tuple((vid, p, asr_preflight.digest(p), self.review_runs[vid]) for vid in self.items if vid in wanted
                     for p, _ in [self.legacy[vid]])


def review_selected(root, run_id, selection, stop, notify, runner=None):
    """Explicit local review only. Never import, send or call full ASR."""
    if runner is None:
        from legacy_preflight import review_legacy as runner
    verdicts = {}
    last_probe = None
    progress={"schema_version":1,"run_sha256":run_identity(run_id),"selection_size":len(selection),
              "state":"running","target_video_id":None,"ready":0,"held":0,"checked":0}

    def current(vid,source,ident):
        _,graph=run_graph(root,{vid})
        records=graph.get(vid,{})
        if not any(ref==ident and row and checkpoint_zip(root,vid,row)==source for (ref,_,_),row in records.items()):
            return False
        verdict=verdict_for(root,vid,records)
        return (verdict[1]==source and verdict[2] is not None) or verdict[3]=="Нет подтверждённого исходного аудио"

    with legacy_review_lock(root) as acquired:
        if not acquired:
            return dict.fromkeys((entry[0] for entry in selection), "Другая локальная проверка уже запущена")
        write_review_progress(root,progress)
        for i, entry in enumerate(selection,1):
            vid,source,parent_sha=entry[:3]
            bound_run=entry[3] if len(entry)==4 else run_id
            if stop.is_set():
                break
            progress.update(target_video_id=vid,target_run_sha256=run_identity(bound_run))
            write_review_progress(root,progress)
            result, derived, committed = None, None, False
            reused=False

            def abandon_fresh_proof():
                if not result or not derived or derived == source or result.get("parent_archive_sha256") != parent_sha:
                    return
                sha = result.get("archive_sha256")
                try:
                    if isinstance(sha, str) and re.fullmatch(r"[0-9a-f]{64}", sha) and asr_preflight.digest(derived) == sha:
                        asr_preflight.revoke_fresh_proof(derived, sha)
                except (OSError, ValueError):
                    pass

            try:
                if not current(vid, source, bound_run):
                    verdicts[vid] = "Партия изменилась; архив не проверен"
                    continue
                if asr_preflight.digest(source) != parent_sha:
                    verdicts[vid] = "Исходный ZIP заменён после выбора; выберите заново"
                    continue
                if approved_catalog_archive(root,vid) is not None:
                    verdicts[vid] = "Уже проверен"
                    reused=True
                    continue
                audio = source_audio(source, vid)
                if not audio:
                    verdicts[vid] = "Нет подходящего исходного аудио на ПК"
                    continue
                if last_probe is not None and stop.wait(max(0, 5 - (time.monotonic() - last_probe))):
                    break
                notify(f"Проверка {i} из {len(selection)} …")
                last_probe = time.monotonic()
                result = runner(source, audio, vid, source_sha256=parent_sha, stop=stop, notify=notify)
                status = result.get("status")
                derived = checkpoint_zip(root, vid, {"folder": source.parent.name, "zip": result.get("zip"), "status":"done"})

                if stop.is_set() or status == "cancelled":
                    abandon_fresh_proof()
                    verdicts[vid] = "Проверка отменена"
                    break
                if status != "ready":
                    reason = result.get("reason")
                    detail = reason.strip()[:145] if isinstance(reason, str) else ""
                    if status == "review_required" and detail:
                        verdicts[vid] = detail
                    else:
                        verdicts[vid] = REVIEW_STATUS.get(status, "Нужна отдельная сверка исходника")
                    if status=="review_required" and not stop.is_set() and current(vid,source,bound_run) and asr_preflight.digest(source)==parent_sha:
                        hold_path=source.with_name(source.name+".legacy-hold.json")
                        if not folders.linked(hold_path):
                            hold={"parent_archive_sha256":parent_sha,"run_sha256":run_identity(bound_run),"reason":verdicts[vid]}
                            for field in ("diagnostic_id","diagnostic_status"):
                                value=result.get(field)
                                if isinstance(value,str) and re.fullmatch(r"[\w.-]{1,120}",value):
                                    hold[field]=value
                            archive.save(hold_path,hold)
                    if status in {"provider_paused", "network_paused", "busy"}:
                        break
                    continue
                if (not derived or derived == source or not valid_result(derived)
                    or result.get("parent_archive_sha256") != parent_sha or not asr_preflight.verified_archive(derived)
                    or result.get("archive_sha256") != asr_preflight.digest(derived)
                    or legacy_parent_from_manifest(local_manifest(derived)) != parent_sha
                    or read_snapshot(asr_preflight.proof_path(derived)).get("parent_archive_sha256") != parent_sha
                    or asr_preflight.digest(source) != parent_sha or not current(vid, source, bound_run)):
                    verdicts[vid] = "Исходник изменился или новый архив не подтверждён"
                    continue
                record = dict(video_id=vid, run_sha256=run_identity(bound_run), zip=derived.name,
                              parent_archive_sha256=parent_sha, archive_sha256=result["archive_sha256"])
                f = tempfile.NamedTemporaryFile(dir=source.parent, prefix=".legacy-review-", delete=False)
                tmp = Path(f.name)
                try:
                    with f:
                        f.write(json.dumps(record).encode("utf-8"))
                    if stop.is_set():
                        abandon_fresh_proof()
                        verdicts[vid] = "Проверка отменена"
                        break
                    receipt = receipt_path(source)
                    os.replace(tmp, receipt)
                    try:
                        if stop.is_set() or not current(vid, source, bound_run) or asr_preflight.digest(source) != parent_sha:
                            receipt.unlink(missing_ok=True)
                            if stop.is_set():
                                verdicts[vid] = "Проверка отменена"
                                break
                            verdicts[vid] = "Партия или исходный ZIP изменились; отметка готовности не сохранена"
                            continue
                    except (OSError, ValueError, KeyError, TypeError):
                        receipt.unlink(missing_ok=True)
                        raise
                finally:
                    tmp.unlink(missing_ok=True)
                committed = True
                verdicts[vid] = "Готов к передаче"
            except (OSError, AttributeError, ValueError, KeyError, RuntimeError, TypeError):
                verdicts[vid] = "Не удалось подтвердить архив; исходник сохранён"
            finally:
                if not committed:
                    abandon_fresh_proof()
                if vid in verdicts and verdicts[vid]!="Проверка отменена":
                    progress["checked"]+=1
                    progress["ready" if committed or reused else "held"]+=1
                write_review_progress(root,progress)
        progress.update(target_video_id=None,state=("cancelled" if stop.is_set() else
                        "completed" if progress["checked"]==len(selection) else "paused"))
        write_review_progress(root,progress)
    return verdicts


REVIEW_STATUS = {
    "review_required": "Остались спорные места ASR",
    "provider_paused": "YouTube ограничил доступ; проверка приостановлена",
    "network_paused": "YouTube ограничил доступ; проверка приостановлена",
    "network_review_required": "Не удалось получить данные YouTube",
    "inventory_unknown": "Не удалось проверить список субтитров",
    "original_track_present": "Исходная дорожка есть, но недоступна",
    "alternative_hebrew_track_present": "Найдена другая дорожка на иврите",
    "busy": "Распознавание занято; повторите в свободное время",
    "invalid_source": "Не подтверждён исходный ZIP или аудио",
    "vtt_invalid": "Субтитры получены, но не прошли проверку",
    "vtt_no_word_anchors": "Субтитры не содержат достаточно точных меток",
}


def duration(seconds):
    mins, sec = divmod(int(seconds or 0), 60)
    return (f"{mins//60}:" if mins >= 60 else "") + f"{mins%60:02d}:{sec:02d}"


SITE_TERMINAL={"published","delivered"}
SITE_INACTIVE={None,"stored","cancelled","declined","failed_publish"}

def site_states(received):
    if not isinstance(received,dict) or not received:return set()
    rows=received.get("revisions")
    if not isinstance(rows,list):rows=[received]
    return {x["status"] for x in rows if isinstance(x,dict) and isinstance(x.get("status"),str)}

def site_label(received,fresh,archive_sha=None):
    statuses=site_states(received)
    if not statuses:
        return "Нет записи на сайте" if fresh and not received else "Статус не подтверждён"
    if archive_sha:
        exact=mentor.exact_receipt(received,archive_sha)
        if exact.get("status")=="multiple_server_revisions":
            prefix="Другая/неясная версия"
        else:
            statuses={exact.get("status")} if exact.get("status") else statuses
            prefix=""
    else:
        prefix=""
    order=("published","delivered","dot_taken","asr_ready","waiting","stored")
    state=next((st for st in order if st in statuses),sorted(statuses)[0])
    title={"published":"Опубликовано","delivered":"Доставлено","stored":"В архиве сайта",
           "dot_taken":"У агента"}.get(state,mentor.LABELS.get(state,"Есть запись на сайте"))
    result=f"{prefix}: {title}" if prefix else title
    return result if fresh else "Последнее: "+result

def review_partition(visible,local,attempted,remote,fresh):
    """Automatic selection never treats missing website information as free."""
    initial,retry,terminal,unknown=set(),set(),set(),set()
    for vid in visible:
        if not local.get(vid,(None,))[0]:continue
        states=site_states(remote.get(vid))
        if states&SITE_TERMINAL:
            terminal.add(vid);continue
        if not fresh:
            unknown.add(vid);continue
        if vid in attempted or states-SITE_INACTIVE:
            retry.add(vid)
        else:
            initial.add(vid)
    return initial,retry,terminal,unknown


class ReadyWindow:
    def __init__(self, win, data, token, connection=None):
        self.win, self.connection, self.token = win, connection, token
        self.batch = Batch(data)
        self.closed = self.sending = self.checking = self.offline = False
        self.review_stop = None
        self.last_update = self.last_status = 0
        self.remote = dict(connection.receipts) if connection else {}
        self.confirmed = bool(connection and connection.linked)
        self.remote_checked_at=None
        self.display_remote_fresh=False
        self.messages = queue.Queue()
        self.visible = []
        self.sort = "index"
        self.reverse = False
        self.err = ""
        self.query = tk.StringVar(master=win)
        self.unbound = tk.StringVar(master=win)
        self.note = tk.StringVar(master=win, value="Передача ZIP не прерывает распознавание. Задание подтверждается на сайте.")
        self.count = tk.StringVar(master=win)
        self.chosen = tk.StringVar(master=win)
        self.item_detail=tk.StringVar(master=win,value="Выберите строку, чтобы прочитать причину целиком.")
        win.title("Готовые ASR · LinguistPro")
        win.geometry("1050x675")
        win.minsize(820, 500)
        win.protocol("WM_DELETE_WINDOW", self.close)
        panel = ttk.Frame(win, padding=(20, 15))
        panel.pack(fill="both", expand=True)
        head = ttk.Frame(panel)
        head.pack(fill="x")
        ttk.Label(head, text="Готовые ASR", font=("Segoe UI", 18, "bold")).pack(side="left")
        ttk.Label(head, textvariable=self.count, font=("Segoe UI", 11, "bold"), foreground="#006758").pack(side="right")
        ttk.Label(panel, text=data["title"][:85], foreground="#486364").pack(anchor="w", pady=(1,12))
        tools = ttk.Frame(panel)
        tools.pack(fill="x", pady=(0,9))
        ttk.Label(tools, text="Поиск").pack(side="left", padx=(0,8))
        ttk.Entry(tools, textvariable=self.query, width=20).pack(side="left", fill="x", expand=True, padx=(0,8))
        self.pick = ttk.Button(tools, text="Выбрать без задания", command=self.select_free)
        self.pick.pack(side="left", padx=(0,7))
        self.clear = ttk.Button(tools, text="Снять выбор", command=self.clear_selection)
        self.clear.pack(side="left", padx=(0,7))
        self.refresh = ttk.Button(tools, text="Обновить", command=self.reload)
        self.refresh.pack(side="left", padx=(0,7))
        review_tools=ttk.Frame(panel)
        review_tools.pack(fill="x",pady=(0,7))
        self.pick_review=ttk.Button(review_tools,text="На первичную проверку",command=self.select_all_eligible_reviews)
        self.pick_review.pack(side="left",padx=(0,7))
        self.pick_retry=ttk.Button(review_tools,text="Выбрать на повтор",command=self.select_retries)
        self.pick_retry.pack(side="left",padx=(0,7))
        self.review_button = ttk.Button(review_tools, text="Проверить выбранные", command=self.begin_review)
        self.review_button.pack(side="left", padx=(0,5))
        self.pick_best_available=ttk.Button(review_tools,text="Выбрать до 10 с сомнениями",command=self.select_best_available)
        self.pick_best_available.pack(side="left",padx=(0,5))
        self.best_available_button=ttk.Button(review_tools,text="Передать с остаточными сомнениями",command=self.start_best_available)
        self.best_available_button.pack(side="left",padx=(0,5))
        self.cancel_review_button = ttk.Button(review_tools, text="Отменить проверку", command=self.cancel_review)
        self.cancel_review_button.pack(side="left")
        self.revision_button=ttk.Button(review_tools,text="Ревизии ASR…",command=self.open_revisions)
        self.revision_button.pack(side="left",padx=(8,0))
        self.targeted_button=ttk.Button(review_tools,text="Точечная сверка…",command=self.open_targeted)
        self.targeted_button.pack(side="left",padx=(8,0))
        ttk.Label(panel, text="Готовые к передаче и архивы, требующие проверки, показаны вместе. Проверка ничего не отправляет.",
                  foreground="#486364").pack(anchor="w", pady=(0,5))
        table = ttk.Frame(panel)
        table.pack(fill="both",expand=True)
        columns = ("mark","index","title","duration","status","site")
        tree = self.tree = ttk.Treeview(table, show="headings", columns=columns, height=3, selectmode="browse")
        scroll = ttk.Scrollbar(table, orient="vertical", command=tree.yview)
        scroll.pack(side="right", fill="y")
        tree.pack(fill="both", expand=True)
        tree.configure(yscrollcommand=scroll.set)
        self.titles = dict(index="№",title="Видео",duration="Время",status="На ПК",site="На сайте")
        for name,size in zip(columns,(44,50,305,65,215,200)):
            tree.column(name,width=size,stretch=name=="title",anchor="w" if name in ("title","status","site") else "center")
            if name!="mark":
                tree.heading(name, anchor="w" if name in ("title","status","site") else "center",command=lambda k=name:self.sort_by(k))
        tree.tag_configure("picked", background="#dff3eb", foreground="#006758")
        tree.tag_configure("assigned", foreground="#607777")
        tree.tag_configure("legacy", foreground="#884f19")
        tree.bind("<ButtonRelease-1>",lambda e:self.toggle(tree.identify_row(e.y)) if tree.identify_region(e.x,e.y)=="cell" and tree.identify_column(e.x)=="#1" else None)
        tree.bind("<<TreeviewSelect>>",lambda _:self.show_detail(tree.focus()))
        tree.bind("<space>",lambda e:self.toggle(tree.focus()))
        self.query.trace_add("write",lambda *_:self.render())
        footer = ttk.Frame(panel)
        footer.pack(fill="x",pady=(12,8))
        ttk.Label(footer,textvariable=self.chosen,font=("Segoe UI",11,"bold"),foreground="#006758").pack(side="left")
        self.actions = []
        for mode,label in [("assign","Создать задание"),("course","Собрать курс"),("store","Только в архив")]:
            action=ttk.Button(footer,text=label,command=lambda m=mode:self.start(m),
                              style="Main.TButton" if mode=="assign" else "TButton")
            action.pack(side="right",padx=(6,0))
            self.actions.append(action)
        self.review_progress_label=tk.StringVar(value="")
        ttk.Label(panel,textvariable=self.item_detail,foreground="#284f47",wraplength=820,justify="left").pack(anchor="w")
        ttk.Label(panel,textvariable=self.review_progress_label,foreground="#486364",wraplength=780,justify="left").pack(anchor="w")
        ttk.Label(panel,textvariable=self.unbound,foreground="#884f19",wraplength=780,justify="left").pack(anchor="w")
        ttk.Label(panel,textvariable=self.note,foreground="#486364",wraplength=780,justify="left").pack(anchor="w")
        self.poll()

    def remote_fresh(self):
        return (self.confirmed and not self.offline and self.remote_checked_at is not None and
                0<=time.monotonic()-self.remote_checked_at<75)

    def no_task(self,vid):
        return self.remote_fresh() and not (site_states(self.remote.get(vid))-SITE_INACTIVE)

    def label(self,vid):
        if vid in self.batch.legacy:return self.batch.legacy[vid][1]
        return "Готов к передаче" if vid in self.batch.ready else "Нет подтверждённого ZIP"

    def site(self,vid):
        ready=self.batch.ready.get(vid)
        digest=None
        if ready:
            try:digest=read_snapshot(asr_preflight.proof_path(ready[0])).get("archive_sha256")
            except (OSError,TypeError,ValueError,AttributeError):pass
        return site_label(self.remote.get(vid),self.remote_fresh(),digest)

    def review_groups(self):
        return review_partition(self.visible,self.batch.legacy,self.batch.review_attempted,self.remote,self.remote_fresh())

    def show_detail(self,vid):
        if vid not in self.batch.ready and vid not in self.batch.legacy:
            self.item_detail.set("Выберите строку, чтобы прочитать причину целиком.")
            return
        self.item_detail.set(f"На ПК: {self.label(vid)} · На сайте: {self.site(vid)}")

    def open_revisions(self):
        vid=self.tree.focus()
        if not vid or self.sending or self.review_stop is not None:return
        if not self.remote_fresh() or self.remote.get(vid):
            messagebox.showinfo("Ревизии ASR","Требуется свежий статус сайта без переданного архива. Уже переданные задания исправляются только на сайте владельцем.",parent=self.win)
            return
        root=self.batch.root
        try:
            choices=revision_choices(root,vid)
            state,token=revisions.read_state(root,vid)
            if not choices:raise ValueError("Нет подтверждённого исходника.")
        except (OSError,ValueError,KeyError,TypeError,zipfile.BadZipFile) as e:
            messagebox.showerror("Ревизии ASR",str(e),parent=self.win);return
        dlg=tk.Toplevel(self.win);dlg.title("Версии ASR — "+vid);dlg.geometry("900x640")
        dlg.transient(self.win);dlg.grab_set()
        frame=ttk.Frame(dlg,padding=12);frame.pack(fill="both",expand=True)
        ttk.Label(frame,text=self.batch.items[vid]["title"],wraplength=850).pack(anchor="w")
        ttk.Label(frame,text="Исходники не удаляются. Техническая проверка не подтверждает правильность текста на слух.",wraplength=850).pack(anchor="w")
        ttk.Label(frame,text="Статус: "+(state["status"] if state else "нет новой ревизии")+
                    (" — "+state.get("hold_reason","") if state and state.get("hold_reason") else ""),wraplength=850).pack(anchor="w")
        names=[entry[0].name+" — "+asr_preflight.digest(entry[0])+(" — удержан" if entry[3].get("revision_source_only") else " — технически готов") for i,entry in enumerate(choices)]
        option=tk.StringVar(value=names[0])
        profile=tk.StringVar(value="full-v3")
        ttk.Label(frame,text="Модель новой ревизии (не влияет на сохранённый оригинал)").pack(anchor="w")
        from revision_runner import FULL_PROFILE
        from batch_asr import tool as revision_tool
        profiles=(FULL_PROFILE,"turbo") if callable(getattr(revision_tool,"model_spec_for",None)) else (FULL_PROFILE,)
        ttk.Combobox(frame,textvariable=profile,values=profiles,state="readonly",width=14).pack(anchor="w")
        ttk.Combobox(frame,textvariable=option,values=names,state="readonly",width=100).pack(fill="x",pady=8)
        preview=tk.Text(frame,wrap="word",height=15);preview.pack(fill="both",expand=True)
        bar=ttk.Frame(frame);bar.pack(fill="x",pady=8)
        def auth(p):return revision_authorized(root,vid,p)
        def ready_auth(p):return revision_authorized(root,vid,p,candidate_only=True)
        def selected_entry():return choices[names.index(option.get())]
        def show_rows(path):
            with zipfile.ZipFile(path) as z:
                data=json.loads(z.read("raw/segments.json"))
                rows=data["segments"] if isinstance(data,dict) else data
                return [f'{r["start"]:.2f}–{r["end"]:.2f}  {r["text"].strip()}\n' for r in rows]
        def render_preview(*_):
            preview.configure(state="normal");preview.delete("1.0","end")
            try:
                if state and state.get("candidate") and not state.get("existing"):
                    import difflib
                    old=revisions.from_rel(root,state["parent"]["path"])
                    new=revisions.from_rel(root,state["candidate"]["path"])
                    preview.insert("end","Исходник: "+state["parent"]["sha256"]+"\nКандидат: "+state["candidate"]["sha256"]+"\nМодель: "+state.get("model_profile","") + "\n\n")
                    preview.insert("end","".join(difflib.unified_diff(show_rows(old),show_rows(new),fromfile="Исходник",tofile="Кандидат")))
                else:
                    preview.insert("end","".join(show_rows(selected_entry()[0])))
            except (OSError,ValueError,KeyError,zipfile.BadZipFile,TypeError) as e:preview.insert("end",str(e))
            preview.configure(state="disabled")
        option.trace_add("write",render_preview);render_preview()
        def guarded_remote():
            if not self.remote_fresh() or self.remote.get(vid):raise ValueError("Статус сайта изменился. Обновите список.")
        def work_attempt(d,cas):
            dlg.destroy()
            self.batch.selection.discard(vid);self.batch.review_selection.discard(vid)
            self.review_stop=stop=threading.Event()
            self.note.set("Новая локальная ревизия ASR; исходники сохранены.")
            self.batch.checked.clear();self.counts()
            def work():
                try:
                    with revisions.guard(root,vid,operation=d["operation_id"]):
                        _,current=revisions.read_state(root,vid)
                        if current!=cas:raise ValueError("Операция ревизии устарела.")
                        try:
                            from revision_runner import make_revision
                            parent=revisions.from_rel(root,d["parent"]["path"])
                            audio=revisions.from_rel(root,d["audio_path"])
                            make_revision(audio,parent,vid,stop,lambda msg:self.messages.put(("note",msg)),
                                d["model_profile"],output_dir=revisions.from_rel(root,d["output_dir"]),
                                expected_parent_archive_sha256=d["parent"]["sha256"],
                                vtt=parent.with_name(parent.name+".original.iw-orig.vtt") if d["parent"].get("caption_sha256") else None)
                        except (OSError,ValueError,RuntimeError,ImportError,TypeError,KeyError):
                            # A crashed or incomplete runner cannot authorize transfer.
                            pass
                        result,_=revisions.complete(root,vid,cas,auth,cancelled=stop.is_set())
                        msg="Технический кандидат готов; откройте «Ревизии ASR» и проверьте текст." if result["status"]=="candidate" else "Ревизия удержана. Исходник сохранён."
                except (OSError,ValueError,KeyError,TypeError) as e:msg=str(e)
                self.messages.put(("revision_done",msg))
            threading.Thread(target=work,daemon=True).start()
        def start_new():
            try:
                guarded_remote()
                selected=selected_entry()[0]
                source=source_audio(selected,vid)
                if not source:raise ValueError("Не найден исходный аудиофайл с точной контрольной суммой.")
                if not messagebox.askyesno("Новая ревизия","Начать полное повторное распознавание выбранного исходника? До подтверждения результата передача этого видео будет заблокирована.",parent=dlg):return
                d,cas=revisions.begin(root,vid,selected,source,token,authorized_parent=auth,reason="Нужна сверка исходного текста", expected_parent_sha=choice_hashes[names.index(option.get())],profile=profile.get())
                work_attempt(d,cas)
            except (OSError,ValueError,KeyError,TypeError,zipfile.BadZipFile) as e:messagebox.showerror("Ревизии ASR",str(e),parent=dlg)
        def resume():
            try:guarded_remote();work_attempt(state,token)
            except (OSError,ValueError,KeyError,TypeError) as e:messagebox.showerror("Ревизии ASR",str(e),parent=dlg)
        def confirm():
            try:
                guarded_remote()
                sha=state["candidate"]["sha256"]
                if not messagebox.askyesno("Подтвердить выбранную версию","Я сверил исправленные реплики и границы с оригинальным видео. Выбрать именно эту версию?\n"+sha,parent=dlg):return
                revisions.confirm(root,vid,token,sha,auth)
                dlg.destroy();self.batch.checked.clear();self.reload()
            except (OSError,ValueError,KeyError,TypeError,zipfile.BadZipFile) as e:messagebox.showerror("Ревизии ASR",str(e),parent=dlg)
        def choose_sibling():
            try:
                guarded_remote()
                entry=selected_entry();candidate,parent=entry[:2];audio=source_audio(parent,vid)
                if not audio:raise ValueError("Не найден точный оригинальный звук.")
                sha=choice_hashes[names.index(option.get())]
                if not messagebox.askyesno("Выбрать версию","Я проверил текст и границы выбранной версии по оригиналу. Выбрать именно этот SHA?\n"+sha,parent=dlg):return
                revisions.select_existing(root,vid,token,parent,candidate,audio,auth,ready_auth,expected_candidate_sha=sha)
                dlg.destroy();self.batch.checked.clear();self.reload()
            except (OSError,ValueError,KeyError,TypeError,zipfile.BadZipFile) as e:messagebox.showerror("Ревизии ASR",str(e),parent=dlg)
        previous={}
        if state and state["status"]!="running":
            for h in state.get("history",[]):
                c=h.get("candidate",{})
                if h.get("status") in {"candidate","selected"} and not h.get("existing") and c.get("sha256"):
                    label=f'{h.get("model_profile","full-v3")} | {c["sha256"]}'
                    previous[label]=h
        if previous:
            prior_choice=tk.StringVar(value=next(iter(previous)))
            ttk.Label(frame,text="Прежние технические кандидаты (требуют явной повторной сверки)").pack(anchor="w")
            ttk.Combobox(frame,textvariable=prior_choice,values=list(previous),state="readonly").pack(fill="x")
            def show_prior():
                try:
                    h=previous[prior_choice.get()]
                    old=revisions.from_rel(root,h["parent"]["path"]);new=revisions.from_rel(root,h["candidate"]["path"])
                    if asr_preflight.digest(new)!=h["candidate"]["sha256"]:raise ValueError("Контрольная сумма прежней версии изменилась.")
                    import difflib
                    preview.configure(state="normal");preview.delete("1.0","end")
                    preview.insert("end",prior_choice.get()+"\n"+"".join(difflib.unified_diff(show_rows(old),show_rows(new),fromfile="Исходник",tofile="Кандидат")))
                    preview.configure(state="disabled");return True
                except (OSError,ValueError,KeyError,zipfile.BadZipFile,TypeError) as e:messagebox.showerror("Ревизии ASR",str(e),parent=dlg);return False
            def choose_prior():
                try:
                    guarded_remote()
                    h=previous[prior_choice.get()]
                    if not show_prior():return
                    if not messagebox.askyesno("Повторная сверка","Я проверил текст и границы этой прежней версии по аудио. Выбрать именно этот SHA?\n"+h["candidate"]["sha256"],parent=dlg):return
                    revisions.reselect_previous(root,vid,token,h["operation_id"],h["candidate"]["sha256"],auth)
                    dlg.destroy();self.batch.checked.clear();self.reload()
                except (OSError,ValueError,KeyError,zipfile.BadZipFile,TypeError) as e:messagebox.showerror("Ревизии ASR",str(e),parent=dlg)
            ttk.Button(frame,text="Показать прежний кандидат",command=show_prior).pack(anchor="w")
            ttk.Button(frame,text="Выбрать проверенный прежний кандидат",command=choose_prior).pack(anchor="w")
        def preserve_prior():
            try:
                if not messagebox.askyesno("Сохранить исходник","Сохранить прежний архив без передачи и снять выбор новой версии?",parent=dlg):return
                revisions.keep_prior(root,vid,token,auth)
                dlg.destroy();self.batch.checked.clear();self.reload()
            except (OSError,ValueError,KeyError,TypeError,zipfile.BadZipFile) as e:messagebox.showerror("Ревизии ASR",str(e),parent=dlg)
        if state and state["status"] in {"running","candidate","selected"} and not state.get("existing"):
            ttk.Button(bar,text="Сохранить прежний (без передачи)",command=preserve_prior).pack(side="left")
        ttk.Button(bar,text="Открыть оригинал YouTube",command=lambda:webbrowser.open_new_tab("https://www.youtube.com/watch?v="+vid)).pack(side="left")
        if state and state["status"]=="running":
            ttk.Button(bar,text="Возобновить / проверить результат",command=resume).pack(side="right")
        elif state and state["status"]=="candidate":
            ttk.Button(bar,text="Подтвердить кандидата",command=confirm).pack(side="right")
        elif not state and sum(not x[3].get("revision_source_only") for x in choices)>1:
            ttk.Button(bar,text="Выбрать эту проверенную версию",command=choose_sibling).pack(side="right")
        if not state or state["status"]!="running":
            ttk.Button(bar,text="Новая ревизия",command=start_new).pack(side="right",padx=6)

    def open_targeted(self):
        from targeted_dialog import open_dialog
        open_dialog(self)

    def sort_by(self,key):
        self.reverse=not self.reverse if self.sort==key else False
        self.sort=key
        self.render()

    def counts(self):
        b=self.batch
        eligible=sum(1 for vid,(path,_) in b.legacy.items() if path and not (site_states(self.remote.get(vid))&SITE_TERMINAL))
        missing=sum(1 for path,reason in b.legacy.values() if not path and "не найден" in (reason or ""))
        other=sum(1 for path,reason in b.legacy.values() if not path and "не найден" not in (reason or ""))
        self.count.set(f"На ПК проверено {len(b.ready)} · Осталось локально {eligible}" +
                       (f" · Запуск {b.latest_progress[0]}/{b.latest_progress[1]}" if getattr(b,"latest_progress",None) else ""))
        details=[]
        if missing:details.append(f"ZIP из отчёта не найден: {missing}.")
        if other:details.append(f"Нужна сверка источника: {other}. Причина указана в строке.")
        if b.unbound_count:details.append(f"ZIP вне отчёта: {b.unbound_count}. Не проверяем и не удаляем.")
        if not self.remote_fresh():details.append("Статусы сайта не подтверждены; массовый выбор приостановлен.")
        self.unbound.set(" ".join(details))
        secs=sum(b.items[v]["duration_sec"] or 0 for v in b.selection)
        self.chosen.set(f"К передаче {len(b.selection)}  ·  {duration(secs)}  /  На проверку {len(b.review_selection)}")
        own_review=self.review_stop is not None
        reviewing=own_review or getattr(self,"external_review_active",False)
        allowed = not reviewing and not self.sending and not self.err and self.remote_fresh() and not (self.connection and self.connection.syncing)
        for button in self.actions:
            button.configure(state="normal" if allowed and b.selection else "disabled")
        available=sum(1 for v in self.visible if v in b.ready and self.no_task(v))
        self.pick.configure(text=f"Выбрать без задания ({available})",state="normal" if allowed and available else "disabled")
        initial,retry,_,_=self.review_groups()
        review_select=not reviewing and not self.sending and not self.err
        self.pick_review.configure(text=f"На первичную проверку ({len(initial)})",state="normal" if initial and review_select else "disabled")
        self.pick_retry.configure(text=f"Выбрать на повтор ({len(retry)})",state="normal" if retry and review_select else "disabled")
        self.clear.configure(state="normal" if (b.selection or b.review_selection) and not self.sending and not reviewing else "disabled")
        self.review_button.configure(state="normal" if b.review_selection and not reviewing and not self.sending and not self.err else "disabled")
        self.cancel_review_button.configure(state="normal" if own_review and not self.review_stop.is_set() else "disabled")
        self.pick_best_available.configure(state="normal" if allowed and any(self.best_available_candidate(v) for v in self.visible) else "disabled")
        self.best_available_button.configure(state="normal" if allowed and 1<=len(b.review_selection)<=10 else "disabled")
        if hasattr(self,"revision_button"):
            focus=self.tree.focus()
            self.revision_button.configure(state="normal" if allowed and focus and (focus in b.ready or focus in b.legacy) and not self.remote.get(focus) else "disabled")
            self.targeted_button.configure(state="normal" if review_select and focus and (focus in b.ready or focus in b.legacy) else "disabled")

    def values(self,vid):
        item=self.batch.items[vid]
        legacy = self.batch.legacy.get(vid)
        picked=vid in self.batch.selection or vid in self.batch.review_selection
        terminal=bool(site_states(self.remote.get(vid))&SITE_TERMINAL)
        mark="☑" if picked else ("—" if terminal or legacy and not legacy[0] else "☐")
        return dict(values=(mark,item["index"],item["title"],duration(item.get("duration_sec")),self.label(vid),self.site(vid)),
                    tags=("picked" if picked else "legacy" if legacy else "assigned" if not self.no_task(vid) else "",))

    def render(self):
        tree,b=self.tree,self.batch
        before=tree.yview()[0]
        focus=tree.focus()
        needle=self.query.get().casefold().strip()
        self.visible=[v for v,x in b.items.items() if (v in b.ready or v in b.legacy) and needle in f"{x['index']} {x['title']}".casefold()]
        def key(vid):
            item=b.items[vid]
            if self.sort=="status":return self.label(vid)
            if self.sort=="site":return self.site(vid)
            if self.sort=="title":return natural_key(item["title"])
            if self.sort=="duration":return item.get("duration_sec") or 0
            return item["index"]
        self.visible.sort(key=key,reverse=self.reverse)
        for k,title in self.titles.items():
            tree.heading(k,text=title+"  "+("↕" if self.sort!=k else "↓" if self.reverse else "↑"))
        tree.delete(*tree.get_children())
        for vid in self.visible:
            tree.insert("","end",iid=vid,**self.values(vid))
        if focus and tree.exists(focus):
            tree.focus(focus)
            tree.selection_set(focus)
        self.show_detail(focus)
        tree.yview_moveto(before)
        self.counts()

    def toggle(self,vid):
        if not vid or self.sending or self.review_stop is not None:
            return
        if (site_states(self.remote.get(vid))&SITE_TERMINAL and
            vid not in self.batch.review_selection and vid not in self.batch.selection):
            self.show_detail(vid)
            self.note.set("На сайте уже есть готовый материал; заново эту строку не включаем.")
            return
        if vid in self.batch.ready:
            self.batch.selection.symmetric_difference_update([vid])
        elif self.batch.legacy.get(vid, (None,))[0]:
            self.batch.review_selection.symmetric_difference_update([vid])
            self.note.set(self.label(vid)+" · Исходный ZIP остаётся на ПК.")
        else:
            return
        self.tree.item(vid,**self.values(vid))
        self.counts()

    def select_free(self):
        self.batch.selection.update(v for v in self.visible if v in self.batch.ready and self.no_task(v))
        self.render()

    def select_all_eligible_reviews(self):
        if self.sending or self.review_stop is not None:return
        self.batch.review_selection.update(self.review_groups()[0])
        self.render()

    def select_retries(self):
        if self.sending or self.review_stop is not None:return
        batch=self.review_groups()[1]
        if batch:
            self.batch.review_selection.update(batch)
            self.note.set("Выбран осознанный повтор. Статусы и задания на сайте не изменятся.")
            self.render()

    def clear_selection(self):
        self.batch.selection.clear()
        self.batch.review_selection.clear()
        self.render()

    def reload(self):
        self.last_status=self.last_update=0

    def begin_review(self):
        if self.review_stop is not None or getattr(self,"external_review_active",False) or self.sending or self.err:
            return
        try:
            selection = self.batch.freeze_reviews()
        except (OSError, ValueError, KeyError) as e:
            self.note.set(str(e))
            self.render()
            return
        chosen={entry[0] for entry in selection}
        if any(site_states(self.remote.get(vid))&SITE_TERMINAL for vid in chosen):
            self.note.set("Снимите отметки с опубликованных или доставленных записей. Выбор не менялся.")
            return
        before_dialog_fresh=self.remote_fresh()
        retry=sum(1 for vid in chosen if vid in self.batch.review_attempted or site_states(self.remote.get(vid))-SITE_INACTIVE)
        notice=(f" Повторная или уже в работе на сайте: {retry}." if retry else "") + (
            " Статусы сайта не подтверждены; среди выбранных могут быть уже переданные." if not before_dialog_fresh else "")
        if not messagebox.askokcancel("Локальная проверка",
                f"Проверить {len(selection)} выбранных архивов?"+notice+
                "\nСуществующее аудио и исходные ZIP сохранятся. "
                "Может потребоваться запрос субтитров у YouTube и повторная проверка отдельных отрезков. "
                "Материал не будет отправлен на сайт.", parent=self.win):
            return
        if any(site_states(self.remote.get(vid))&SITE_TERMINAL for vid in chosen):
            self.note.set("За время подтверждения появилась отметка о публикации или доставке. Снимите выбор с этой строки.")
            return
        if before_dialog_fresh and not self.remote_fresh():
            self.note.set("Связь изменилась во время подтверждения. Проверьте статус или подтвердите локальную проверку заново.")
            return
        stop = self.review_stop = threading.Event()
        root, run_id = self.batch.root, self.batch.run_id
        self.note.set("Проверка выбранных архивов…")
        self.counts()
        def work():
            try:
                verdicts = review_selected(root, run_id, selection, stop, lambda msg: self.messages.put(("note", msg)))
                self.messages.put(("reviewed", (verdicts, stop.is_set())))
            except (ImportError, OSError, ValueError, RuntimeError):
                self.messages.put(("reviewed", (dict.fromkeys((entry[0] for entry in selection),
                    "Проверка недоступна; исходный архив сохранён"), stop.is_set())))
        threading.Thread(target=work, daemon=True).start()

    def cancel_review(self):
        if self.review_stop is not None:
            self.review_stop.set()
            self.note.set("Останавливаю проверку. Исходные файлы не изменятся.")
            self.counts()

    def best_available_candidate(self,vid):
        # Automatic selection never reuses any existing remote receipt; manual
        # retry is separate and still subject to the exact receipt guard.
        path=self.batch.legacy.get(vid,(None,))[0]
        return bool(path and vid in self.batch.review_attempted and self.remote_fresh()
                    and not self.remote.get(vid) and not revisions.has_state(self.batch.root,vid)
                    and (path.with_name(path.name+".legacy-hold.json").is_file() or asr_preflight.proof_path(path).is_file()))

    def select_best_available(self):
        if self.sending or self.review_stop is not None or getattr(self,"external_review_active",False) or not self.remote_fresh() or self.err or (self.connection and self.connection.syncing):return
        selected=[]
        for vid in self.visible:
            if not self.best_available_candidate(vid):continue
            try:
                p=self.batch.legacy[vid][0]; digest=asr_preflight.digest(p)
                mentor.best_available_source(self.batch.root,vid,p,digest,self.batch.review_runs[vid])
            except (OSError,ValueError,KeyError,mentor.TransferError,revisions.RevisionError):continue
            selected.append(vid)
            if len(selected)==10:break
        if not selected:
            self.note.set("Нет доступных архивов с подтверждёнными остаточными сомнениями.");return
        self.batch.review_selection=set(selected)
        self.render()
        self.note.set(f"Выбрано {len(selected)} исходников без заданий на сайте. Передача только после отдельного подтверждения.")

    def start_best_available(self):
        if self.sending or self.review_stop is not None or getattr(self,"external_review_active",False) or not self.remote_fresh() or self.err or (self.connection and self.connection.syncing):return
        try:
            selection=self.batch.freeze_reviews()
            if not 1<=len(selection)<=10:raise ValueError("Выберите от 1 до 10 проверенных архивов.")
            for vid,p,digest,ident in selection:
                if not self.no_task(vid):raise ValueError("Одна из записей уже на сайте.")
                mentor.best_available_source(self.batch.root,vid,p,digest,ident)
        except (OSError,ValueError,KeyError,mentor.TransferError,revisions.RevisionError) as e:
            self.note.set(str(e));return
        if not messagebox.askokcancel("Передача исходников ASR",f"Передать {len(selection)} архивов с остаточной неопределённостью?\nИсходные ZIP и статусы проверки останутся неизменными. Публикацию и права нужно подтвердить отдельно на сайте.",parent=self.win):return
        if not self.remote_fresh():return
        self.sending=True
        if self.connection:self.connection.syncing=True;self.connection.controls()
        self.counts();items=tuple(self.batch.items[v] for v,_,_,_ in selection)
        def notify(k,v):
            if k=="stored" and self.connection:self.connection.queue.put((k,v))
            elif k=="note":self.messages.put((k,v))
        def work():
            result=("Передача не завершена",None,False)
            try:result=mentor.transfer_best_available(self.token,self.batch.data,items,selection,notify)
            finally:self.messages.put(("sent",result))
        threading.Thread(target=work,daemon=True).start()

    def start(self,mode):
        if self.sending or self.review_stop is not None or getattr(self,"external_review_active",False) or not self.remote_fresh() or self.err or (self.connection and self.connection.syncing):
            return
        try:
            items,completed=self.batch.freeze()
        except (ValueError,OSError) as e:
            self.note.set(str(e))
            self.render()
            return
        receipts=dict(self.remote)
        self.sending=True
        if self.connection:
            self.connection.syncing=True
            self.connection.controls()
        self.counts()
        def notify(k,v):
            if k=="stored" and self.connection:
                self.connection.queue.put((k,v))
            elif k=="note":
                self.messages.put((k,v))
        def work():
            result=("Передача прервана. Повторите попытку.",None,False)
            try:
                result=mentor.transfer_batch(self.token,self.batch.data,items,mode,notify,completed=completed,receipts=receipts)
            finally:
                self.messages.put(("sent",result))
        threading.Thread(target=work,daemon=True).start()

    def status(self):
        self.checking=True
        def fetch():
            try:
                rows=mentor.send(self.token,"status",{"playlist_id":self.batch.data["playlist_id"]})["items"]
                self.messages.put(("remote",mentor.group_receipts(rows)))
            except (ValueError,KeyError,TypeError,mentor.TransferError) as e:
                self.messages.put(("error",str(e)))
        threading.Thread(target=fetch,daemon=True).start()

    def refresh_review_progress(self):
        active,p=review_progress_form(self.batch.root)
        external=active is True and self.review_stop is None
        if external!=getattr(self,"external_review_active",False):
            self.external_review_active=external
            self.counts()
        if not p:
            message="Локальная проверка выполняется в другом окне или процессе; подробности пока недоступны." if active else ""
        else:
            n=p.get("checked",0); total=p.get("selection_size",0); valid=p.get("ready",0); held=p.get("held",0)
            fresh=isinstance(p.get("updated_utc"),int) and 0<=time.time()-p["updated_utc"]<180
            target=self.batch.items.get(p.get("target_video_id"),{}).get("title","")
            when=time.strftime("%H:%M:%S",time.localtime(p["updated_utc"])) if isinstance(p.get("updated_utc"),int) else ""
            if active and fresh and p.get("state")=="running":
                message=f"Проверка: {n}/{total} · готовы {valid} · нужна сверка {held}"+(f" · сейчас: {target}" if target else "")
            elif active:
                message="Проверка занимает локальную очередь; журнал последнего обновления может отставать."
            else:
                message=f"Последняя проверка: {n}/{total} · готовы {valid} · нужна сверка {held}"
                if p.get("state")=="running":message+=" · продолжение не подтверждено"
            if when:message+=f" · обновлено {when}"
        self.review_progress_label.set(message)

    def poll(self):
        changed=False
        while not self.messages.empty():
            kind,value=self.messages.get()
            if kind=="sent":
                self.sending=False
                if self.connection:
                    self.connection.syncing=False
                    self.connection.next_check=0
                    self.connection.controls()
                note,url,ok=value
                self.note.set(note+(" · Подтвердите задание на сайте" if url else ""))
                if ok:self.batch.selection.clear()
                if url:webbrowser.open_new_tab(url)
                self.reload()
                changed=True
            elif kind=="revision_done":
                self.review_stop=None
                self.batch.checked.clear()
                self.note.set(value)
                self.reload()
                changed=True
            elif kind=="reviewed":
                verdicts, cancelled = value
                self.review_stop = None
                self.batch.notices.update(verdicts)
                self.batch.review_selection.difference_update(verdicts)
                self.batch.checked.clear()
                self.note.set("Проверка остановлена." if cancelled else "Локальная проверка завершена. Ничего не отправлено.")
                self.reload()
                changed=True
            elif kind=="note":
                if self.review_stop is None or not self.review_stop.is_set():
                    self.note.set(value)
            elif kind=="remote":
                self.remote=value
                self.confirmed=True
                self.remote_checked_at=time.monotonic()
                self.checking=False
                if self.offline:
                    self.note.set("Связь восстановлена. Выберите нужные ролики.")
                changed=True
                self.offline=False
            else:
                self.offline=True
                self.confirmed=False
                self.checking=False
                self.note.set(value+" · Проверьте подключение в Playlists и нажмите «Обновить».")
        now=time.monotonic()
        fresh=self.remote_fresh()
        if fresh!=self.display_remote_fresh:
            changed=True
            self.display_remote_fresh=fresh
        if not self.sending and self.review_stop is None and now-self.last_update>=2:
            self.last_update=now
            try:
                changed=self.batch.update() or changed
                self.refresh_review_progress()
                if self.err:self.note.set("Список обновлён")
                self.err=""
            except (OSError,ValueError,KeyError) as e:
                self.err=str(e)
                self.note.set("Не удалось прочитать партию. "+self.err[:180])
        if self.token and not self.sending and self.review_stop is None and not self.checking and now-self.last_status>=35:
            self.last_status=now
            self.status()
        if changed or not self.tree.heading("index", "text"):
            self.render()
        else:
            self.counts()
        self.tick=self.win.after(350,self.poll)

    def close(self):
        if self.review_stop is not None:
            self.cancel_review()
            return
        if self.sending:
            messagebox.showinfo("Готовые ASR","Дождитесь окончания передачи выбранных архивов.",parent=self.win)
            return
        self.closed=True
        self.win.after_cancel(self.tick)
        self.win.destroy()


def open_standalone(configure):
    """A second launch while the original window owns .studio.lock is a reader only."""
    root=tk.Tk()
    root.withdraw()
    configure()
    try:
        token=None
        try:
            token=mentor.read_token(read_snapshot(mentor.STATE))
        except (OSError, ValueError):
            pass
        saved=read_snapshot(archive.BASE/"last.json")
        path=archive.directory(saved)
        folders.ensure_bound(path,saved["playlist_id"])
        data=read_snapshot(path/"playlist.json")
        ReadyWindow(root,data,token)
    except (OSError,KeyError,ValueError) as e:
        messagebox.showinfo("Плейлисты открыты","Откройте плейлист в основном окне Playlists.\n"+str(e)[:180],parent=root)
        root.destroy()
        return
    root.deiconify()
    root.mainloop()
