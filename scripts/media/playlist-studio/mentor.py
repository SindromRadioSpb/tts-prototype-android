"""Scoped Playlists connection. Only the ASR ZIP and its source metadata leave the PC."""
import base64
import contextlib
import uuid
import asr_preflight
import ctypes
from ctypes import wintypes
import hashlib
import io
import zipfile
import json
import os
from pathlib import Path
import queue
import re
import secrets
import threading
import time
import tkinter as tk
from tkinter import ttk
import urllib.error
import urllib.request
import webbrowser

from archive import BASE, directory, read, save, VIDEO_ID
import folders
from playlist_view import inspect_files, video_url

SITE = "https://linguistpro.kolosei.com"
STATE = Path(os.environ["LOCALAPPDATA"]) / "LinguistPro" / "Playlists" / "connection.json"
LABELS = {"stored":"Передан", "waiting":"Назначен", "asr_ready":"У редактора",
          "working":"В работе", "dot_taken":"В работе", "publishing":"Публикация",
          "needs_review":"На проверке", "published":"Урок ↗", "delivered":"Личный ↗",
          "failed_publish":"Ошибка", "declined":"Отклонён", "withdrawn":"Снят", "cancelled":"Отменён"}


class Blob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("ptr", ctypes.POINTER(ctypes.c_ubyte))]


def protect(data, decrypt=False):
    # Per-Windows-user DPAPI. No plaintext token in files, logs or browser links.
    raw = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    src, out = Blob(len(data), raw), Blob()
    fn = ctypes.windll.crypt32.CryptUnprotectData if decrypt else ctypes.windll.crypt32.CryptProtectData
    if not fn(ctypes.byref(src), None, None, None, None, 1, ctypes.byref(out)):
        raise OSError("Не удалось прочитать подключение Windows")
    try:
        return ctypes.string_at(out.ptr, out.size)
    finally:
        ctypes.windll.kernel32.LocalFree(out.ptr)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class TransferError(Exception):
    def __init__(self,message,*,code=None):
        super().__init__(message)
        self.code=code


def send(token, method, body, meta=None):
    if not re.fullmatch("lppl_[a-f0-9]{64}", token):
        raise TransferError("Подключите ПК")
    headers = {"Authorization":"Bearer "+token,"Content-Type":"application/json"}
    if meta is None:
        body = json.dumps(body).encode()
    else:
        headers.update({"Content-Type":"application/zip",
                        "X-LP-Archive":base64.urlsafe_b64encode(json.dumps(meta,ensure_ascii=False).encode()).decode()})
    req = urllib.request.Request(SITE+"/api/mentor-archive/device/"+method, data=body, headers=headers)
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=70) as response:
            result=json.load(response)
        if not result.get("ok"):
            raise TransferError("Сервер не принял запрос")
        return result
    except urllib.error.HTTPError as err:
        codes={401:"Подключите ПК на сайте",403:"Проверьте доступ и синхронизацию библиотеки",
               409:"Другой архив этого источника уже загружен",413:"Превышен объём архива",
               422:"Проверьте целостность архива и источник",429:"Пауза сервера, повторите позже"}
        code=None
        if method in {"handoff","handoff-v1"} and err.code==409:
            try:
                detail=json.loads(err.read(8192)).get("error")
                if detail in {"MENTOR_HANDOFF_CONFLICT","MENTOR_HANDOFF_EXPIRED"}:
                    code=detail
            except (OSError,ValueError,TypeError,AttributeError):
                pass
        raise TransferError(codes.get(err.code,"Ошибка сервера, повторите позже"),code=code) from None
    except (ValueError,OSError):
        raise TransferError("Нет связи с сервером") from None


def read_token(state):
    try:
        return protect(base64.b64decode(state["key"]),True).decode() if state.get("key") else ""
    except (ValueError,OSError):
        return ""


