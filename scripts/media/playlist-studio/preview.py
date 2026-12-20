"""One optional playback window. No media is written to the user's archive here."""
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import time
import tkinter as tk
from tkinter import ttk
import tempfile
from urllib.request import urlopen
import webbrowser

from archive import FLAGS, tool
from playlist_view import video_url

WHEEL = "python_vlc-3.0.21203-py3-none-any.whl"
WIDTH, HEIGHT = 576, 324


CLIP_SECONDS = 30
_preview_slot = threading.Lock()


def clip(vid, cancelled=lambda: False):
    """Resolve just the start in yt-dlp. VLC only receives a local pathname."""
    url = video_url(vid)
    tmp = tempfile.TemporaryDirectory(prefix="lp-preview-", ignore_cleanup_errors=True)
    target = Path(tmp.name) / "preview.mp4"
    args = ["yt-dlp.exe", *FLAGS, "--no-playlist", "--no-progress", "--quiet",
            "--match-filter", "!is_live & !is_upcoming", "--download-sections", f"*0-{CLIP_SECONDS}",
            "--ffmpeg-location", str(tool.FFMPEG.parent), "--merge-output-format", "mp4",
            "-f", "bv[height<=360][ext=mp4][protocol=https]+ba[ext=m4a][protocol=https]/b[ext=mp4][height<=480][protocol=https]",
            "-o", str(target), "--", url]
    try:
        with _preview_slot:
            if cancelled():
                tmp.cleanup()
                return None
            result = subprocess.run(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                    timeout=40, creationflags=subprocess.CREATE_NO_WINDOW)
        if result.returncode or not target.is_file() or not target.stat().st_size:
            raise ValueError("Нет фрагмента")
        return tmp
    except Exception:
        tmp.cleanup()
        raise


def poster(vid, video):
    # One thumbnail on request. Never fetch a thumbnail for every row of a playlist.
    args = [str(tool.FFMPEG), "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe"]
    raw = None
    if video:
        args.extend(["-ss", "0.4", "-i", str(video)])
    else:
        video_url(vid)
        with urlopen("https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg", timeout=5) as r:
            raw = r.read(1024 * 1024)
        args.extend(["-f", "mjpeg", "-i", "pipe:0"])
    args.extend(["-vf", f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=decrease,pad={WIDTH}:{HEIGHT}:(ow-iw)/2:(oh-ih)/2",
                 "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"])
    result = subprocess.run(args, capture_output=True, timeout=10, input=raw, creationflags=subprocess.CREATE_NO_WINDOW)
    return result.stdout


def vlc_instance():
    wheel = Path(__file__).with_name(WHEEL)
    if wheel.is_file() and str(wheel) not in sys.path:
        sys.path.append(str(wheel))
    import vlc
    return vlc.Instance("--quiet", "--no-video-title-show", "--no-media-library", "--no-metadata-network-access")


def clock(seconds):
    mins, secs = divmod(max(0, int(seconds)), 60)
    return f"{mins // 60}:{mins % 60:02d}:{secs:02d}" if mins >= 60 else f"{mins:02d}:{secs:02d}"


