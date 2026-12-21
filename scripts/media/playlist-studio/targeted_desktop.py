"""Local GUI-friendly targeted evidence control; never sets standard READY."""
import hashlib
import json
import re
import urllib.request
import urllib.error
import unicodedata
from pathlib import Path

import mentor
import source_revision as revisions
import targeted_revision as tr
import revision_runner as rr

CAPABILITY="targeted_ingress_v1"
LABELS={"duplicate":"Повтор/дубликат","lexical":"Ошибка слова","timing":"Границы реплики",
        "omission":"Пропущенная речь","segmentation":"Разделение/объединение","non_speech":"Неречевой фрагмент","other":"Нужна сверка"}
KINDS={"duplicate":"dedup","lexical":"replace","timing":"replace","omission":"insert",
       "segmentation":"merge","non_speech":"drop"}


def fresh_status(token,playlist_id,vid,*,send=mentor.send):
    """Only read-only existing device status. Missing capability is not permission."""
    result=send(token,"status",{"playlist_id":playlist_id})
    tr.require(isinstance(result,dict) and result.get("ok") is True and isinstance(result.get("items"),list),
               "Не подтверждён статус сайта")
    remote=mentor.group_receipts(result["items"]).get(vid)
    cap=result.get("capabilities")
    supported=isinstance(cap,dict) and cap.get(CAPABILITY) is True
    return {"supported":supported,"remote":remote,"eligible":supported and not remote,"registrations":result.get("targeted_ingress",[]),"device_id":result.get("device_id")}


def build_plan(audio,parent,vid,row_indices,issue_code,*,ctc=False,full_source_ctc=False):
    tr.require(issue_code in tr.SCOPE_CODES,"Неизвестный вид ошибки")
    _,rows=tr.bound_parent(audio,parent,vid)
    idx=sorted(set(row_indices))
    tr.require(idx and len(idx)<=6 and all(type(i) is int and 0<=i<len(rows) for i in idx)
               and all(b==a+1 for a,b in zip(idx,idx[1:])),"Выберите соседние строки (до 6)")
    scope=[dict(parent_row_index=i,before_row_sha256=tr.object_sha(rows[i]),issue_code=issue_code) for i in idx]
    return tr.make_plan(audio,parent,vid,scope,ctc=ctc,full_source_ctc=full_source_ctc),rows


def attempt_path(root,vid,plan):
    """Separate from ASR archive and ordinary READY selection registry."""
    tr.require(re.fullmatch(r"[A-Za-z0-9_-]{11}",vid) is not None and plan["binding"]["video_id"]==vid,"Неверный источник")
    return revisions.within(root,Path(root)/".targeted-evidence"/vid/tr.object_sha(plan))


def prepare(root,audio,parent,vid,plan,stop,notify):
    # Lock the same video CAS as ordinary transfer, without changing normal registry.
    audio=revisions.within(root,audio);parent=revisions.within(root,parent)
    out=attempt_path(root,vid,plan)
    with revisions.guard(root,vid):
        result=tr.run_complete_observations(audio,parent,vid,plan,out,stop,notify)
    return out,result


def observations_preview(observations):
    """Native segment refs, absolute measured times, no synthetic words."""
    result=[]
    for o in observations:
        raw=json.loads(o["raw_payload_json"])
        start=o["window_start_sample"]/tr.RATE
        if o["method"]=="gigaam-he-ctc":
            result.append({"observation_id":o["id"],"segment_index":None,"method":o["method"],"text":raw["text"],"start":start,"end":o["window_end_sample"]/tr.RATE,"words":[]})
            continue
        for i,s in enumerate(raw["segments"]):
            result.append({"observation_id":o["id"],"segment_index":i,"method":o["method"],
                           "text":s["text"],"start":start+s["start"],"end":start+s["end"],"words":s.get("words",[])})
    return result