def group_receipts(rows):
    """Server can return multiple asset revisions per video, in any order."""
    by_video={}
    for row in rows:
        if isinstance(row,dict) and isinstance(row.get("video_id"),str) and VIDEO_ID.fullmatch(row["video_id"]):
            by_video.setdefault(row["video_id"],[]).append(row)
    return {vid:(values[0] if len(values)==1 else
                 {"status":"multiple_server_revisions","revisions":sorted(values,key=lambda r:str(r.get("asset_id","")))})
            for vid,values in by_video.items()}


def exact_receipt(value,digest):
    if not isinstance(value,dict):return {}
    rows=value.get("revisions")
    if not isinstance(rows,list):rows=[value] if value else []
    hits=[x for x in rows if isinstance(x,dict) and x.get("zip_sha")==digest and x.get("asset_id")]
    if len(hits)==1:return hits[0]
    return {"status":"multiple_server_revisions"} if rows else {}


def pending_auto_path(root, entry):
    """Only exact freshly-approved, non-legacy and explicitly pinned automatic work."""
    if (not isinstance(entry,dict) or not isinstance(entry.get("video_id"),str)
        or not VIDEO_ID.fullmatch(entry["video_id"]) or entry.get("source_kind")!="first_asr" or not isinstance(entry.get("archive_sha256"),str)
        or not re.fullmatch(r"[0-9a-f]{64}",entry["archive_sha256"])):
        return None
    import source_revision as revisions
    if revisions.has_state(root,entry["video_id"]):return None
    from ready import approved_catalog_archive,local_manifest,legacy_parent_from_manifest
    p=approved_catalog_archive(root,entry["video_id"])
    try:
        return p if p and legacy_parent_from_manifest(local_manifest(p)) is None and asr_preflight.digest(p)==entry["archive_sha256"] else None
    except (OSError,ValueError,TypeError,KeyError,zipfile.BadZipFile):
        return None


def upload(token, data, item, *, completed=None, receipts=None):
    # Hold the same per-video CAS lock throughout source validation and ingress.
    # A repair cannot begin or select a different revision while bytes are sent.
    import source_revision as revisions
    try:
        with revisions.guard(directory(data),item["video_id"]):
            return _upload_locked(token,data,item,completed=completed,receipts=receipts)
    except revisions.RevisionError as e:
        raise TransferError(str(e)) from None