class Preview:
    def __init__(self, parent, item, files, instance_factory=vlc_instance):
        self.vid, self.files = item["video_id"], files
        self.instance_factory = instance_factory
        self.temp = None
        self.events_lock = threading.Lock()
        self.duration = item.get("duration_sec") or 0
        if not files.video:
            self.duration = min(self.duration or CLIP_SECONDS, CLIP_SECONDS)
        self.description = "Видео на ПК" if files.video else "Первые 30 секунд · без добавления в архив"
        self.events = queue.Queue()
        self.instance = self.player = self.image = None
        self.closed = self.started = self.dragging = self.muted = False
        self.window = win = tk.Toplevel(parent)
        win.title("Предпросмотр · LinguistPro")
        win.transient(parent)
        win.resizable(False, False)
        win.protocol("WM_DELETE_WINDOW", self.close)
        win.bind("<Escape>", lambda _e: self.close())
        panel = ttk.Frame(win, padding=14)
        panel.pack()
        ttk.Label(panel, text=item["title"], font=("Segoe UI", 12, "bold"),
                  wraplength=WIDTH, justify="left").pack(anchor="w", pady=(0,10))
        self.canvas = tk.Canvas(panel, width=WIDTH, height=HEIGHT, background="#102626",
                                highlightthickness=0, cursor="hand2")
        self.canvas.pack()
        self.canvas.create_text(WIDTH/2, HEIGHT/2, text="▶", font=("Segoe UI Symbol", 25), fill="white")
        self.canvas.bind("<Button-1>", lambda _e: self.toggle())
        self.seek = ttk.Scale(panel, from_=0, to=max(1,self.duration), state="disabled")
        self.seek.pack(fill="x", pady=(6, 4))
        self.seek.bind("<ButtonPress-1>", self.seek_start)
        self.seek.bind("<ButtonRelease-1>", self.seek_end)
        self.seek.bind("<Left>", lambda e: self.jump(-5))
        self.seek.bind("<Right>", lambda e: self.jump(5))
        controls = ttk.Frame(panel)
        controls.pack(fill="x")
        self.play = ttk.Button(controls, text="▶  Воспроизвести", style="Main.TButton", command=self.toggle)
        self.play.pack(side="left")
        self.audio_button = ttk.Button(controls, text="Без звука", state="disabled", command=self.mute)
        self.audio_button.pack(side="left", padx=8)
        self.timer = ttk.Label(controls, text="00:00  /  " + clock(self.duration))
        self.timer.pack(side="left")
        ttk.Button(controls, text="YouTube ↗", command=lambda: webbrowser.open_new_tab(video_url(self.vid))).pack(side="right")
        self.message = ttk.Label(panel, text=self.description,
                                 foreground="#486364", wraplength=WIDTH)
        self.message.pack(anchor="w", pady=(8, 0))
        if files.folder:
            path = ttk.Frame(panel)
            path.pack(fill="x", pady=(8,0))
            ttk.Button(path, text="Открыть папку", command=lambda: os.startfile(files.folder)).pack(side="right")
            ttk.Label(path, text=str(files.folder.parent) + "\n" + files.folder.name,
                      foreground="#486364", wraplength=410).pack(side="left")
        win.update_idletasks()
        x = parent.winfo_rootx() + (parent.winfo_width()-win.winfo_width())//2
        y = parent.winfo_rooty() + (parent.winfo_height()-win.winfo_height())//2
        win.geometry(f"+{x}+{y}")
        self.play.focus_set()
        self.load("poster", lambda: poster(self.vid, files.video))
        self.tick = win.after(100, self.poll)

    def load(self, kind, fn):
        def work():
            try:
                value = fn()
            except Exception:
                value = None
            with self.events_lock:
                if not self.closed:
                    self.events.put((kind, value))
                elif kind == "clip" and value:
                    value.cleanup()
        threading.Thread(target=work, daemon=kind == "poster").start()

    def toggle(self):
        if self.player:
            self.player.pause()
        elif not self.started:
            self.started = True
            self.play.configure(state="disabled", text="Открываю…")
            if self.files.video:
                self.begin(self.files.video)
            elif self.temp:
                self.begin(Path(self.temp.name) / "preview.mp4")
            else:
                self.message.configure(text="Готовлю короткий фрагмент с YouTube…")
                self.load("clip", lambda: clip(self.vid, lambda: self.closed))

    def begin(self, source):
        if not source:
            self.failed()
            return
        try:
            if not self.instance:
                self.instance = self.instance_factory()
            player = self.player = self.instance.media_player_new()
            media = self.instance.media_new_path(str(source))
            player.set_media(media)
            media.release()
            self.canvas.delete("all")
            player.set_hwnd(self.canvas.winfo_id())
            player.video_set_mouse_input(False)
            player.video_set_key_input(False)
            self.deadline = time.monotonic() + 18
            if player.play() < 0:
                self.failed()
        except Exception:
            self.failed()

    def failed(self):
        self.release_player()
        self.message.configure(text="Не удалось включить предпросмотр. Откройте видео на YouTube.")
        self.play.configure(text="Повторить", state="normal")

    def mute(self):
        if self.player:
            self.muted = not self.muted
            self.player.audio_set_mute(self.muted)
            self.audio_button.configure(text="Включить звук" if self.muted else "Без звука")

    def seek_start(self, _event):
        self.dragging = True

    def seek_end(self, event):
        self.dragging = False
        if self.player and self.player.is_seekable():
            self.player.set_time(int(max(0, min(1, event.x / self.seek.winfo_width())) * self.duration * 1000))

    def jump(self, seconds):
        if self.player and self.player.is_seekable():
            self.player.set_time(max(0, self.player.get_time() + seconds * 1000))
        return "break"

    def show_poster(self):
        if not self.player and self.image:
            self.canvas.delete("all")
            self.canvas.create_image(0, 0, image=self.image, anchor="nw")
            cx, cy = WIDTH//2, HEIGHT//2
            self.canvas.create_oval(cx-28,cy-28,cx+28,cy+28,fill="#006758",outline="white",width=2)
            self.canvas.create_polygon(cx-6,cy-12,cx-6,cy+12,cx+12,cy,fill="white")

    def poll(self):
        while not self.events.empty():
            kind, value = self.events.get()
            if kind == "clip":
                self.temp = value
                self.begin(Path(value.name) / "preview.mp4" if value else None)
            elif value:
                try:
                    self.image = tk.PhotoImage(data=value, format="png")
                    self.show_poster()
                except tk.TclError:
                    pass
        if self.player:
            state = str(self.player.get_state()).rsplit(".", 1)[-1]
            if state in ("Playing", "Paused"):
                if self.deadline:
                    self.deadline = None
                    self.player.audio_set_mute(self.muted)
                    self.message.configure(text=self.description)
                self.play.configure(state="normal", text="Ⅱ  Пауза" if state == "Playing" else "▶  Продолжить")
                self.audio_button.configure(state="normal")
                self.duration = max(1, self.player.get_length() / 1000 if self.player.get_length() > 0 else self.duration)
                self.seek.configure(to=self.duration, state="normal" if self.player.is_seekable() else "disabled")
                if not self.dragging:
                    current = max(0, self.player.get_time() / 1000)
                    self.seek.set(current)
                    self.timer.configure(text=f"{clock(current)}  /  {clock(self.duration)}")
            elif state == "Ended":
                if self.deadline:
                    self.failed()
                else:
                    self.release_player()
                    self.play.configure(state="normal", text="▶  Сначала")
            elif state in ("Stopped","Error") or (self.deadline and time.monotonic() > self.deadline):
                self.failed()
        self.tick = self.window.after(160, self.poll)

    def release_player(self):
        if self.player:
            self.player.stop()
            self.player.release()
            self.player = None
        self.started = False
        self.seek.configure(state="disabled")
        self.seek.set(0)
        self.audio_button.configure(state="disabled")
        self.show_poster()

    def close(self):
        if not self.closed:
            with self.events_lock:
                self.closed = True
                while not self.events.empty():
                    kind, value = self.events.get()
                    if kind == "clip" and value:
                        value.cleanup()
            self.window.after_cancel(self.tick)
            self.release_player()
            if self.instance:
                self.instance.release()
            if self.temp:
                self.temp.cleanup()
            self.window.destroy()
