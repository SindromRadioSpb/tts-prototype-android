"""Pick finished ASR results without touching the active download/recognition queue."""
import json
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


def completed_zip(root, vid, entry):
    if not archive.VIDEO_ID.fullmatch(vid) or entry.get("status") != "done":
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
    return path if asr_preflight.verified_archive(path) else None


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
        self.data = data
        self.root = archive.directory(data)
        self.items = {item["video_id"]: item for item in data["items"] if not item["reason"]}
        self.ready = {}
        self.checked = {}
        self.selection = set()
        self.run_id = None
        self.total = 0
        self.complete = False
        self.rejected = 0

    def update(self):
        if archive.directory(self.data) != self.root:
            raise ValueError("Папка плейлиста изменилась. Откройте окно заново.")
        log = read_snapshot(self.root / "last-run.json")
        ids = log.get("ids", [])
        if not isinstance(ids, list) or not log.get("started"):
            raise ValueError("Нет сохранённого запуска")
        identity = (log["started"], tuple(ids))
        if self.run_id and identity != self.run_id:
            raise ValueError("Началась другая партия. Откройте окно заново.")
        self.run_id = identity
        self.total = len(ids)
        self.complete = log.get("complete") is True
        done, invalid = {}, 0
        for vid in ids:
            if vid not in self.items:
                continue
            row = log.get("results", {}).get(vid, {})
            if row.get("status") != "done" or not row.get("zip"):
                continue
            path = completed_zip(self.root, vid, row)
            if path:
                stat = path.stat()
                signature = (path, stat.st_size, stat.st_mtime_ns)
                if self.checked.get(vid) != signature and valid_result(path):
                    self.checked[vid] = signature
                if self.checked.get(vid) == signature:
                    done[vid] = (path, row)
                    continue
            invalid += 1
        self.rejected = invalid
        changed = done.keys() != self.ready.keys()
        self.ready = done
        self.selection.intersection_update(done)
        return changed

    def freeze(self):
        # Never silently reduce the user's selection after a refresh.
        wanted = set(self.selection)
        self.update()
        if not wanted or not wanted.issubset(self.ready):
            raise ValueError("Состав изменился. Проверьте выбранные архивы.")
        items = tuple(item for vid, item in self.items.items() if vid in wanted)
        return items, {vid: self.ready[vid] for vid in wanted}


def duration(seconds):
    mins, sec = divmod(int(seconds or 0), 60)
    return (f"{mins//60}:" if mins >= 60 else "") + f"{mins%60:02d}:{sec:02d}"