def _upload_locked(token, data, item, *, completed=None, receipts=None):
    from ready import approved_catalog_archive, approved_current_legacy, legacy_parent_from_manifest, read_snapshot
    root=directory(data)
    vid=item["video_id"]
    if completed:
        archive, run = completed
    else:
        archive=approved_catalog_archive(root,vid)
        run=read(root/"last-run.json",{}).get("results",{}).get(vid,{})
    if run.get("auto_archive_sha256") and pending_auto_path(root,dict(video_id=vid,archive_sha256=run["auto_archive_sha256"],source_kind="first_asr"))!=archive:
        raise TransferError("Автоотправка не связана с исходным проверенным архивом.")
    if not archive or archive.stat().st_size>50*1024*1024:
        raise TransferError("Нужен готовый архив ASR до 50 МиБ")
    if approved_catalog_archive(root,vid)!=archive or not asr_preflight.verified_archive(archive):
        raise TransferError("ASR не прошёл проверку или изменился. Передача остановлена.")
    body=archive.read_bytes()
    # Check the exact bytes being sent, not just the previous path contents.
    proof=read_snapshot(asr_preflight.proof_path(archive))
    if hashlib.sha256(body).hexdigest()!=proof.get("archive_sha256"):
        raise TransferError("ASR изменился после проверки. Передача остановлена.")
    digest=hashlib.sha256(body).hexdigest()
    if "source_revision_sha256" in run and digest!=run["source_revision_sha256"]:
        raise TransferError("Выбранная ревизия изменилась; передача остановлена.")
    if "auto_archive_sha256" in run and digest!=run["auto_archive_sha256"]:
        raise TransferError("Содержимое ASR не совпадает с ожидаемой версией автоотправки.")
    try:
        with zipfile.ZipFile(io.BytesIO(body)) as z:
            if z.getinfo("manifest.json").file_size > 1024 * 1024:
                raise ValueError("manifest")
            parent = legacy_parent_from_manifest(json.loads(z.read("manifest.json")))
    except (OSError, AttributeError, KeyError, ValueError, TypeError, zipfile.BadZipFile):
        raise TransferError("Не удалось подтвердить манифест ASR ZIP.") from None
    # Check every route, including the general Studio fallback and receipt reuse.
    sidecar_parent = proof.get("parent_archive_sha256")
    if parent is not None or sidecar_parent is not None:
        if (parent is None or parent != sidecar_parent or
            approved_current_legacy(root, vid, parent) != archive or
            asr_preflight.digest(archive) != digest):
            raise TransferError("Повторная проверка ASR не связана с текущим исходным архивом. Передача остановлена.")
    stored=(receipts or {}).get(vid,{})
    import source_revision as revisions
    if revisions.has_state(root,vid):
        # Cached UI status is not authority for a replacement. Query the
        # scoped server status again immediately before the only upload call.
        state,_=revisions.read_state(root,vid)
        if not state or state.get("status")!="selected" or state.get("selected_sha256")!=digest:
            raise TransferError("Selected source revision is stale.")
        remote=send(token,"status",{"playlist_id":data["playlist_id"]})
        if not isinstance(remote,dict) or remote.get("ok") is not True or not isinstance(remote.get("items"),list):
            raise TransferError("Cannot establish current server receipt.")
        fresh=group_receipts(remote["items"]).get(vid,{})
        if fresh and fresh.get("status")=="multiple_server_revisions":
            raise TransferError("Multiple remote revisions; no transfer.")
        if stored and stored!=fresh:
            raise TransferError("Server receipt changed; refresh required.")
        stored=fresh
    receipt=exact_receipt(stored,digest)
    if stored:
        if receipt.get("zip_sha")==digest and receipt.get("asset_id"):
            return receipt
        raise TransferError("У этого видео уже есть другая переданная версия. Автоматическая замена отключена.")
    meta=dict(video_id=vid, url=video_url(vid),title=item["title"][:500],channel=data["channel"][:200],
              duration_sec=item.get("duration_sec"),playlist_id=data["playlist_id"],playlist=data["title"][:300],
              position=item["index"],sha256=digest,
              retry_seconds=run.get("retry_seconds") if run.get("zip")==archive.name else None)
    return send(token,"archive",body,meta)


def best_available_source(root,vid,source,digest,ident):
    from ready import run_graph,verdict_for,run_identity,source_audio,legacy_parent_from_manifest,local_manifest
    import source_revision as revisions
    if revisions.has_state(root,vid):
        raise TransferError("Сначала разрешите выбранную ревизию ASR.")
    _,graph=run_graph(root,{vid})
    current=verdict_for(root,vid,graph.get(vid,{}))
    if current[0] is not None or current[1]!=source or current[2]!=ident or asr_preflight.digest(source)!=digest:
        raise TransferError("Исходный архив изменился или уже готов.")
    if legacy_parent_from_manifest(local_manifest(source)) is not None or not source_audio(source,vid):
        raise TransferError("Не подтверждён исходный аудиофайл.")
    info=revisions.archive_info(root,vid,source,require_ready=False)
    if info["sha256"]!=digest:raise TransferError("Контрольная сумма исходника изменилась.")
    for p,legacy in ((source.with_name(source.name+".legacy-hold.json"),True),(asr_preflight.proof_path(source),False)):
        if not p.is_file() or folders.linked(p) or p.stat().st_size>2_000_000:continue
        b=p.read_bytes();h=json.loads(b)
        match=(h.get("parent_archive_sha256")==digest and h.get("run_sha256")==run_identity(ident) and isinstance(h.get("reason"),str) and h["reason"].strip()) if legacy else (h.get("status")=="review_required" and h.get("archive_sha256")==digest)
        if match:
            reason=h.get("reason") or "Остались спорные места ASR по локальной проверке"
            return dict(mode="best_available_v1",source_review_status="review_required",source_zip_sha256=digest,hold_sha256=hashlib.sha256(b).hexdigest(),reason=str(reason)[:240])
    raise TransferError("Нет подтверждённого результата проверки с остаточными сомнениями.")