def operation(plan,observations,kind,*,replacement=(),retain_row=None,classification=None,display_text=None,word_refs=(),editorial_kind=None):
    """Construct scoped selection, not approval nor inference of timing."""
    indices=[x["parent_row_index"] for x in plan["source_rows"]]
    tr.require(all(x["method"] in tr.PROFILES and type(x["segment_index"]) is int for x in replacement),"CTC подтверждает только текст; его границы не являются таймкодами слов или реплик")
    refs=[{"observation_id":x["observation_id"],"segment_index":x["segment_index"]} for x in replacement]
    op={"operation_id":"target-"+tr.object_sha(plan)[:20],"kind":kind,"source_rows":indices,
        "replacement":refs,"evidence_refs":[x["id"] for x in observations]}
    if kind=="dedup":op["retain_row"]=retain_row
    if kind=="drop":op["classification"]=classification
    if kind=="insert":op["insert_after_row"]=indices[0]
    if kind=="editorial":
        tr.require(not refs and isinstance(display_text,str) and display_text.strip(),"Выберите исправленный отображаемый текст, не замену тайминга")
        op.update(display_text=" ".join(unicodedata.normalize("NFC",display_text).split()),classification=classification,word_refs=list(word_refs))
        if classification=="editorial_model_review":op["editorial_kind"]=editorial_kind
    return [op]


def evidence_selection(root,audio,parent,vid,plan,observations,ops):
    out=attempt_path(root,vid,plan)
    with revisions.guard(root,vid):
        bound,rows=tr.bound_parent(audio,parent,vid)
        tr.check_plan(plan,bound,rows)
        # Completed loader verifies exact checkpoint bytes, parent and private PCM.
        # A non-completed attempt may never be sealed through this UI path.
        tr.require((out/"observations-complete.json").is_file(),"Нужен завершённый протокол")
        import threading
        checked=tr.run_complete_observations(audio,parent,vid,plan,out,threading.Event(),lambda _:None)
        tr.require(checked==observations,"Протокол изменился")
        e=tr.make_envelope(plan,checked,ops,out)
    return out,e

def device_request(token,request_id,action="",payload=None,*,opener=None):
    """Scoped first-ingress API. Never ordinary archive/handoff admission."""
    tr.require(re.fullmatch(r"lppl_[a-f0-9]{64}",token or "") is not None,"Подключите ПК")
    tr.require(re.fullmatch(r"[A-Za-z0-9_-]{16,96}",request_id or "") is not None,"Неверный ID регистрации")
    tr.require(action in ("","source","evidence"),"Недопустимая операция")
    url=mentor.SITE+"/api/mentor-archive/device/targeted-ingress/"+request_id+("/"+action if action else "")
    headers={"Authorization":"Bearer "+token,"Accept":"application/json"}
    if action=="source":
        tr.require(type(payload) is bytes and len(payload)<=50*1024*1024,"Размер ZIP превышен")
        headers["Content-Type"]="application/zip"
    elif action=="evidence":
        payload=tr.canonical(payload).encode("utf8")
        tr.require(len(payload)<=tr.MAX_BYTES,"Протокол слишком большой")
        headers["Content-Type"]="application/json"
    req=urllib.request.Request(url,data=payload,headers=headers,method="GET" if not action else "PUT")
    try:
        with (opener or urllib.request.build_opener(mentor.NoRedirect())).open(req,timeout=70) as res:
            value=json.loads(res.read(2*1024*1024+1))
    except (OSError,ValueError,urllib.error.HTTPError):
        raise rr.RevisionError("Сервер не подтвердил регистрацию. Обычная передача запрещена.") from None
    tr.require(value.get("ok") is True and isinstance(value.get("ingress"),dict),"Недействительная квитанция")
    return value["ingress"]


def verify_registration(reg,request_id,playlist_id,vid,plan,*,staged=False):
    meta=reg.get("meta",{})
    tr.require(reg.get("request_id")==request_id and meta.get("playlist_id")==playlist_id
               and meta.get("video_id")==vid and meta.get("sha256")==plan["binding"]["parent_archive_sha256"]
               and reg.get("scope")==plan["source_rows"],"Регистрация сайта не совпадает с исходником и выбранными строками")
    tr.require(reg.get("status") in ({"staged"} if staged else {"requested","source_stored","staged"}),
               "Регистрация не доступна для локального доказательства")
    if reg.get("status")!="requested":
        parent=reg.get("parent")
        tr.require(isinstance(parent,dict) and all(parent.get(k)==v for k,v in plan["binding"].items() if k!="video_id"),
                   "Сохранённый источник не совпадает с локальным")
    return reg


