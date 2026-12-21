"""Tkinter targeted review dialog. Local observations first; no automatic approval."""
import json
import queue
import threading
import tkinter as tk
from tkinter import ttk,messagebox
import webbrowser

import targeted_desktop as td
import targeted_revision as tr
import revision_runner as rr


def clock(x):
    return f"{int(x)//60}:{x%60:05.2f}"


def open_dialog(ready):
    from ready import revision_choices, source_audio, revision_authorized
    vid=ready.tree.focus()
    if not vid or ready.review_stop is not None or ready.sending:return
    root=ready.batch.root
    try:
        choices=revision_choices(root,vid)
        if not choices:raise ValueError("Нет связанного с отчётом исходного архива.")
        entries=[]
        for entry in choices:
            parent=entry[0];audio=source_audio(parent,vid)
            if audio:entries.append((parent,audio,tr.bound_parent(audio,parent,vid)))
        if not entries:raise ValueError("Нет исходного аудиофайла с точным SHA.")
    except (OSError,ValueError,KeyError,TypeError) as e:
        messagebox.showerror("Точечная сверка",str(e),parent=ready.win);return
    dlg=tk.Toplevel(ready.win);dlg.title("Точечная сверка ASR");dlg.geometry("1060x760")
    dlg.minsize(850,590);dlg.transient(ready.win);dlg.grab_set()
    parentframe=ttk.Frame(dlg,padding=12);parentframe.pack(fill="both",expand=True)
    title=ready.batch.items[vid]["title"]
    ttk.Label(parentframe,text=title,font=("Segoe UI",12,"bold"),wraplength=960).pack(anchor="w")
    ttk.Label(parentframe,text="Только выбранные фрагменты, Full-v3 и Turbo. Технические метки не равны проверке на слух. Исходный ZIP остаётся прежним.",wraplength=960).pack(anchor="w",pady=(2,8))
    select=tk.StringVar(value="")
    names=[p.name+" — "+bound[0]["parent_archive_sha256"] for p,a,bound in entries]
    select.set(names[0]);combo=ttk.Combobox(parentframe,textvariable=select,values=names,state="readonly")
    combo.pack(fill="x")
    issue=tk.StringVar(value=td.LABELS["duplicate"])
    controls=ttk.Frame(parentframe);controls.pack(fill="x",pady=5)
    ttk.Label(controls,text="Причина:").pack(side="left")
    issue_box=ttk.Combobox(controls,textvariable=issue,values=list(td.LABELS.values()),state="readonly",width=28)
    issue_box.pack(side="left",padx=(5,12))
    ctc=tk.BooleanVar(value=tr.ctc_available())
    ctc_box=ttk.Checkbutton(controls,text="Независимый CTC (только текст)",variable=ctc)
    ctc_box.pack(side="left",padx=5)
    full_ctc=tk.BooleanVar(value=False)
    full_box=ttk.Checkbutton(controls,text="Полная сверка текста (CPU)",variable=full_ctc)
    full_box.pack(side="left",padx=5)
    ttk.Label(controls,text="Соседние строки (Ctrl/Shift)").pack(side="left")
    panes=ttk.Panedwindow(parentframe,orient="vertical");panes.pack(fill="both",expand=True)
    rowpanel=ttk.LabelFrame(panes,text="Исходные строки");panes.add(rowpanel,weight=1)
    rows=tk.Listbox(rowpanel,selectmode="extended",exportselection=False,height=7,font=("Segoe UI",11))
    rscroll=ttk.Scrollbar(rowpanel,orient="vertical",command=rows.yview);rows.configure(yscrollcommand=rscroll.set)
    rscroll.pack(side="right",fill="y");rows.pack(fill="both",expand=True)
    obpanel=ttk.LabelFrame(panes,text="Нативные наблюдения. Выберите точные реплики только если границы надёжны.");panes.add(obpanel,weight=1)
    oblist=tk.Listbox(obpanel,selectmode="extended",exportselection=False,height=6,font=("Segoe UI",11))
    oscroll=ttk.Scrollbar(obpanel,orient="vertical",command=oblist.yview);oblist.configure(yscrollcommand=oscroll.set)
    oscroll.pack(side="right",fill="y");oblist.pack(fill="both",expand=True)
    status=tk.StringVar(value="Выберите строки и запустите точечную проверку.")
    ttk.Label(parentframe,textvariable=status,wraplength=960,foreground="#284f47").pack(anchor="w",pady=(6,4))
    patchbar=ttk.Frame(parentframe);patchbar.pack(fill="x")
    kind=tk.StringVar(value="dedup")
    ttk.Label(patchbar,text="Изменение:").pack(side="left")
    kindbox=ttk.Combobox(patchbar,textvariable=kind,values=("dedup","replace","insert","merge","split","drop","editorial"),state="readonly",width=14)
    kindbox.pack(side="left",padx=4)
    ttk.Label(patchbar,text="Сохранить строку № при дубликате:").pack(side="left")
    retain=tk.StringVar(value="")
    ttk.Entry(patchbar,textvariable=retain,width=7).pack(side="left",padx=4)
    ttk.Label(patchbar,text="(номер из списка)").pack(side="left")
    editorial_frame=ttk.LabelFrame(parentframe,text="Редакционный текст (оригинал и границы сохраняются; пословный слой не утверждается)")
    display=tk.StringVar(value="")
    ttk.Entry(editorial_frame,textvariable=display).pack(fill="x",padx=4,pady=3)
    ebar=ttk.Frame(editorial_frame);ebar.pack(fill="x")
    classification=tk.StringVar(value="spelling")
    ttk.Label(ebar,text="Причина исправления:").pack(side="left")
    classbox=ttk.Combobox(ebar,textvariable=classification,values=("spelling","spacing","lexical_observed","editorial_model_review"),state="readonly",width=20)
    classbox.pack(side="left",padx=4)
    ttk.Label(ebar,text="Для lexical_observed: точное слово или проверка всей реплики сервером").pack(side="left")
    wlist=tk.Listbox(editorial_frame,selectmode="extended",exportselection=False,height=3)
    wlist.pack(fill="x",padx=4,pady=3)
    modelbar=ttk.Frame(editorial_frame);modelbar.pack(fill="x",padx=4,pady=3)
    editorial_kind=tk.StringVar(value="phonetic_spelling")
    ttk.Label(modelbar,text="Независимая модельная вычитка:").pack(side="left")
    modelkind=ttk.Combobox(modelbar,textvariable=editorial_kind,values=("phonetic_spelling","name_representation","word_join","minor_filler"),state="readonly",width=22);modelkind.pack(side="left",padx=4)
    reviewer=tk.StringVar(value="")
    workbar=ttk.Frame(parentframe);workbar.pack(fill="x",pady=(8,2))
    def show_editorial(*_):
        if kind.get()=="editorial":
            editorial_frame.pack(fill="x",before=workbar,pady=(4,0))
            selected=list(rows.curselection())
            if len(selected)==1 and not display.get():
                display.set(entry()[2][1][selected[0]]["text"].strip())
        else:editorial_frame.pack_forget()
    kind.trace_add("write",show_editorial)
    reviewbar=ttk.Frame(parentframe);reviewbar.pack(fill="x",pady=(4,0))
    ttk.Label(reviewbar,text="Назначенный независимый редактор (editor:ID, необязательно для обычной правки):").pack(side="left")
    reviewerbox=ttk.Entry(reviewbar,textvariable=reviewer,width=32);reviewerbox.pack(side="left",padx=4)
    regbar=ttk.Frame(parentframe);regbar.pack(fill="x",pady=(6,2))
    ttk.Label(regbar,text="Регистрация владельца на сайте:").pack(side="left")
    request=tk.StringVar(value="")
    reqbox=ttk.Combobox(regbar,textvariable=request,width=38)
    reqbox.pack(side="left",padx=4)
    state={"busy":False,"plan":None,"obs":None,"preview":[],"word_preview":[],"out":None,"evidence":None,"server":None,"stop":None}
    results=queue.Queue()
    def entry():return entries[names.index(select.get())]
    def reset(*_):
        if state["busy"]:return
        rows.delete(0,"end");oblist.delete(0,"end");wlist.delete(0,"end");display.set("")
        p,a,bound=entry()
        for i,r in enumerate(bound[1],1):
            rows.insert("end",f"{i:03}  {clock(r['start'])} – {clock(r['end'])}  {r['text'].strip()}")
        state.update(plan=None,obs=None,preview=[],word_preview=[],out=None,evidence=None)
        status.set("Выберите строки. Исходник: "+bound[0]["parent_archive_sha256"][:12]+"…")
        buttons()
    def buttons():
        busy=state["busy"]
        for w in (combo,issue_box,kindbox):w.configure(state="disabled" if busy else "readonly")
        ctc_box.configure(state="disabled" if busy or not tr.ctc_available() else "normal")
        full_box.configure(state="disabled" if busy or not tr.ctc_available() else "normal")
        rows.configure(state="disabled" if busy else "normal")
        oblist.configure(state="disabled" if busy else "normal")
        wlist.configure(state="disabled" if busy else "normal")
        classbox.configure(state="disabled" if busy else "readonly")
        modelkind.configure(state="disabled" if busy else "readonly")
        reviewerbox.configure(state="disabled" if busy else "normal")
        start.configure(state="disabled" if busy else "normal")
        cancel.configure(state="normal" if busy and state["stop"] is not None else "disabled")
        seal.configure(state="normal" if not busy and state["obs"] is not None else "disabled")
        draft.configure(state="normal" if not busy and state["plan"] and state["evidence"] and state["server"] and state["server"]["eligible"] and state["server"].get("device_id") else "disabled")
        check.configure(state="disabled" if busy or not ready.token else "normal")
        upload.configure(state="normal" if not busy and state["evidence"] and state["server"] and state["server"]["eligible"] and request.get() else "disabled")
    def begin(fn,action,*,cancellable=True):
        state["busy"]=True;state["action"]=action
        stop=threading.Event()
        state["stop"]=stop if cancellable else None
        ready.review_stop=stop
        ready.counts();buttons()
        def run():
            try:results.put(("done",fn(stop)))
            except Exception as e:results.put(("error",str(e) if isinstance(e,(ValueError,OSError)) else type(e).__name__))
        threading.Thread(target=run,daemon=True).start()
    def start_fn():
        try:
            parent,audio,_=entry()
            if not revision_authorized(root,vid,parent):raise ValueError("Исходник изменился.")
            selected=list(rows.curselection())
            reason=next(k for k,v in td.LABELS.items() if v==issue.get())
            plan,_=td.build_plan(audio,parent,vid,selected,reason,ctc=ctc.get(),full_source_ctc=full_ctc.get())
            state.update(plan=plan,obs=None,preview=[],word_preview=[],evidence=None)
            wlist.delete(0,"end");display.set("")
            kind.set(td.KINDS.get(reason,"replace"))
            oblist.delete(0,"end")
            status.set("Проверка выбранных фрагментов. Повтор использует сохранённые результаты точного плана.")
            begin(lambda stop:td.prepare(root,audio,parent,vid,plan,stop,lambda msg:results.put(("progress",msg))),"observe")
        except (ValueError,OSError,KeyError,TypeError) as e:messagebox.showerror("Точечная сверка",str(e),parent=dlg)
    def current_scope():
        if not state["plan"]:return False
        reason=next(k for k,v in td.LABELS.items() if v==issue.get())
        scope=state["plan"]["source_rows"]
        return list(rows.curselection())==[x["parent_row_index"] for x in scope] and all(x["issue_code"]==reason for x in scope) and state["plan"].get("ctc",False)==(ctc.get() or full_ctc.get()) and bool(state["plan"].get("coverage_spans"))==full_ctc.get()
    def seal_fn():
        try:
            if not current_scope():raise ValueError("Выбор изменён. Повторите точечную сверку.")
            p,a,_=entry();plan=state["plan"];obs=state["obs"]
            selected=[state["preview"][i] for i in oblist.curselection()] if kind.get()!="editorial" else []
            keep=int(retain.get())-1 if kind.get()=="dedup" else None
            if kind.get()=="drop" and not messagebox.askyesno("Проверка неречевого участка","Вы предлагаете исключить участок как неречевой. Это лишь предложение для независимой проверки на сайте, не утверждение о прослушивании. Продолжить?",parent=dlg):return
            operations=td.operation(plan,obs,kind.get(),replacement=selected,retain_row=keep,
                                    classification="no_lexical_speech" if kind.get()=="drop" else classification.get() if kind.get()=="editorial" else None,
                                    display_text=display.get() if kind.get()=="editorial" else None,
                                    word_refs=[state["word_preview"][i] for i in wlist.curselection()] if kind.get()=="editorial" and classification.get()=="lexical_observed" else [],
                                    editorial_kind=editorial_kind.get() if kind.get()=="editorial" and classification.get()=="editorial_model_review" else None)
            begin(lambda _:td.evidence_selection(root,a,p,vid,plan,obs,operations),"seal",cancellable=False)
        except (ValueError,OSError,TypeError,KeyError) as e:messagebox.showerror("Точечная сверка",str(e),parent=dlg)
    def copy_draft():
        try:
            if not current_scope():raise ValueError("Выбор изменён. Повторите проверку.")
            model_mode=state["evidence"] and any(x.get("classification")=="editorial_model_review" for x in state["evidence"]["operations"])
            obj=td.registration_draft(ready.batch.data,ready.batch.items[vid],state["plan"],state["server"]["device_id"],reviewer_id=reviewer.get().strip() if model_mode or reviewer.get().strip() else None)
            request.set(obj["request_id"])
            dlg.clipboard_clear();dlg.clipboard_append(json.dumps(obj,ensure_ascii=False,indent=2))
            status.set("Данные исходника и строк скопированы. Создайте регистрацию владельца на сайте; никаких файлов пока не отправлено.")
        except (ValueError,KeyError,TypeError) as e:messagebox.showerror("Регистрация",str(e),parent=dlg)
    def check_fn():
        status.set("Читаю актуальную возможность и регистрации сайта…")
        begin(lambda _:td.fresh_status(ready.token,ready.batch.data["playlist_id"],vid),"status",cancellable=False)
    def upload_fn():
        if not state["evidence"]:return
        if not current_scope():messagebox.showerror("Точечная сверка","Выбор изменён. Повторите проверку.",parent=dlg);return
        p,a,_=entry()
        rid=request.get().strip()
        if not messagebox.askyesno("Передать доказательства","Передать только ASR ZIP и протокол выбранных строк в существующую регистрацию владельца? Аудио остаётся на ПК. Урок и задание не создаются, независимая проверка остаётся обязательной.",parent=dlg):return
        status.set("Проверяю регистрацию и передаю доказательства…")
        begin(lambda _:td.stage_first_ingress(ready.token,ready.batch.data["playlist_id"],root,a,p,vid,
            state["plan"],state["out"],rid,reviewer_id=reviewer.get().strip() or None),"upload",cancellable=False)
    def cancel_fn():
        if state["stop"]:state["stop"].set();status.set("Остановка после текущего фрагмента; сохранённые наблюдения останутся.")
    def close():
        if state["busy"]:
            if state["stop"]:cancel_fn()
            else:status.set("Дождитесь завершения текущего действия.")
            return
        dlg.destroy()
    def tick():
        if not dlg.winfo_exists():return
        while not results.empty():
            what,v=results.get()
            if what=="progress":status.set(v);continue
            action=state["action"];state["busy"]=False;state["stop"]=None
            ready.review_stop=None;ready.counts()
            if what=="error":status.set("Остановлено: "+str(v)[:400])
            elif action=="observe":
                out,obs=v
                if obs is None:status.set("Проверка остановлена или GPU занят. Повторите точный выбор для продолжения.")
                else:
                    state.update(out=out,obs=obs,preview=td.observations_preview(obs))
                    oblist.delete(0,"end")
                    for r in state["preview"]:oblist.insert("end",f"{r['observation_id']} / {r['segment_index'] if r['segment_index'] is not None else 'только текст'}  {clock(r['start'])} – {clock(r['end'])}  {r['text'].strip()}")
                    wlist.delete(0,"end");state["word_preview"]=[]
                    for r in state["preview"]:
                        if r["segment_index"] is None:continue
                        for wi,w in enumerate(r["words"]):
                            state["word_preview"].append({"observation_id":r["observation_id"],"segment_index":r["segment_index"],"word_index":wi})
                            wlist.insert("end",f"{r['observation_id']} / {r['segment_index']} / {wi}   {w.get('word','').strip()}")
                    status.set("Наблюдения готовы, но не проверены на слух. "+("Полная CTC-сверка текста сохранена; окончательное сопоставление на сервере. " if state["plan"].get("coverage_spans") else "")+"Выберите точные реплики/исключение или оставьте на проверку.")
            elif action=="seal":
                state["out"],state["evidence"]=v
                status.set("Протокол сохранён: "+tr.object_sha(state["evidence"])[:12]+"… Не READY; требуется серверная проверка.")
            elif action=="status":
                state["server"]=v
                regs=[r.get("request_id") for r in v.get("registrations",[]) if r.get("meta",{}).get("video_id")==vid and r.get("status") in {"requested","source_stored","staged"}]
                reqbox.configure(values=[x for x in regs if x])
                if len(regs)==1:request.set(regs[0])
                status.set("Существующее видео на сайте: исправляйте через владельца." if v["remote"] else
                    ("Регистрация доступна. Выберите точный ID." if v["supported"] else "Сервер не поддерживает этот режим. Сохранены только локальные доказательства."))
            elif action=="upload":
                status.set("Кандидат "+v["candidate_sha256"][:12]+"… · "+str(v["review_status"])+" · ожидает решения владельца, не опубликован.")
            buttons()
        dlg.after(250,tick)
    start=ttk.Button(workbar,text="Проверить / продолжить",command=start_fn);start.pack(side="left")
    cancel=ttk.Button(workbar,text="Остановить",command=cancel_fn);cancel.pack(side="left",padx=4)
    seal=ttk.Button(workbar,text="Сохранить предложение",command=seal_fn);seal.pack(side="left",padx=4)
    draft=ttk.Button(workbar,text="Копировать данные регистрации",command=copy_draft);draft.pack(side="left",padx=4)
    ttk.Button(workbar,text="Оригинал видео",command=lambda:webbrowser.open_new_tab("https://www.youtube.com/watch?v="+vid)).pack(side="right")
    check=ttk.Button(regbar,text="Проверить сайт",command=check_fn);check.pack(side="left",padx=4)
    upload=ttk.Button(regbar,text="Передать на проверку",command=upload_fn);upload.pack(side="right")
    select.trace_add("write",reset);request.trace_add("write",lambda *_:buttons())
    dlg.protocol("WM_DELETE_WINDOW",close);reset();tick()