def transfer_best_available(token,data,items,selection,notify):
    """Explicit held-source path; preserves standard ready-only transfer unchanged."""
    import source_revision as revisions
    if not 1<=len(items)<=10 or len(items)!=len(selection):return "Выберите от 1 до 10 проверенных архивов.",None,False
    key=data["playlist_id"];root=directory(data);ids=[]
    try:
        status=send(token,"status",{"playlist_id":key})
        if status.get("capabilities",{}).get("best_available_v1") is not True:raise TransferError("Сервер не поддерживает передачу с остаточной неопределённостью ASR.")
        receipts=group_receipts(status["items"])
        byvid={v:(p,d,i) for v,p,d,i in selection}
        if set(byvid)!={x["video_id"] for x in items}:raise TransferError("Избранные архивы не совпадают.")
        for pos,item in enumerate(items,1):
            vid=item["video_id"];source,digest,ident=byvid[vid];notify("note",f"Передача ASR {pos}/{len(items)}")
            with revisions.guard(root,vid):
                admission=best_available_source(root,vid,source,digest,ident)
                stored=receipts.get(vid,{})
                if stored:
                    receipt=exact_receipt(stored,digest)
                    if stored.get("status")!="stored" or receipt.get("zip_sha")!=digest or not receipt.get("asset_id"):
                        raise TransferError("На сайте уже есть задание или другой архив этого видео.")
                    if not receipt.get("admission") or any(receipt["admission"].get(k)!=admission[k] for k in ("mode","source_review_status","source_zip_sha256","hold_sha256")):
                        raise TransferError("Сохранённый архив не соответствует режиму проверки.")
                    asset=receipt
                else:
                    body=source.read_bytes()
                    if hashlib.sha256(body).hexdigest()!=digest:raise TransferError("Исходный архив изменился.")
                    meta=dict(video_id=vid,url=video_url(vid),title=item["title"][:500],channel=data["channel"][:200],duration_sec=item.get("duration_sec"),playlist_id=key,playlist=data["title"][:300],position=item["index"],sha256=digest,admission=admission)
                    asset=send(token,"archive",body,meta)
                    if not asset.get("admission") or any(asset["admission"].get(k)!=admission[k] for k in ("mode","source_review_status","source_zip_sha256","hold_sha256")) or asset["admission"].get("human_audio_verified") is not False:raise TransferError("Сервер не подтвердил отдельный режим ASR.")
                ids.append(asset["asset_id"]);notify("stored",(key,vid,token))
        batch_id=handoff_once(token,data,ids,"assign")
        return f"Передано {len(ids)} исходников с остаточной неопределённостью",SITE+"/mediatheque.html?mentor_request="+batch_id,True
    except (OSError,ValueError,TransferError,KeyError,revisions.RevisionError) as exc:
        return f"Передано {len(ids)} из {len(items)}; {str(exc)[:145]}",None,False


@contextlib.contextmanager
def handoff_attempt_lock(path):
    if folders.linked(path):
        raise TransferError("Нельзя заблокировать локальную запись задания.")
    with path.open("a+b") as f:
        f.seek(0)
        try:
            if os.name=="nt":
                import msvcrt
                msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
            else:
                import fcntl
                fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except OSError:
            raise TransferError("Запрос на этот состав уже выполняется.") from None
        try:yield
        finally:
            if os.name=="nt":
                f.seek(0);msvcrt.locking(f.fileno(),msvcrt.LK_UNLCK,1)
            else:fcntl.flock(f,fcntl.LOCK_UN)


def fresh_handoff_capability(token,key):
    # Probe authenticated device status now; a historical advertisement is
    # insufficient after upgrade rollback, device revocation or permission loss.
    status=send(token,"status",dict(playlist_id=key))
    if not isinstance(status,dict) or status.get("ok") is not True:
        raise TransferError("Не удалось подтвердить действующий доступ к заданиям.")
    advertised=status.get("capabilities")
    return isinstance(advertised,dict) and advertised.get("handoff_operation_v1") is True


