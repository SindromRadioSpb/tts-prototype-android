"""LinguistPro Playlists • Windows desktop. Run with the ASR venv's pythonw.exe."""
import ctypes
import msvcrt
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import tkinter as tk
import webbrowser
from tkinter import ttk, messagebox, filedialog

from archive import BASE, MODES, directory, load_list, process, read
import folders
from playlist_view import Files, REASONS, STATES, STEPS, inspect_files, sorted_rows, video_url
from preview import Preview
from mentor import Connection

INK = "#153535"
TEAL = "#006758"
PAPER = "#f5f8f7"
MUTED = "#486364"
DURATIONS = ("Любая длина", "До 1 минуты", "От 1 до 10 минут", "Более 10 минут", "Только выбранные")
LABELS = ("Аудио", "Видео со звуком", "Аудио и видео")


def stamp(seconds):
    if seconds is None:
        return "—"
    m, s = divmod(int(seconds), 60)
    h, m = divmod(m, 60)
    return (f"{h}:" if h else "") + f"{m:02d}:{s:02d}"


class Studio:
    def __init__(self, window):
        self.win = window
        self.data = None
        self.items = {}
        self.chosen = set()
        self.files, self.steps = {}, {}
        self.sort_key, self.descending = "index", False
        self.preview = None
        self.hovered = None
        self.pressed = None
        self.stop = threading.Event()
        self.messages = queue.Queue()
        self.busy = False
        self.relocating = False
        self.pending_close = False
        self.win.title("Плейлисты · LinguistPro")
        self.win.geometry("1300x850")
        self.win.minsize(990, 590)
        self.win.configure(bg=PAPER)
        self.win.protocol("WM_DELETE_WINDOW", self.close)
        self.url = tk.StringVar()
        self.search = tk.StringVar()
        self.asr = tk.BooleanVar(value=True)
        self.status = tk.StringVar(value="Вставьте ссылку на общедоступный плейлист YouTube")
        self.stats = tk.StringVar()
        self.total = tk.StringVar()
        self.location = tk.StringVar()
        self.archive_path = tk.StringVar(value=str(BASE))
        self.title = tk.StringVar(value="Плейлист YouTube")
        self.mentor = Connection(self)
        self.configure()
        self.layout()
        saved = read(BASE / "last.json")
        if saved:
            try:
                root=directory(saved)
                folders.ensure_bound(root,saved["playlist_id"])
                self.display(read(root / "playlist.json"))
            except (ValueError,OSError,KeyError) as exc:
                self.status.set("Не удалось открыть папку плейлиста. " + str(exc))
        self.controls()

    @staticmethod
    def configure():
        style = ttk.Style()
        style.theme_use("clam")
        style.configure(".", background=PAPER, foreground=INK, font=("Segoe UI", 10))
        style.configure("TButton", background="#e2eeea", padding=(11, 7), relief="flat", borderwidth=0)
        style.map("TButton", background=[("active", "#c9e0db")], foreground=[("disabled", "#728886")])
        style.configure("Main.TButton", foreground="white", background=TEAL, font=("Segoe UI", 10, "bold"))
        style.map("Main.TButton", background=[("disabled", "#dbe6e4"), ("active", "#005346")])
        style.configure("TEntry", padding=7, fieldbackground="white")
        style.configure("TCombobox", padding=6, arrowsize=14)
        style.map("TCombobox", fieldbackground=[("readonly", "white")])
        style.configure("Treeview", font=("Segoe UI", 11), rowheight=40, borderwidth=0,
                        fieldbackground="white", background="white", foreground=INK)
        style.configure("Treeview.Heading", padding=6, foreground=MUTED,
                        background="#e2eeea", font=("Segoe UI", 10, "bold"))
        style.map("Treeview", background=[("selected", "#e5eeee")], foreground=[("selected", INK)])
        style.configure("TProgressbar", background=TEAL, troughcolor="#d8e6e2", borderwidth=0)

    def layout(self):
        wrap = ttk.Frame(self.win, padding=(20, 14, 20, 16))
        wrap.pack(fill="both", expand=True)

        def row(pad=8):
            bar = ttk.Frame(wrap)
            bar.pack(fill="x", pady=(0, pad))
            return bar

        def button(parent, name, command, side="left", primary=False):
            w = ttk.Button(parent, text=name, command=command, style="Main.TButton" if primary else "TButton")
            w.pack(side=side, padx=(0, 6))
            return w

        top = row()
        ttk.Label(top, text="Плейлисты", font=("Segoe UI", 18, "bold")).pack(side="left")
        ttk.Label(top, text="LinguistPro   /   Локальный архив", foreground=MUTED).pack(side="right")
        source = row(14)
        self.entry = ttk.Entry(source, textvariable=self.url)
        self.entry.pack(side="left", fill="x", expand=True, padx=(0, 8))
        self.entry.bind("<Return>", lambda _e: self.fetch())
        self.entry.bind("<Control-a>", lambda _e: self.entry.selection_range(0, "end"))
        self.open = button(source, "Показать видео", self.fetch, primary=True)
        about = row()
        ttk.Label(about, textvariable=self.stats, foreground=MUTED).pack(side="right")
        ttk.Label(about, textvariable=self.title, font=("Segoe UI", 12, "bold")).pack(side="left", fill="x", expand=True)
        destination = row()
        ttk.Label(destination, text="Сохранять в", foreground=MUTED).pack(side="left", padx=(0, 9))
        self.path_field = ttk.Entry(destination, textvariable=self.archive_path, state="readonly", width=24)
        self.path_field.pack(side="left", fill="x", expand=True, padx=(0, 8))
        self.change_path = button(destination, "Изменить…", self.storage_dialog)
        self.output = button(destination, "Папка архива", self.folder)
        filters = row()
        ttk.Label(filters, text="Поиск").pack(side="left", padx=(0, 8))
        ttk.Entry(filters, textvariable=self.search, width=22).pack(side="left", fill="x", expand=True, padx=(0, 8))
        self.search.trace_add("write", lambda *_: self.render())
        self.range = ttk.Combobox(filters, values=DURATIONS, state="readonly", width=18)
        self.range.current(0)
        self.range.pack(side="left", padx=(0, 8))
        self.range.bind("<<ComboboxSelected>>", lambda _e: self.render())
        self.state_filter = ttk.Combobox(filters, values=tuple(STATES.values()), state="readonly", width=14)
        self.state_filter.current(0)
        self.state_filter.pack(side="left", padx=(0,8))
        self.state_filter.bind("<<ComboboxSelected>>", lambda _e: self.render())
        self.pick = button(filters, "Выбрать показанные", self.select_visible)
        self.clear = button(filters, "Снять выбор", self.unselect)
        self.resume = button(filters, "Восстановить выбор", self.restore)
        pane = ttk.Frame(wrap)
        pane.pack(fill="both", expand=True)
        columns = ("mark", "index", "preview", "title", "duration", "status", "folder", "cloud")
        tree = self.tree = ttk.Treeview(pane, show="headings", columns=columns, selectmode="browse", height=1)
        scroll = ttk.Scrollbar(pane, orient="vertical", command=tree.yview)
        tree.configure(yscrollcommand=scroll.set)
        scroll.pack(side="right", fill="y")
        tree.pack(fill="both", expand=True)
        self.headings = {"index": "№", "title": "Название", "duration": "Время", "status": "Статус"}
        for key, size in zip(columns, (40, 55, 74, 340, 96, 185, 84, 124)):
            anchor = "w" if key in ("title","status") else "center"
            tree.column(key, width=size, minwidth=36, stretch=key == "title", anchor=anchor)
            if key in self.headings:
                tree.heading(key, anchor=anchor, command=lambda k=key: self.sort(k))
            else:
                tree.heading(key, text={"mark":"", "preview":"Обзор", "folder":"Папка", "cloud":"На сайте"}[key], anchor=anchor)
        self.update_headings()
        tree.tag_configure("chosen", background="#dff3eb", foreground=TEAL)
        tree.tag_configure("ready", foreground=TEAL)
        tree.tag_configure("active", background="#fff5dd", foreground="#774509")
        tree.tag_configure("unavailable", foreground="#7a8180", background="#eff1f0")
        tree.tag_configure("error", foreground="#9d3937")
        tree.bind("<ButtonPress-1>", self.press)
        tree.bind("<ButtonRelease-1>", self.click)
        tree.bind("<Motion>", self.hover)
        tree.bind("<Leave>", lambda _e: self.reset_hover())
        tree.bind("<Button-3>", self.popup)
        tree.bind("<space>", lambda _e: self.toggle(tree.focus()))
        tree.bind("<Return>", lambda _e: self.folder(tree.focus()))
        tree.bind("<Control-Return>", lambda _e: self.open_youtube(tree.focus()))
        tree.bind("<F4>", lambda _e: self.show_preview(tree.focus()))
        summary = row(6)
        ttk.Label(summary, textvariable=self.total, font=("Segoe UI", 11, "bold"), foreground=TEAL).pack(side="left", pady=7)
        ttk.Label(summary, textvariable=self.location, foreground=MUTED, anchor="e").pack(side="right", fill="x", expand=True)
        self.reset_hover()
        run = row()
        self.mode = ttk.Combobox(run, values=LABELS, state="readonly", width=17)
        self.mode.current(2)
        self.mode.pack(side="left", padx=(0, 12))
        self.check = ttk.Checkbutton(run, variable=self.asr, text="ASR на иврите")
        self.check.pack(side="left", padx=(0, 10))
        self.start = button(run, "Запустить", self.launch, primary=True)
        self.pause = button(run, "Пауза", self.pause_work)
        self.report = button(run, "Отчёт", self.show_report, "right")
        self.mentor.layout(row(6), button)
        self.progress = ttk.Progressbar(wrap, mode="determinate")
        self.progress.pack(fill="x", pady=(4, 6), ipady=0)
        ttk.Label(wrap, textvariable=self.status, foreground=MUTED, wraplength=860, justify="left").pack(anchor="w")
        self.win.after(160, self.poll)

    def controls(self):
        self.mentor.controls()
        self.output.configure(state="disabled" if self.relocating else "normal")
        for w in (self.entry, self.open, self.check):
            w.configure(state="disabled" if self.busy else "normal")
        self.mode.configure(state="disabled" if self.busy else "readonly")
        for w, condition in [(self.start, self.chosen), (self.pick, self.items), (self.clear, self.chosen),
                             (self.resume, getattr(self, "remaining", []))]:
            w.configure(state="normal" if not self.busy and condition else "disabled")
        self.pause.configure(state="normal" if self.busy and self.running else "disabled")
        self.report.configure(state="normal" if self.data and (directory(self.data) / "last-run.json").exists() else "disabled")
        chosen = [self.items[v] for v in self.chosen]
        self.total.set(f"Выбрано {len(chosen)}   ·   {stamp(sum(x['duration_sec'] or 0 for x in chosen))}" +
                       (" + неизвестное время" if any(not x["duration_sec"] for x in chosen) else ""))

    def display(self, data):
        self.data = data
        self.archive_path.set(str(directory(data)))
        self.mentor.change_list()
        self.url.set("https://www.youtube.com/playlist?list=" + data["playlist_id"])
        self.items = {x["video_id"]: x for x in data["items"] if not x["reason"]}
        self.chosen.clear()
        self.files.clear()
        self.steps.clear()
        self.title.set(data["title"][:65])
        self.range.current(0)
        self.state_filter.current(0)
        self.sort_key, self.descending = "index", False
        self.update_headings()
        self.search.set("")
        self.read_state()
        self.status.set("Видео и звук остаются на этом ПК. Передача ASR не запускает публикацию.")
        if self.remaining:
            self.status.set(f"В прошлом запуске осталось {len(self.remaining)}. «Восстановить выбор» отметит только прерванные задания.")

    def read_state(self):
        root = directory(self.data)
        self.previous = read(root / "last-run.json", {})
        results = self.previous.get("results", {})
        self.remaining = [v for v in self.previous.get("ids", []) if v in self.items and results.get(v, {}).get("status") not in {"done","review","error"}]
        self.files = {v: inspect_files(root, v) for v in self.items}
        self.steps={v:"pending" for v in self.remaining}
        self.steps.update({v:row["status"] for v,row in results.items() if v in self.items and row.get("status") in {"review","error"}})
        self.render()
        self.controls()

    def restore(self):
        self.chosen = set(self.remaining)
        self.mode.current(MODES.index(self.previous["mode"]))
        self.asr.set(self.previous["asr"])
        self.range.current(4)
        self.state_filter.current(0)
        self.search.set("")
        self.status.set("Восстановлены незавершённые задания. Нажмите «Запустить» для продолжения.")
        self.controls()

    def state(self, item):
        if item["reason"]:
            return "excluded"
        vid = item["video_id"]
        step = self.steps.get(vid)
        if step == "review":
            return "error"
        if step in ("pending", "error"):
            return step
        if step:
            return "active"
        return self.files.get(vid, Files()).state

    def values(self, item):
        vid = item["video_id"]
        reason = item["reason"]
        picked = not reason and vid in self.chosen
        files = self.files.get(vid, Files())
        step = self.steps.get(vid)
        note = REASONS.get(reason) or ("Нужна проверка ASR" if step == "review" else STEPS.get(step)) or files.description
        if step == "pending":
            note = "Скачано · пауза" if files.video or files.audio else "На паузе"
        state = self.state(item)
        tag = "unavailable" if reason else "chosen" if picked and state not in ("error","active") else state
        name = item["title"] or "Видео недоступно"
        return dict(values=("–" if reason else "☑" if picked else "☐", item["index"],
                            "" if reason else "▶", name if reason else "↗  " + name,
                            stamp(item["duration_sec"]), note, "Открыть" if files.folder and not reason else "—",
                            "" if reason else self.mentor.label(vid)), tags=(tag,))

    def update_headings(self):
        for key, title in self.headings.items():
            arrow = "↕" if key != self.sort_key else "↓" if self.descending else "↑"
            self.tree.heading(key, text=title + "  " + arrow)

    def sort(self, key):
        self.descending = not self.descending if key == self.sort_key else False
        self.sort_key = key
        self.update_headings()
        self.render()

    def render(self, keep=False):
        if not self.data:
            return
        top = self.tree.yview()[0] if keep else 0
        focus = self.tree.focus()
        self.tree.delete(*self.tree.get_children())
        text, mode = self.search.get().casefold().strip(), self.range.current()
        status = tuple(STATES)[self.state_filter.current()]
        rows = []
        for x in self.data["items"]:
            s = x["duration_sec"] or 0
            if text and text not in (str(x["index"]) + " " + x["title"] + " " + str(x["video_id"])).casefold():
                continue
            if status != "all" and self.state(x) != status:
                files = self.files.get(x["video_id"], Files())
                if status != "saved" or x["reason"] or not (files.audio or files.video):
                    continue
            if not (mode == 0 or mode == 1 and 0 < s <= 60 or mode == 2 and 60 < s <= 600 or mode == 3 and s > 600 or
                    mode == 4 and x["video_id"] in self.chosen and not x["reason"]):
                continue
            rows.append(x)
        for x in sorted_rows(rows, self.sort_key, self.descending, self.state):
            self.tree.insert("", "end", iid=str(x["index"]), **self.values(x))
        if focus and self.tree.exists(focus):
            self.tree.focus(focus)
        self.tree.yview_moveto(top)
        shown = len(rows)
        self.stats.set(f"Показано {shown} из {len(self.data['items'])}    ·    Доступно {len(self.items)}    ·    {stamp(sum(x['duration_sec'] or 0 for x in rows if not x['reason']))}")
        self.reset_hover()

    def item(self, row):
        if row and self.data and self.tree.exists(row):
            item = self.data["items"][int(row)-1]
            if not item["reason"] and item["video_id"] in self.items:
                return item
        return None

    def target(self, event):
        if self.tree.identify_region(event.x,event.y) != "cell":
            return None, None
        row = self.tree.identify_row(event.y)
        column = self.tree.identify_column(event.x)
        if not self.item(row) or not column:
            return None, None
        return row, self.tree.column(column, option="id")

    def press(self, event):
        self.pressed = self.target(event)

    def click(self, event):
        row, column = self.target(event)
        if not row or (row, column) != self.pressed:
            return
        if column == "title":
            self.open_youtube(row)
        elif column == "preview":
            self.show_preview(row)
        elif column == "cloud":
            self.mentor.follow(self.item(row)["video_id"])
        elif column == "folder":
            self.folder(row)
        else:
            self.toggle(row)

    def reset_hover(self):
        self.hovered = None
        self.tree.configure(cursor="")
        self.location.set("☐  Выбрать      ▶  Предпросмотр      ↗  Открыть на YouTube")

    def hover(self, event):
        row, column = self.target(event)
        if (row, column) == self.hovered:
            return
        self.reset_hover()
        self.hovered = (row, column)
        if not row:
            return
        vid = self.item(row)["video_id"]
        files = self.files.get(vid, Files())
        if column == "cloud":
            if vid in self.mentor.receipts:
                self.tree.configure(cursor="hand2")
                self.location.set("Открыть на сайте")
            else:
                self.location.set("Архив не передан")
            return
        if column == "folder" and not files.folder:
            self.location.set("Папка появится при загрузке")
            return
        if column in ("folder", "title", "preview") or not self.busy:
            self.tree.configure(cursor="hand2")
        if column == "title":
            self.location.set("Открыть видео в новой вкладке YouTube")
        elif column == "preview":
            self.location.set("Предпросмотр с ПК" if files.video else "Предпросмотр с YouTube")
        elif files.folder:
            self.location.set(str(files.folder))

    def show_preview(self, row):
        if self.relocating:
            return
        item = self.item(row)
        if not item:
            return
        if self.preview:
            self.preview.close()
        vid = item["video_id"]
        self.files[vid] = inspect_files(directory(self.data), vid)
        self.preview = Preview(self.win, item, self.files[vid])

    def open_youtube(self, row):
        item = self.item(row)
        if item:
            webbrowser.open_new_tab(video_url(item["video_id"]))

    def copy_text(self, text):
        self.win.clipboard_clear()
        self.win.clipboard_append(text)
        self.location.set("Скопировано")

    def popup(self, event):
        if self.relocating:
            return
        row, _ = self.target(event)
        item = self.item(row)
        if not item:
            return
        self.tree.focus(row)
        vid = item["video_id"]
        files = inspect_files(directory(self.data), vid)
        menu = tk.Menu(self.win, tearoff=False)
        menu.add_command(label="Предпросмотр", accelerator="F4", command=lambda: self.show_preview(row))
        menu.add_command(label="Открыть на YouTube", accelerator="Ctrl+Enter", command=lambda: self.open_youtube(row))
        menu.add_command(label="Скопировать ссылку", command=lambda: self.copy_text(video_url(vid)))
        if files.folder:
            menu.add_separator()
            menu.add_command(label="Открыть папку", accelerator="Enter", command=lambda: self.folder(row))
            menu.add_command(label="Скопировать путь", command=lambda: self.copy_text(str(files.folder)))
            for name, file in (("Воспроизвести видео",files.video),("Слушать аудио",files.audio),("Открыть архив ASR",files.archive)):
                if file:
                    menu.add_command(label=name, command=lambda f=file: os.startfile(f))
        menu.bind("<Unmap>", lambda _e: self.win.after_idle(menu.destroy))
        menu.tk_popup(event.x_root, event.y_root)

    def toggle(self, row):
        if self.busy or not row:
            return
        item = self.data["items"][int(row)-1]
        if not item["reason"]:
            self.chosen.symmetric_difference_update([item["video_id"]])
            if self.range.current() == 4:
                self.render()
            else:
                self.tree.item(row, **self.values(item))
            self.controls()

    def select_visible(self):
        for row in self.tree.get_children():
            item = self.data["items"][int(row)-1]
            if not item["reason"]:
                self.chosen.add(item["video_id"])
        self.render()
        self.controls()

    def unselect(self):
        self.chosen.clear()
        self.render()
        self.controls()

    def storage_dialog(self):
        if self.busy or self.mentor.syncing or not self.data:
            return
        root,style=folders.setting(BASE,self.data["playlist_id"])
        dlg=tk.Toplevel(self.win)
        dlg.transient(self.win)
        dlg.title("Папка плейлиста")
        dlg.resizable(True,False)
        dlg.minsize(630, 180)
        panel=ttk.Frame(dlg,padding=20)
        panel.pack(fill="both",expand=True)
        ttk.Label(panel,text="Где хранить этот плейлист",font=("Segoe UI",14,"bold")).pack(anchor="w")
        ttk.Label(panel,text=self.data["title"],foreground=MUTED,wraplength=630).pack(anchor="w",pady=(3,16))
        target=tk.StringVar(value=str(root))
        ttk.Label(panel,text="Папка плейлиста").pack(anchor="w")
        bar=ttk.Frame(panel)
        bar.pack(fill="x",pady=(4,12))
        entry=ttk.Entry(bar,textvariable=target,width=60)
        entry.pack(side="left",fill="x",expand=True,padx=(0,8))
        def browse():
            path=filedialog.askdirectory(parent=dlg,title="Выберите папку для этого плейлиста",initialdir=str(root.parent),mustexist=True)
            if path:
                target.set(str(Path(path)))
        ttk.Button(bar,text="Обзор…",command=browse).pack(side="right")
        ttk.Label(panel,text="Имена папок с роликами").pack(anchor="w")
        fmt=ttk.Combobox(panel,values=tuple(folders.STYLES.values()),state="readonly")
        fmt.set(folders.STYLES[style])
        fmt.pack(fill="x",pady=(4,12))
        example=tk.StringVar()
        ttk.Label(panel,textvariable=example,wraplength=620,foreground=TEAL,justify="left").pack(fill="x")
        tip=tk.StringVar()
        ttk.Label(panel,textvariable=tip,wraplength=620,foreground=MUTED,justify="left").pack(fill="x",pady=12)
        buttons=ttk.Frame(panel)
        buttons.pack(fill="x",pady=(4,0))
        def save_choice():
            dest=Path(target.get().strip().strip('"'))
            mode=tuple(folders.STYLES)[fmt.current()]
            if self.busy or self.mentor.syncing:
                return messagebox.showinfo("Папка плейлиста","Дождитесь окончания текущей операции.",parent=dlg)
            dlg.destroy()
            if self.preview:
                self.preview.close()
            self.relocating=True
            self.status.set("Проверяю и переношу файлы. Не закрывайте программу…")
            self.start_thread(lambda:folders.choose(BASE,self.data,dest,mode),False)
        apply=ttk.Button(buttons,text="Сохранить",style="Main.TButton",command=save_choice)
        apply.pack(side="right")
        ttk.Button(buttons,text="Отмена",command=dlg.destroy).pack(side="right",padx=8)
        def show_example(*_):
            try:
                dest=folders.validate_root(BASE,Path(target.get().strip().strip('"')))
                mode=tuple(folders.STYLES)[fmt.current()]
                if dest!=root and (dest in root.parents or root in dest.parents):
                    raise ValueError("Выберите отдельную папку вне текущего архива плейлиста.")
                if dest!=root and dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
                    raise ValueError("Эта папка занята. Укажите пустую или введите путь к новой.")
                item=next((x for x in self.items.values() if self.files[x["video_id"]].folder),next(iter(self.items.values()),None))
                name=folders.material_name(dest,item,mode) if item else "…"
                example.set(f"Пример\n{dest}\n    └─  {name}")
                count=sum(bool(f.folder) for f in self.files.values())
                copying=dest.drive.casefold()!=root.drive.casefold()
                if dest!=root:
                    tip.set(f"Папок с роликами — {count}. "+("Скопируем файлы на другой диск. Оригиналы останутся на месте." if copying else "Перенесём файлы и отчёты вместе. Повторная загрузка и ASR не нужны."))
                    apply.configure(text="Скопировать и выбрать" if copying else "Перенести и выбрать")
                else:
                    tip.set("Готовые папки получат выбранный формат. Названия файлов внутри останутся прежними.")
                    apply.configure(text="Сохранить")
                apply.configure(state="normal")
            except (OSError,ValueError) as exc:
                example.set("")
                tip.set(str(exc))
                apply.configure(state="disabled")
        target.trace_add("write",show_example)
        fmt.bind("<<ComboboxSelected>>",show_example)
        show_example()
        dlg.bind("<Escape>",lambda _e:dlg.destroy())
        dlg.grab_set()
        entry.focus_set()
        entry.selection_range(0,"end")

    def folder(self, row=None):
        if self.relocating:
            return
        root = directory(self.data) if self.data else BASE
        if row is not None:
            item = self.item(row)
            if not item:
                return
            root = inspect_files(root, item["video_id"]).folder
            if not root:
                self.location.set("Папка появится при загрузке")
                return
        os.startfile(root)

    def show_report(self):
        if self.relocating:
            return
        run = read(directory(self.data) / "last-run.json", {})
        dlg = tk.Toplevel(self.win)
        dlg.title("Отчёт о подготовке")
        box = tk.Text(dlg, font=("Segoe UI", 11), wrap="word", padx=16, pady=16, width=85, height=26)
        box.pack(fill="both", expand=True)
        box.insert("end", f"Время запуска {run.get('started', '')}     Всего {run.get('seconds', 0)} с\n")
        for vid, item in run.get("results", {}).items():
            t, z = item["times"], item.get("timings", {})
            box.insert("end", f"\n{item['title']}  [{vid}]\n{item.get('detail',item['status'])}\n")
            for key, label in [("video_download","Загрузка видео"),("audio_download","Загрузка аудио"),("extract_audio","Извлечение звука"),("asr_total","ASR с проверкой и упаковкой")]:
                if key in t:
                    box.insert("end", f"{label} {t[key]:.2f} с   ")
            if z:
                box.insert("end", f"\nДекодирование {z['decode_and_pcm_read_seconds']:.2f} с   Проверка модели {z['model_preflight_seconds']:.2f} с   Загрузка модели {z['model_load_seconds']:.2f} с\nРаспознавание {z['asr_generator_seconds']:.2f} с, включая перепроверку {item['retry_seconds']:.2f} с. Участков {item['retry_count']}, восстановлено слов {item['recovered_words']}.")
            box.insert("end", "\n")
        box.configure(state="disabled")
        ttk.Button(dlg, text="Все отчёты в папке", command=lambda: os.startfile(directory(self.data) / "reports")).pack(pady=8)

    def start_thread(self, fn, running):
        self.stop.clear()
        self.busy, self.running = True, running
        self.finished = set()
        self.progress.configure(maximum=max(1, len(self.chosen)), value=0)
        self.controls()
        def worker():
            try:
                self.messages.put(("result", fn()))
            except Exception as exc:
                if self.relocating:
                    detail=str(exc)[:300]
                elif not running:
                    detail = "Проверьте ссылку и доступ к плейлисту YouTube."
                    if str(exc) == "limit":
                        detail = "В списке более 2 000 видео. Выберите меньший плейлист."
                    elif isinstance(exc, ValueError) and str(exc) not in ("url","incomplete"):
                        detail=str(exc)[:240]
                    elif isinstance(exc, FileNotFoundError):
                        detail = "Не найден yt-dlp.exe"
                else:
                    detail = str(exc)[:250]
                self.messages.put(("error", detail))
        threading.Thread(target=worker, daemon=False).start()

    def fetch(self):
        if self.busy:
            return
        url = self.url.get().strip()
        self.status.set("Получаю список с YouTube…")
        self.start_thread(lambda: load_list(url), False)

    def launch(self):
        if self.busy or not self.chosen:
            return
        mode, asr = MODES[self.mode.current()], self.asr.get()
        ids = list(self.chosen)
        self.steps.update(dict.fromkeys(ids, "queued"))
        self.render(keep=True)
        self.start_thread(lambda: process(self.data, ids, mode, asr, self.stop,
                                         lambda *args: self.messages.put(("step", args))), True)

    def pause_work(self):
        self.stop.set()
        self.status.set("Завершаю текущий этап. Остальные задания можно будет продолжить.")
        self.pause.configure(state="disabled")

    def poll(self):
        while not self.messages.empty():
            kind, msg = self.messages.get()
            if kind == "step":
                vid, state, detail = msg
                if state=="fresh_asr":
                    if not self.stop.is_set():self.mentor.new_asr(vid,detail)
                    continue
                if state == "asr" and "Видеокарта занята" in detail:
                    state = "busy"
                if self.steps.get(vid) != state:
                    if state == "done":
                        self.steps.pop(vid, None)
                    else:
                        self.steps[vid] = state
                    self.files[vid] = inspect_files(directory(self.data),vid)
                    if self.sort_key == "status" or self.state_filter.current() != 0:
                        self.render(keep=True)
                row = str(self.items[vid]["index"])
                if self.tree.exists(row):
                    self.tree.item(row, **self.values(self.items[vid]))
                if state in ("done","error","review"):
                    self.finished.add(vid)
                    self.progress["value"] = len(self.finished)
                    self.mentor.controls()
                if not self.stop.is_set():
                    self.status.set(f"Обработано {len(self.finished)} из {len(self.chosen)}   ·   № {row}   ·   {detail}")
                continue
            self.busy = False
            if self.relocating:
                self.relocating=False
                if kind=="error":
                    self.status.set("Не удалось изменить папку. "+msg)
                    messagebox.showerror("Папка плейлиста",msg,parent=self.win)
                else:
                    root,copied=msg
                    self.archive_path.set(str(root))
                    self.read_state()
                    self.status.set("Папка выбрана. Копия на старом диске сохранена." if copied else "Готово. Новые ролики будут сохраняться в этой папке.")
                self.controls()
                continue
            if self.running:
                self.read_state()
                states=[self.previous.get("results",{}).get(v,{}).get("status") for v in self.chosen]
                ready, held, errors=(states.count(k) for k in ("done","review","error"))
                self.status.set(f"Завершено: {ready} · нужна проверка: {held} · ошибки: {errors} · прервано: {len(self.remaining)}. "
                                "Ошибочные задания можно выбрать вручную; архивы проверяются отдельно.")
            if kind == "error":
                self.status.set("Ошибка. " + msg)
            elif not self.running:
                self.display(msg)
            self.controls()
            if self.pending_close:
                self.win.destroy()
                return
        self.win.after(160, self.poll)

    def close(self):
        if self.relocating:
            messagebox.showinfo("Папка плейлиста","Дождитесь окончания переноса файлов.",parent=self.win)
            return
        if self.preview:
            self.preview.close()
        if self.mentor.syncing and not messagebox.askyesno("Передача ASR", "Прервать передачу? Её можно повторить без дублей."):
            return
        if self.busy:
            if messagebox.askyesno("Остановить обработку?", "Завершить текущий этап и закрыть окно? Готовые файлы сохранятся."):
                self.pending_close = True
                self.pause_work()
        else:
            self.win.destroy()


def main():
    if "--preflight-check" in sys.argv:
        # Read-only commissioning from the real entry point, before lock/UI/network/GPU.
        import asr_preflight
        import json
        args = sys.argv[sys.argv.index("--preflight-check")+1:]
        if len(args) != 2:
            raise SystemExit("usage: studio.py --preflight-check EXISTING_ASR.zip CAPTIONS.vtt")
        print(json.dumps(asr_preflight.inspect_archive(Path(args[0]), Path(args[1])),
                         ensure_ascii=True, indent=2))
        return
    if "--ready" in sys.argv:
        from ready import open_standalone
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
        open_standalone(Studio.configure)
        return
    BASE.mkdir(exist_ok=True, parents=True)
    with (BASE / ".studio.lock").open("a+b") as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            # A running copy still owns the GPU queue. Open just its completed
            # results, including when that copy predates the new transfer UI.
            from ready import open_standalone
            ctypes.windll.shcore.SetProcessDpiAwareness(1)
            open_standalone(Studio.configure)
            return
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
        win = tk.Tk()
        Studio(win)
        win.mainloop()


if __name__ == "__main__":
    main()