def stage_first_ingress(token,playlist_id,root,audio,parent,vid,plan,out,request_id,*,reviewer_id=None,send=mentor.send,call=device_request):
    """Explicit evidence-only transfer into an owner-created registration.
    Caller confirms registration identity in UI; fresh server capability & status
    are required immediately before any bytes leave this device.
    """
    audio=revisions.within(root,audio);parent=revisions.within(root,parent)
    out=revisions.within(root,out)
    tr.require(out==attempt_path(root,vid,plan),"Неверный каталог протокола")
    with revisions.guard(root,vid):
        status=fresh_status(token,playlist_id,vid,send=send)
        tr.require(status["eligible"],"Передача закрыта: нет подтверждённой возможности или видео уже на сайте")
        bound,rows=tr.bound_parent(audio,parent,vid)
        tr.check_plan(plan,bound,rows)
        import threading
        tr.require((out/"observations-complete.json").is_file(),"Нужен завершённый протокол")
        observations=tr.run_complete_observations(audio,parent,vid,plan,out,threading.Event(),lambda _:None)
        evidence=rr.read_json(rr.checked_file(out/"targeted-evidence.json"))
        tr.require(evidence==tr.make_envelope(plan,observations,evidence["operations"],out),"Протокол изменён")
        reg=verify_registration(call(token,request_id),request_id,playlist_id,vid,plan)
        if reviewer_id is not None or any(op.get("classification")=="editorial_model_review" for op in evidence["operations"]):
            tr.require(valid_reviewer(reviewer_id) and reg.get("review_mode")=="editorial_model_review" and reg.get("reviewer_id")==reviewer_id,"Нужна точная регистрация владельца с назначенным независимым редактором")
        esha=tr.object_sha(evidence)
        if reg["status"]=="staged":
            tr.require(reg.get("evidence_sha256")==esha,"На сайте другой протокол")
        elif reg["status"]=="requested":
            data=parent.read_bytes()
            tr.require(hashlib.sha256(data).hexdigest()==bound["parent_archive_sha256"],"Исходник изменён")
            reg=verify_registration(call(token,request_id,"source",data),request_id,playlist_id,vid,plan)
            tr.require(reg["status"]=="source_stored","Источник не сохранён в регистрации")
        tr.require(tr.bound_parent(audio,parent,vid)[0]==bound,"Исходник изменён")
        if reg["status"]!="staged":
            reg=verify_registration(call(token,request_id,"evidence",evidence),request_id,playlist_id,vid,plan,staged=True)
        tr.require(reg.get("evidence_sha256")==esha and re.fullmatch(r"[a-f0-9]{64}",reg.get("candidate_sha256") or "")
                   and reg.get("review_status") not in (None,""),"Кандидат не подтверждён сервером")
        # Local receipt only; this does NOT promote ordinary READY or select source.
        receipt=out/"first-ingress-receipt.json"
        if not receipt.exists():rr.atomic_new_json(receipt,reg)
        else:
            old=rr.read_json(rr.checked_file(receipt))
            tr.require(old.get("request_id")==request_id and old.get("evidence_sha256")==esha,"Чужая квитанция")
        return reg

def valid_reviewer(value):
    return isinstance(value,str) and re.fullmatch(r"editor:[A-Za-z0-9_-]{1,128}",value) is not None


def registration_draft(data,item,plan,device_id,*,reviewer_id=None):
    # Complete source metadata for explicit owner action. No local path or PCM.
    vid=item["video_id"]
    tr.require(isinstance(device_id,str) and re.fullmatch(r"[A-Za-z0-9_-]{16,96}",device_id) is not None,"Нужен подтверждённый ID подключённого ПК")
    auth={}
    if reviewer_id is not None:
        tr.require(valid_reviewer(reviewer_id),"Укажите конкретный ID авторизованного редактора (editor:ID), не wildcard")
        auth={"review_mode":"editorial_model_review","reviewer_id":reviewer_id}
    request_id="ti-"+tr.object_sha({"device_id":device_id,"plan":plan,**auth})
    return {"request_id":request_id,"device_id":device_id,**auth,"meta":{"video_id":vid,"url":"https://www.youtube.com/watch?v="+vid,
                    "sha256":plan["binding"]["parent_archive_sha256"],
                    "playlist_id":data["playlist_id"],"playlist":data["title"][:240],
                    "position":item["index"],
                    "channel":data.get("channel","")[:200],"title":item["title"][:500],
                    "duration_sec":item["duration_sec"]},
            "source_rows":plan["source_rows"],"reason":"Точечная проверка исходного ASR"}