def handoff_once(token,data,ids,mode):
    """Explicit start/retry. Never send a replacement after an uncertain result."""
    if (mode not in {"assign","course"} or not isinstance(ids,list) or not 0<len(ids)<=2000 or
        not all(isinstance(x,str) and 0<len(x)<=120 for x in ids) or len(ids)!=len(set(ids))):
        raise TransferError("Неполный или повторяющийся состав задания.")
    key=data["playlist_id"]
    ordered=dict(ids=list(ids),playlist_id=key,course=mode=="course")
    # Sorted set is only the LOCAL collision key, preventing reorder from
    # creating a new operation after timeout. The signed payload stays ordered.
    fingerprint=hashlib.sha256(json.dumps([key,mode,sorted(ids)],separators=(",",":")).encode("utf-8")).hexdigest()
    pairing=hashlib.sha256(token.encode("utf-8")).hexdigest()
    folder=directory(data)/".mentor-handoff"
    if folders.linked(folder):
        raise TransferError("Нельзя безопасно проверить локальный журнал заданий.")
    folder.mkdir(exist_ok=True)
    path=folder/(fingerprint+".json")
    if folders.linked(path):
        raise TransferError("Нельзя безопасно проверить прежнее задание.")
    uncertain="Запрос на этот состав уже отправлялся или не подтверждён. Проверьте задания на сайте; повтора нет."
    with handoff_attempt_lock(path.with_suffix(".lock")):
        initial=not path.exists()
        if initial:
            advertised=fresh_handoff_capability(token,key)
            operation=("h1_"+str(int(time.time()*1000)).zfill(13)+"_"+uuid.uuid4().hex) if advertised else None
            row=dict(schema_version=2,state="pending_or_unknown",pairing_sha256=pairing,
                     request=ordered,operation_id=operation)
            with path.open("x",encoding="utf-8") as f:
                json.dump(row,f);f.flush();os.fsync(f.fileno())
        else:
            try:
                if path.stat().st_size>512*1024:raise ValueError("journal")
                row=read(path,{})
            except (OSError,ValueError):
                raise TransferError(uncertain) from None
            if (not isinstance(row,dict) or row.get("pairing_sha256")!=pairing
                or row.get("state") not in {"confirmed","pending_or_unknown"}):
                raise TransferError(uncertain)
            if row.get("schema_version")==1:
                # Old uncertain requests had no server key and can never be retried.
                if not _confirmed_handoff(row):
                    raise TransferError(uncertain)
                fresh_handoff_capability(token,key)  # pairing must still be authorized
                return row["batch_id"]
            if row.get("schema_version")!=2 or row.get("request")!=ordered:
                raise TransferError("Изменился точный порядок или состав отправленного задания; повтор не выполнен.")
            operation=row.get("operation_id")
            if operation is None:
                if not _confirmed_handoff(row):raise TransferError(uncertain)
                fresh_handoff_capability(token,key)
                return row["batch_id"]
            key_match=re.fullmatch(r"h1_([0-9]{13})_[0-9a-f]{32}",operation) if isinstance(operation,str) else None
            if not key_match or not -300000<=int(time.time()*1000)-int(key_match[1])<86400000:
                raise TransferError("Срок безопасного повтора истёк; проверьте прежнее задание на сайте.")
            if not fresh_handoff_capability(token,key):
                raise TransferError("Сайт не подтвердил безопасный повтор. Проверьте прежнее задание на сайте.")
            # A confirmed keyed draft is revalidated too (it might have been
            # removed or its rights revoked); reuse the key, never another ID.
        wire=dict(ordered)
        if operation is not None:wire["operation_id"]=operation
        try:
            result=send(token,"handoff-v1" if operation is not None else "handoff",wire)
            batch=result.get("batch_id")
            if not isinstance(batch,str) or not re.fullmatch(r"mb_[0-9a-f]{32}",batch):
                raise TransferError("Нет подтверждения создания задания.")
            if operation is not None and (type(result.get("replayed")) is not bool or
                (row.get("state")=="confirmed" and row.get("batch_id")!=batch)):
                raise TransferError("Сайт не подтвердил безопасный повтор.")
            save(path,dict(row,state="confirmed",batch_id=batch,confirmed_utc=int(time.time())))
            return batch
        except (OSError,AttributeError,TypeError,KeyError,ValueError,TransferError) as error:
            code=getattr(error,"code",None)
            if code in {"MENTOR_HANDOFF_CONFLICT","MENTOR_HANDOFF_EXPIRED"}:
                save(path,dict(row,state="blocked",problem=code))
                raise TransferError("Сайт отказал в повторе. Проверьте прежнее задание на сайте; новый запрос не создан.",code=code) from error
            raise TransferError("Отправку задания не удалось подтвердить. Новый запрос автоматически не создаётся.") from error


