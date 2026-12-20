"""LinguistPro Playlists • Windows desktop. Run with the ASR venv's pythonw.exe."""
import ctypes
import msvcrt
import os
from pathlib import Path
import queue
import subprocess
import threading
import tkinter as tk
from tkinter import ttk, messagebox

from archive import BASE, MODES, directory, load_list, process, read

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
        self.notes = {}
        self.stop = threading.Event()
        self.messages = queue.Queue()
        self.busy = False
        self.pending_close = False
        self.win.title("Плейлисты · LinguistPro")
        self.win.geometry("1140x750")
        self.win.minsize(925, 580)
        self.win.configure(bg=PAPER)
        self.win.protocol("WM_DELETE_WINDOW", self.close)
        self.url = tk.StringVar()
        self.search = tk.StringVar()
        self.asr = tk.BooleanVar(value=True)
        self.status = tk.StringVar(value="Вставьте ссылку на общедоступный плейлист YouTube")
        self.stats = tk.StringVar()
        self.total = tk.StringVar()
        self.title = tk.StringVar(value="Плейлист YouTube")
        self.configure()
        self.layout()
        saved = read(BASE / "last.json")
        if saved:
            data = read(directory(saved) / "playlist.json")
            if data:
                self.display(data)
        self.controls()

    def configure(self):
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
        style.configure("Treeview", font=("Segoe UI", 11), rowheight=36, borderwidth=0,
                        fieldbackground="white", background="white", foreground=INK)
        style.configure("Treeview.Heading", padding=6, foreground=MUTED,
                        background="#e2eeea", font=("Segoe UI", 10, "bold"))
        style.map("Treeview", background=[("selected", "#cfebe3")], foreground=[("selected", INK)])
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
        filters = row()
        ttk.Label(filters, text="Поиск").pack(side="left", padx=(0, 8))
        ttk.Entry(filters, textvariable=self.search, width=22).pack(side="left", fill="x", expand=True, padx=(0, 8))
        self.search.trace_add("write", lambda *_: self.render())
        self.range = ttk.Combobox(filters, values=DURATIONS, state="readonly", width=18)
        self.range.current(0)
        self.range.pack(side="left", padx=(0, 8))
        self.range.bind("<<ComboboxSelected>>", lambda _e: self.render())
        self.pick = button(filters, "Выбрать показанные", self.select_visible)
        self.clear = button(filters, "Снять выбор", self.unselect)
        self.resume = button(filters, "Продолжить", self.restore)
        pane = ttk.Frame(wrap)
        pane.pack(fill="both", expand=True)
        columns = ("mark", "index", "title", "duration", "status")
        tree = self.tree = ttk.Treeview(pane, show="headings", columns=columns, selectmode="browse")
        scroll = ttk.Scrollbar(pane, orient="vertical", command=tree.yview)
        tree.configure(yscrollcommand=scroll.set)
        scroll.pack(side="right", fill="y")
        tree.pack(fill="both", expand=True)
        for key, text, size in zip(columns, ("", "№", "Видео", "Время", "На компьютере"), (44, 58, 380, 95, 196)):
            tree.column(key, width=size, minwidth=36, stretch=key == "title", anchor="w" if key in ("title","status") else "center")
            tree.heading(key, text=text, anchor="w" if key in ("title","status") else "center")
        tree.tag_configure("chosen", background="#dff3eb", foreground=TEAL)
        tree.tag_configure("unavailable", foreground="#7a8180", background="#eff1f0")
        tree.tag_configure("error", foreground="#9d3937")
        tree.bind("<ButtonRelease-1>", lambda e: self.toggle(tree.identify_row(e.y)) if tree.identify_region(e.x,e.y) == "cell" else None)
        tree.bind("<space>", lambda _e: self.toggle(tree.focus()))
        tree.bind("<Return>", lambda _e: self.folder(tree.focus()))
        summary = row(6)
        ttk.Label(summary, textvariable=self.total, font=("Segoe UI", 11, "bold"), foreground=TEAL).pack(side="left", pady=7)
        ttk.Label(summary, text="Щелчок — выбрать     Enter — открыть папку", foreground=MUTED).pack(side="right")
        run = row()
        self.mode = ttk.Combobox(run, values=LABELS, state="readonly", width=17)
        self.mode.current(2)
        self.mode.pack(side="left", padx=(0, 12))
        self.check = ttk.Checkbutton(run, variable=self.asr, text="ASR на иврите")
        self.check.pack(side="left", padx=(0, 10))
        self.start = button(run, "Запустить", self.launch, primary=True)
        self.pause = button(run, "Пауза", self.pause_work)
        self.output = button(run, "Папка архива", self.folder, "right")
        self.report = button(run, "Отчёт", self.show_report, "right")
        self.progress = ttk.Progressbar(wrap, mode="determinate")
        self.progress.pack(fill="x", pady=(4, 6), ipady=0)
        ttk.Label(wrap, textvariable=self.status, foreground=MUTED, wraplength=860, justify="left").pack(anchor="w")
        self.win.after(160, self.poll)

    def controls(self):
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
        self.url.set("https://www.youtube.com/playlist?list=" + data["playlist_id"])
        self.items = {x["video_id"]: x for x in data["items"] if not x["reason"]}
        self.chosen.clear()
        self.notes.clear()
        self.title.set(data["title"][:65])
        self.stats.set(f"Доступно для выбора {len(self.items)} из {len(data['items'])}    ·    {stamp(sum(x['duration_sec'] or 0 for x in self.items.values()))}")
        self.range.current(0)
        self.search.set("")
        self.read_state()
        self.status.set("Готовые файлы останутся на ПК. Публикации и отправки на сайт нет.")
        if self.remaining:
            self.status.set(f"В прошлом запуске осталось {len(self.remaining)}. «Продолжить» восстановит выбор и параметры.")

    def read_state(self):
        root = directory(self.data)
        self.previous = read(root / "last-run.json", {})
        results = self.previous.get("results", {})
        self.remaining = [v for v in self.previous.get("ids", []) if v in self.items and results.get(v, {}).get("status") != "done"]
        self.notes.clear()
        for vid in self.items:
            folder = root / vid
            if not folder.is_dir():
                continue
            files = [p.name for p in folder.iterdir() if p.is_file() and ".part" not in p.name]
            labels = [label for ext, label in [(".mp4", "Видео"), (".m4a", "Звук"), (".webm", "Звук")] if vid + ext in files]
            if any("_ASR" in f and f.endswith(".zip") and "_partial" not in f for f in files):
                labels.append("ASR")
            self.notes[vid] = " · ".join(labels)
        for vid, info in results.items():
            if info["status"] == "error":
                self.notes[vid] = "Ошибка · см. отчёт"
        self.render()
        self.controls()

    def restore(self):
        self.chosen = set(self.remaining)
        self.mode.current(MODES.index(self.previous["mode"]))
        self.asr.set(self.previous["asr"])
        self.range.current(4)
        self.search.set("")
        self.status.set("Восстановлены незавершённые задания. Нажмите «Запустить» для продолжения.")
        self.controls()

    def values(self, item):
        vid = item["video_id"]
        reason = item["reason"]
        picked = not reason and vid in self.chosen
        note = {"unavailable": "Недоступно", "duplicate": "Повтор", "live": "Прямой эфир"}.get(reason, self.notes.get(vid, ""))
        tag = "unavailable" if reason else "error" if note.startswith("Ошибка") else "chosen" if picked else ""
        return dict(values=("–" if reason else "☑" if picked else "☐", item["index"],
                            item["title"] or "Видео недоступно", stamp(item["duration_sec"]), note), tags=(tag,))

    def render(self):
        if not self.data:
            return
        self.tree.delete(*self.tree.get_children())
        text, mode = self.search.get().casefold().strip(), self.range.current()
        for x in self.data["items"]:
            s = x["duration_sec"] or 0
            if text and text not in (str(x["index"]) + " " + x["title"] + " " + str(x["video_id"])).casefold():
                continue
            if not (mode == 0 or mode == 1 and 0 < s <= 60 or mode == 2 and 60 < s <= 600 or mode == 3 and s > 600 or
                    mode == 4 and x["video_id"] in self.chosen and not x["reason"]):
                continue
            self.tree.insert("", "end", iid=str(x["index"]), **self.values(x))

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

    def folder(self, row=None):
        root = directory(self.data) if self.data else BASE
        if row and self.data:
            vid = self.data["items"][int(row)-1]["video_id"]
            if vid in self.items and (root / vid).is_dir():
                root = root / vid
        os.startfile(root)

    def show_report(self):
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
                if not running:
                    detail = "Проверьте ссылку и доступ к плейлисту YouTube."
                    if str(exc) == "limit":
                        detail = "В списке более 2 000 видео. Выберите меньший плейлист."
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
                self.notes[vid] = {"loading":"Скачиваю…","waiting":"Ждёт ASR","asr":"Распознаю…","error":"Ошибка","done":"Готово"}[state]
                row = str(self.items[vid]["index"])
                if self.tree.exists(row):
                    self.tree.item(row, **self.values(self.items[vid]))
                    self.tree.see(row)
                if state in ("done","error"):
                    self.finished.add(vid)
                    self.progress["value"] = len(self.finished)
                if not self.stop.is_set():
                    self.status.set(f"{len(self.finished)} из {len(self.chosen)}   ·   № {row}   ·   {detail}")
                continue
            self.busy = False
            if self.running:
                self.read_state()
                self.status.set(f"Готово {len(self.chosen)-len(self.remaining)} из {len(self.chosen)}. " +
                                ("Остальные можно продолжить. Подробности в отчёте." if self.remaining else "Файлы в папке архива."))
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
        if self.busy:
            if messagebox.askyesno("Остановить обработку?", "Завершить текущий этап и закрыть окно? Готовые файлы сохранятся."):
                self.pending_close = True
                self.pause_work()
        else:
            self.win.destroy()


def main():
    BASE.mkdir(exist_ok=True, parents=True)
    with (BASE / ".studio.lock").open("a+b") as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            messagebox.showinfo("LinguistPro", "Плейлисты уже открыты. Переключитесь в окно приложения.")
            return
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
        win = tk.Tk()
        Studio(win)
        win.mainloop()


if __name__ == "__main__":
    main()