class ReadyWindow:
    def __init__(self, win, data, token, connection=None):
        self.win, self.connection, self.token = win, connection, token
        self.batch = Batch(data)
        self.closed = self.sending = self.checking = self.offline = False
        self.last_update = self.last_status = 0
        self.remote = dict(connection.receipts) if connection else {}
        self.confirmed = bool(connection and connection.linked)
        self.messages = queue.Queue()
        self.visible = []
        self.sort = "index"
        self.reverse = False
        self.err = ""
        self.query = tk.StringVar(master=win)
        self.note = tk.StringVar(master=win, value="Передача ZIP не прерывает распознавание. Задание подтверждается на сайте.")
        self.count = tk.StringVar(master=win)
        self.chosen = tk.StringVar(master=win)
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
        self.refresh.pack(side="left")
        table = ttk.Frame(panel)
        table.pack(fill="both",expand=True)
        columns = ("mark","index","title","duration","status")
        tree = self.tree = ttk.Treeview(table, show="headings", columns=columns, height=3, selectmode="browse")
        scroll = ttk.Scrollbar(table, orient="vertical", command=tree.yview)
        scroll.pack(side="right", fill="y")
        tree.pack(fill="both", expand=True)
        tree.configure(yscrollcommand=scroll.set)
        self.titles = dict(index="№",title="Видео",duration="Время",status="На сайте")
        for name,size in zip(columns,(44,64,390,100,165)):
            tree.column(name,width=size,stretch=name=="title",anchor="w" if name in ("title","status") else "center")
            if name!="mark":
                tree.heading(name, anchor="w" if name in ("title","status") else "center",command=lambda k=name:self.sort_by(k))
        tree.tag_configure("picked", background="#dff3eb", foreground="#006758")
        tree.tag_configure("assigned", foreground="#607777")
        tree.bind("<ButtonRelease-1>",lambda e:self.toggle(tree.identify_row(e.y)) if tree.identify_region(e.x,e.y)=="cell" else None)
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
        ttk.Label(panel,textvariable=self.note,foreground="#486364",wraplength=780,justify="left").pack(anchor="w")
        self.poll()

    def no_task(self,vid):
        return self.remote.get(vid,{}).get("status") in (None,"stored","cancelled","declined","failed_publish")

    def label(self,vid):
        value=self.remote.get(vid,{}).get("status")
        if value=="stored":
            return "В архиве"
        return mentor.LABELS.get(value, "Готов к передаче" if self.confirmed else "Готов на ПК")

    def sort_by(self,key):
        self.reverse=not self.reverse if self.sort==key else False
        self.sort=key
        self.render()

    def counts(self):
        b=self.batch
        self.count.set(f"Готово {len(b.ready)} из {b.total}")
        secs=sum(b.items[v]["duration_sec"] or 0 for v in b.selection)
        self.chosen.set(f"Выбрано {len(b.selection)}  ·  {duration(secs)}")
        allowed = not self.sending and not self.err and self.confirmed and not (self.connection and self.connection.syncing)
        for button in self.actions:
            button.configure(state="normal" if allowed and b.selection else "disabled")
        available=sum(1 for v in self.visible if self.no_task(v))
        self.pick.configure(text=f"Выбрать без задания ({available})",state="normal" if allowed and available else "disabled")
        self.clear.configure(state="normal" if b.selection and not self.sending else "disabled")

    def values(self,vid):
        item=self.batch.items[vid]
        picked=vid in self.batch.selection
        return dict(values=("☑" if picked else "☐",item["index"],item["title"],duration(item.get("duration_sec")),self.label(vid)),
                    tags=("picked" if picked else "assigned" if not self.no_task(vid) else "",))

    def render(self):
        tree,b=self.tree,self.batch
        before=tree.yview()[0]
        focus=tree.focus()
        needle=self.query.get().casefold().strip()
        self.visible=[v for v,x in b.items.items() if v in b.ready and needle in f"{x['index']} {x['title']}".casefold()]
        def key(vid):
            item=b.items[vid]
            if self.sort=="status":return self.label(vid)
            if self.sort=="title":return natural_key(item["title"])
            if self.sort=="duration":return item.get("duration_sec") or 0
            return item["index"]
        self.visible.sort(key=key,reverse=self.reverse)
        for k,title in self.titles.items():
            tree.heading(k,text=title+"  "+("↕" if self.sort!=k else "↓" if self.reverse else "↑"))
        tree.delete(*tree.get_children())
        for vid in self.visible:
            tree.insert("","end",iid=vid,**self.values(vid))
        if focus and tree.exists(focus):tree.focus(focus)
        tree.yview_moveto(before)
        self.counts()

    def toggle(self,vid):
        if vid and not self.sending and vid in self.batch.ready:
            self.batch.selection.symmetric_difference_update([vid])
            self.tree.item(vid,**self.values(vid))
            self.counts()

    def select_free(self):
        self.batch.selection={v for v in self.visible if self.no_task(v)}
        self.render()

    def clear_selection(self):
        self.batch.selection.clear()
        self.render()

    def reload(self):
        self.last_status=self.last_update=0

    def start(self,mode):
        if self.sending or not self.confirmed or self.err or (self.connection and self.connection.syncing):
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
                self.messages.put(("remote",{r["video_id"]:r for r in rows}))
            except (ValueError,KeyError,TypeError,mentor.TransferError) as e:
                self.messages.put(("error",str(e)))
        threading.Thread(target=fetch,daemon=True).start()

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
            elif kind=="note":
                self.note.set(value)
            elif kind=="remote":
                self.remote=value
                self.confirmed=True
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
        if not self.sending and now-self.last_update>=2:
            self.last_update=now
            try:
                changed=self.batch.update() or changed or bool(self.err)
                if self.err:self.note.set("Список обновлён")
                self.err=""
                if self.batch.rejected:self.note.set("Некоторые ZIP не прошли проверку. Показаны только готовые.")
            except (OSError,ValueError,KeyError) as e:
                self.err=str(e)
                self.note.set("Не удалось прочитать партию. "+self.err[:180])
        if not self.sending and not self.checking and now-self.last_status>=35:
            self.last_status=now
            self.status()
        if changed or not self.tree.heading("index", "text"):
            self.render()
        else:
            self.counts()
        self.tick=self.win.after(350,self.poll)

    def close(self):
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
        state=read_snapshot(mentor.STATE)
        token=mentor.read_token(state)
        if not token:
            raise ValueError("Подключите ПК в основном окне Playlists.")
        saved=read_snapshot(archive.BASE/"last.json")
        path=archive.directory(saved)
        folders.ensure_bound(path,saved["playlist_id"])
        data=read_snapshot(path/"playlist.json")
        ReadyWindow(root,data,token)
    except (OSError,KeyError,ValueError) as e:
        messagebox.showinfo("Плейлисты открыты","Откройте запись и подключите ПК в основном окне Playlists.\n"+str(e)[:180],parent=root)
        root.destroy()
        return
    root.deiconify()
    root.mainloop()