def _confirmed_handoff(row):
    return (row.get("state")=="confirmed" and isinstance(row.get("batch_id"),str) and
            bool(re.fullmatch(r"mb_[0-9a-f]{32}",row["batch_id"])) and isinstance(row.get("confirmed_utc"),int)
            and 0<=time.time()-row["confirmed_utc"]<86400)


def transfer_batch(token,data,items,mode,notify,*,completed=None,receipts=None):
    """Use a fixed selection and never create a partial handoff."""
    ids,errors=[],[]
    key=data["playlist_id"]
    retake={"stored","cancelled","declined","failed_publish",None}
    if mode!="store" and any((receipts or {}).get(item["video_id"],{}).get("status") not in retake for item in items):
        return "У некоторых выбранных видео уже есть действующее или опубликованное задание.",None,False
    for i,item in enumerate(items,1):
        vid=item["video_id"]
        notify("note",f"Передаю ASR   {i} из {len(items)}")
        try:
            kwargs={"receipts":receipts} if completed is None else {"completed":completed[vid],"receipts":receipts}
            asset=upload(token,data,item,**kwargs)
            ids.append(asset["asset_id"])
            notify("stored",(key,vid,token))
        except (OSError,ValueError,TransferError,KeyError) as exc:
            errors.append(f"№ {item['index']} · {str(exc)[:90]}")
        if i<len(items):
            time.sleep(.45)
    url=None
    if ids and mode!="store" and not errors:
        try:
            batch_id=handoff_once(token,data,ids,mode)
            url=SITE+"/mediatheque.html?mentor_request="+batch_id
        except (TransferError,ValueError,OSError) as exc:
            errors.append(str(exc)[:100])
    note=f"В архиве {len(ids)} из {len(items)}"
    if errors:
        note+=" · "+errors[0]
    return note,url,not errors


class Connection:
    def __init__(self, app):
        self.app=app
        self.win=app.win
        self.state=read(STATE,{})
        self.token=read_token(self.state)
        self.picker=None
        self.linked=False
        self.receipts={}
        self.queue=queue.Queue()
        self.retry_at=0
        self.syncing=False
        self.auto=tk.BooleanVar(value=bool(self.token and self.state.get("auto")))
        self.note=tk.StringVar(value="Архивы остаются на ПК")
        self.connection=None
        self.next_check=0
        self.win.after(300,self.poll)

    def layout(self,bar,button):
        self.connect=button(bar,"Подключить ПК",self.pair)
        self.transfer=button(bar,"Передать наставнику",self.assign,primary=True)
        self.check=ttk.Checkbutton(bar,text="Новые ASR в облако",variable=self.auto,command=self.enable_auto)
        self.check.pack(side="left",padx=6)
        ttk.Label(bar,textvariable=self.note,foreground="#486364",anchor="e",width=32).pack(side="right",expand=True,fill="x")
        self.controls()

    def controls(self):
        self.connect.configure(text="Архив на сайте ↗" if self.linked else "Подключить ПК")
        self.check.configure(state="normal" if self.linked else "disabled")
        running=self.app.busy and getattr(self.app,"running",False)
        ready=sum(1 for vid in self.app.chosen if vid in getattr(self.app,"finished",()) and
                  self.app.files.get(vid) and self.app.files[vid].archive) if running and self.app.asr.get() else 0
        available=ready if self.app.busy else self.app.chosen
        self.transfer.configure(text="Передать наставнику"+(f" · {ready}" if running else ""),
                                state="normal" if available and not self.syncing else "disabled")
        if hasattr(self.app,"change_path"):
            self.app.change_path.configure(state="normal" if self.app.data and not self.syncing and not self.app.busy else "disabled")

    def pair(self):
        if self.linked:
            webbrowser.open_new_tab(SITE+"/mediatheque.html?mentor=archive")
            return
        if not self.token or self.state.get("connected"):
            self.token="lppl_"+secrets.token_hex(32)
            self.auto.set(False)
            self.state={"key":base64.b64encode(protect(self.token.encode())).decode()}
            save(STATE,self.state)
        fingerprint=hashlib.sha256(self.token.encode()).hexdigest()
        self.note.set("Сверьте код "+fingerprint[:8].upper()+" на сайте")
        webbrowser.open_new_tab(SITE+"/mediatheque.html?mentor_pair="+fingerprint)
        self.next_check=0

    def enable_auto(self):
        self.state["auto"]=bool(self.auto.get() and self.linked)
        if not self.state["auto"]:
            self.state.pop("pending",None)
        save(STATE,self.state)
        self.note.set("Только новые ASR · без публикации" if self.auto.get() else "Передача по кнопке")

    def change_list(self):
        self.receipts.clear()
        self.next_check=0

    def key(self):
        return self.app.data["playlist_id"] if self.app.data else ""

    def label(self,vid):
        status=self.receipts.get(vid,{}).get("status")
        return LABELS.get(status,"—")

    def follow(self,vid):
        if vid not in self.receipts:
            return
        url=self.receipts[vid].get("url")
        if not url or not url.startswith("/library.html?"):
            url="/mediatheque.html?mentor=orders"
        webbrowser.open_new_tab(SITE+url)

    def assign(self):
        if self.picker and not self.picker.closed:
            self.picker.win.deiconify()
            self.picker.win.lift()
            return
        if not self.linked:
            self.pair()
            return
        if self.app.busy:
            if getattr(self.app,"running",False) and not self.syncing:
                from ready import ReadyWindow
                self.picker=ReadyWindow(tk.Toplevel(self.win),self.app.data,self.token,self)
            return
        eligible=[item for item in self.app.items.values() if item["video_id"] in self.app.chosen and
                  self.app.files.get(item["video_id"]) and self.app.files[item["video_id"]].archive]
        if not eligible:
            self.note.set("Сначала подготовьте ASR выбранных видео")
            return
        popup=tk.Toplevel(self.win)
        popup.title("Передать наставнику")
        popup.transient(self.win)
        box=ttk.Frame(popup,padding=20)
        box.pack()
        ttk.Label(box,text=f"Готовые ASR   ·   {len(eligible)} из {len(self.app.chosen)}",font=("Segoe UI",13,"bold")).pack(anchor="w")
        ttk.Label(box,text="На сайт отправятся архивы распознавания и ссылки YouTube. Видео и звук останутся на ПК. Наставника, коллекцию и публикацию вы выберете на сайте.",wraplength=450,justify="left").pack(pady=12,anchor="w")
        actions=ttk.Frame(box)
        actions.pack(fill="x")
        def start(mode):
            popup.destroy()
            self.enqueue(eligible,mode)
        for title,mode in [("Только в архив","store"),("Собрать курс","course"),("Создать задание","assign")]:
            ttk.Button(actions,text=title,style="Main.TButton" if mode=="assign" else "TButton",
                       command=lambda m=mode:start(m)).pack(side="left",padx=3)
        popup.bind("<Escape>",lambda _e:popup.destroy())
        popup.grab_set()

    def new_asr(self,vid,expected_sha):
        if self.token and self.auto.get() and self.app.asr.get() and self.app.files[vid].archive:
            from ready import approved_catalog_archive,local_manifest,legacy_parent_from_manifest
            root=directory(self.app.data)
            p=approved_catalog_archive(root,vid)
            current=read(root/"last-run.json",{}).get("results",{}).get(vid,{})
            try:
                if (not p or legacy_parent_from_manifest(local_manifest(p)) is not None
                    or current.get("archive_origin")!="new_asr" or current.get("zip")!=p.name
                    or current.get("preflight_archive_sha256")!=expected_sha or asr_preflight.digest(p)!=expected_sha):return
                entry=dict(video_id=vid,archive_sha256=expected_sha,source_kind="first_asr")
            except (OSError,KeyError,ValueError,TypeError,zipfile.BadZipFile):
                return
            pending=self.state.setdefault("pending",{}).setdefault(self.key(),[])
            if entry not in pending:
                pending.append(entry)
                save(STATE,self.state)
            self.retry_at=0

    def enqueue(self,items,mode,source=None,*,completed=None):
        data=source or self.app.data
        key=data["playlist_id"]
        if not self.token or not items:
            return
        if self.syncing:
            return
        self.syncing=True
        self.controls()
        token=self.token
        remote=dict(self.receipts)
        def worker():
            note,url="Не удалось передать архивы",None
            try:
                note,url,_=transfer_batch(token,data,items,mode,lambda k,v:self.queue.put((k,v)),receipts=remote,completed=completed)
            finally:
                self.queue.put(("sent",(note,url)))
        threading.Thread(target=worker,daemon=True).start()

    def poll(self):
        while not self.queue.empty():
            kind,value=self.queue.get()
            if kind=="stored":
                key,vid,token=value
                pending=self.state.get("pending",{}).get(key,[])
                if self.token==token:
                    rest=[e for e in pending if (e.get("video_id") if isinstance(e,dict) else e)!=vid]
                    if len(rest)!=len(pending):
                        self.state["pending"][key]=rest
                        save(STATE,self.state)
            elif kind=="sent":
                self.syncing=False
                self.next_check=0
                self.retry_at=time.monotonic()+60
                self.note.set(value[0])
                if value[1]:
                    webbrowser.open_new_tab(value[1])
            elif kind=="note":
                self.note.set(value)
            elif kind=="status":
                self.connection=None
                key,token,items,error=value
                if token!=self.token or key!=self.key():
                    continue
                if error:
                    if "Подключите" in error:
                        self.linked=False
                        self.receipts.clear()
                        if self.state.get("connected"):
                            self.note.set(error)
                    elif not self.syncing:
                        self.note.set(error)
                else:
                    if not self.linked:
                        self.note.set("ПК подключён · архивы "+("автоматически" if self.auto.get() else "по кнопке"))
                        self.state["connected"]=True
                        save(STATE,self.state)
                    self.linked=True
                    updated=group_receipts(items)
                    if self.receipts!=updated:
                        self.receipts=updated
                        self.app.render(keep=True)
            self.controls()
        if self.linked and self.auto.get() and not self.syncing and not self.app.relocating and time.monotonic()>=self.retry_at:
            self.retry_at=time.monotonic()+60
            for key,ids in self.state.get("pending",{}).items():
                if key!=self.key() or not ids or not re.fullmatch(r"[\w-]{8,96}",key):
                    continue
                data=read(directory({"playlist_id":key})/"playlist.json")
                if data and data.get("playlist_id")==key:
                    root=directory(data)
                    completed={}
                    for entry in ids:
                        p=pending_auto_path(root,entry)
                        if p:
                            completed[entry["video_id"]]=(p,dict(zip=p.name,auto_archive_sha256=entry["archive_sha256"]))
                    ready=[v for v in data["items"] if not v["reason"] and v["video_id"] in completed]
                    if ready:
                        self.enqueue(ready,"store",data,completed=completed)
                        break
        if self.token and not self.connection and time.monotonic()>=self.next_check:
            key,token=self.key(),self.token
            self.next_check=time.monotonic()+(35 if self.linked or self.state.get("connected") else 6)
            def fetch():
                try:
                    rows=send(token,"status",dict(playlist_id=key))["items"]
                    self.queue.put(("status",(key,token,rows,None)))
                except (TransferError,KeyError) as e:
                    self.queue.put(("status",(key,token,[],str(e))))
            self.connection=threading.Thread(target=fetch,daemon=True)
            self.connection.start()
        self.win.after(450,self.poll)
