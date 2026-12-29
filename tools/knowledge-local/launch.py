"""LinguistPro Knowledge Library. Local launcher only; explicit start and pairing."""
from __future__ import annotations

import argparse
import hashlib
import json
import locale
import os
from pathlib import Path
from queue import Empty, Queue
import shutil
import subprocess
import sys
import threading
import webbrowser

SITE = 'https://linguistpro.kolosei.com/knowledge.html'
RIVOK_FILE = 'heb_rivok.traineddata'
RIVOK_SHA256 = '48119fd81f779b3644103b5726f7e08bedfd33cc7f34fa33e13d8cc13ec56d3e'
LANG = ('ru', 'en', 'he')
FIELDS = ('data', 'catalog', 'root', 'model', 'interpreter', 'models')
LABELS = r"""name|Моя библиотека|My library|הספרייה שלי
source|Какие книги подключить|Choose books to index|בחירת ספרים למפתוח
folder|Папка|Folder|תיקייה
catalog|Каталог CSV|CSV catalogue|קטלוג CSV
browse|Выбрать|Browse|בחירה
private|Оригиналы остаются на этом компьютере. Открытые книги и поисковые запросы не отправляются на сайт.|Originals stay on this PC. Opened books and searches are not sent to the website.|המקור נשאר במחשב. הספרים שפתחתם והחיפושים אינם נשלחים לאתר.
optional|Дополнительные возможности|Optional features|אפשרויות נוספות
lexical|Поиск по словам работает без моделей. Здесь используются только файлы, которые уже есть на ПК.|Word search works without models. Only files already on this computer are used.|חיפוש מילים זמין ללא מודל. התוכנה משתמשת רק בקבצים הנמצאים במחשב.
semantic|Поиск по смыслу · E5|Semantic search · E5|חיפוש לפי משמעות · E5
model|Папка модели E5|E5 model folder|תיקיית מודל E5
interpreter|Python для E5|Python for E5|Python עבור E5
device|Индексация|Index with|מפתוח באמצעות
runtime|Выбирайте только доверенный python.exe с torch, transformers и numpy. На CPU первая обработка может занять много времени.|Choose a trusted python.exe with torch, transformers and numpy. Initial indexing can be slow on CPU.|בחרו קובץ python.exe מהימן עם torch, transformers ו־numpy. מפתוח ראשוני במעבד עשוי להימשך זמן רב.
ocr|Распознавать сканы · OCR|Recognize scans · OCR|זיהוי טקסט בסריקות · OCR
models|Языковые файлы|Language folder|תיקיית שפות
workers|Потоки обработки|Workers|תהליכי עיבוד
ocrHelp|Для иврита выберите папку с heb_rivok.traineddata (Rivok Hebrew 2.2, int8). Эта модель читает также огласовки, английский и цифры. Другие языковые файлы рядом с ней не используются. Папка с heb.traineddata без Rivok включает Tesseract Fast.|Choose the folder containing heb_rivok.traineddata (Rivok Hebrew 2.2, int8). It also reads vowel points, English and digits. Other language files in that folder are ignored. A folder with heb.traineddata but no Rivok selects Tesseract Fast.|בחרו את התיקייה שמכילה את heb_rivok.traineddata מדגם Rivok Hebrew 2.2 בגרסת int8. המודל מזהה גם ניקוד, אנגלית וספרות. קובצי שפה נוספים בתיקייה לא ישמשו לזיהוי. תיקייה עם heb.traineddata בלי Rivok מפעילה את Tesseract Fast.
start|Запустить библиотеку|Start library|הפעלת הספרייה
exit|Выйти|Exit|יציאה
change|Другой каталог|Switch catalogue|החלפת קטלוג
setup|Как настроить|Setup guide|מדריך הגדרה
waiting|Подготовка…|Preparing…|בהכנה…
stopping|Закрываем подключение…|Closing connection…|החיבור נסגר…
choose|Выберите папку книг или существующий файл CSV.|Select a folder of books or an existing CSV file.|בחרו תיקיית ספרים או קובץ CSV קיים.
dependencies|Проверьте Python 3.11 или новее с PyMuPDF и Node.js 22 или новее. Ничего не установлено автоматически.|Check Python 3.11 or later with PyMuPDF and Node.js 22 or later. Nothing was installed automatically.|בדקו שנמצאים Python בגרסה 3.11 ומעלה עם PyMuPDF ו־Node.js בגרסה 22 ומעלה. לא הותקן דבר באופן אוטומטי.
badProfile|Не удалось прочитать профиль. Проверьте файл настроек или выберите источник вручную.|Cannot read the profile. Check the settings file or select the source manually.|לא ניתן לקרוא את הפרופיל. בדקו את קובץ ההגדרות או בחרו מקור ידנית.
badData|Папка индекса должна быть за пределами коллекции. Выберите более конкретную папку с книгами.|The index must be outside the collection. Choose a more specific folder of books.|האינדקס חייב להיות מחוץ לאוסף. בחרו תיקייה ממוקדת יותר.
badModel|Нужна папка модели E5 с шестью файлами и путь к python.exe для этой модели.|Select an E5 folder with all six files and the model’s python.exe.|בחרו תיקיית E5 עם ששת הקבצים ואת python.exe של המודל.
badOcr|Выберите папку, где лежит heb_rivok.traineddata или прежний файл heb.traineddata.|Choose the folder containing heb_rivok.traineddata or the older heb.traineddata file.|בחרו תיקייה שבה נמצא heb_rivok.traineddata או הקובץ הקודם heb.traineddata.
badRivok|Файл heb_rivok.traineddata отличается от Rivok 2.2 int8. Проверьте версию по ссылке в инструкции.|The file does not match Rivok 2.2 int8. Check the version linked in the setup guide.|הקובץ אינו תואם לגרסת Rivok 2.2 int8. בדקו את הגרסה בקישור שבמדריך.
busy|Подключение уже используется. Проверьте другое окно библиотеки и повторите попытку.|The connection is already in use. Check other library windows and try again.|החיבור כבר בשימוש. בדקו אם חלון אחר של הספרייה פתוח ונסו שוב.
failure|Не удалось выполнить действие. Проверьте доступ к папкам, свободное место и настройки.|Action failed. Check folder access, free space and settings.|הפעולה נכשלה. בדקו הרשאות גישה, שטח פנוי והגדרות.
pair|Подключение браузера|Browser access|חיבור הדפדפן
hint|Откройте «Мою библиотеку» в своём аккаунте, выберите «На этом ПК» и введите код только на сайте linguistpro.kolosei.com. Не передавайте код другим людям.|In your account open My library, choose This PC and enter this code only on linguistpro.kolosei.com. Keep it private.|בחשבון שלכם פתחו את הספרייה שלי, בחרו ״במחשב הזה״ והזינו את הקוד רק באתר linguistpro.kolosei.com. שמרו אותו בסוד.
code|Код действует ещё|Code valid for|זמן שנותר לקוד
expired|Нужен новый код|New code needed|נדרש קוד חדש
paired|Браузер на связи|Browser recently active|הדפדפן היה פעיל לאחרונה
trusted|Браузер сохранён|Browser trusted|הדפדפן מוכר
temporary|Временное подключение|Temporary connection|חיבור זמני
revoked|Браузер отключён|Browser disconnected|הדפדפן מנותק
activeHint|Браузер обращался к этой библиотеке за последнюю минуту. В том же профиле браузера и аккаунте повторный код не понадобится.|This browser accessed the library within the last minute. You can reconnect with the same browser profile and account without a new code.|הדפדפן ניגש לספרייה בדקה האחרונה. באותו פרופיל דפדפן ובאותו חשבון לא יידרש קוד חדש.
trustedHint|Сейчас нет активной связи. Откройте библиотеку в том же профиле браузера и аккаунте, чтобы продолжить без кода. Кнопка открывает браузер по умолчанию.|No recent activity. Open the library in the same browser profile and site account to reconnect without a code. The button opens your default browser.|אין פעילות אחרונה. פתחו את הספרייה באותו פרופיל דפדפן ובאותו חשבון כדי להתחבר ללא קוד. הכפתור פותח את דפדפן ברירת המחדל.
temporaryHint|Это временный доступ для прежней версии. Обновите страницу сайта и используйте новый код один раз, чтобы запомнить этот браузер.|This session is for an older client. Reload the site and use a new code once to remember the browser.|זהו חיבור זמני לגרסה קודמת. רעננו את האתר והשתמשו בקוד חדש פעם אחת כדי לזכור את הדפדפן.
revokedHint|Для подключения к той же учётной записи нажмите «Новый код». Книги и индекс сохранены.|To connect again with the same site account, choose New code. Your books and index are intact.|לחיבור מחדש באותו חשבון בחרו בקוד חדש. הספרים והאינדקס נשמרו.
renew|Новый код|New code|קוד חדש
revoke|Отозвать доступ|Revoke access|ביטול גישה
confirmRenew|Выпустить новый код? Текущий код и доступ во всех вкладках перестанут действовать. Подключить библиотеку снова можно будет только в том же аккаунте.|Issue a new code? This will invalidate the old code and disconnect all tabs. You can pair again only with the same account.|להפיק קוד חדש? הקוד הקודם והגישה מכל הלשוניות יבוטלו. ניתן יהיה להתחבר מחדש רק באותו חשבון.
confirmRevoke|Отозвать доступ браузера и закрыть все подключения к этой библиотеке? Привязка к аккаунту, индекс и файлы сохранятся.|Revoke browser access and disconnect all tabs from this library? The account binding, index and files will remain.|לבטל את גישת הדפדפן ולנתק את כל הלשוניות מהספרייה? השיוך לחשבון, האינדקס והקבצים יישמרו.
open|Открыть библиотеку|Open library|פתיחת הספרייה
processing|Идёт индексация|Indexing|מתבצע מפתוח
paused|На паузе|Paused|מושהה
idle|Индекс на компьютере|Index on this PC|אינדקס במחשב
error|Обработка прервана. Проверьте настройки.|Processing stopped. Check settings.|העיבוד נעצר. בדקו את ההגדרות.
pause|Пауза|Pause|השהיה
resume|Продолжить|Resume|המשך
scan|Обновить индекс|Update index|עדכון האינדקס
files|Файлы|Files|קבצים
pages|Страницы и абзацы|Pages and paragraphs|עמודים ופסקאות
documents|Документы|Documents|מסמכים
errors|Ошибки|Errors|שגיאות
duplicates|Дубликаты|Duplicates|כפילויות
recognized|Распознано|Recognized|זוהו
pending|Ожидают OCR|Awaiting OCR|ממתינים לזיהוי
review|Без надёжного текста, включая пустые|No reliable text, including blanks|ללא טקסט מהימן, כולל עמודים ריקים
processed|Проверено текущей моделью|Evaluated by current model|נבדקו במודל הנוכחי
retained|Сохранено из Tesseract Fast|Kept from Tesseract Fast|נשמרו מ־Tesseract Fast
embedded|Страниц E5|E5 pages|עמודים במודל E5
neuralPending|Ожидают E5|Awaiting E5|ממתינים למודל E5
words|Сейчас доступен поиск по словам. Модель E5 пока не используется.|Word search is available. E5 is not currently active.|חיפוש מילים זמין. מודל E5 אינו פעיל כרגע.
ready|Доступен поиск по смыслу. Поиск использует CPU.|Semantic search is available. Queries run on CPU.|חיפוש לפי משמעות זמין. השאילתות רצות במעבד.
keep|Оставить обработку книг в фоне после закрытия окна?\n\nДа — продолжить на ПК без подключения к сайту.\nНет — остановить обработку, сохранив индекс.\nОтмена — вернуться к библиотеке.|Keep processing books in the background?\n\nYes — continue locally without the website connection.\nNo — stop processing and keep the index.\nCancel — return to the library.|להמשיך לעבד ספרים ברקע אחרי סגירת החלון?\n\nכן — המשך עיבוד מקומי ללא חיבור לאתר.\nלא — עצירת העיבוד ושמירת האינדקס.\nביטול — חזרה לספרייה.
switch|Отключить сайт и остановить обработку этого каталога? Индекс сохранится.|Disconnect the site and stop processing this catalogue? The index will be kept.|לנתק את האתר ולעצור את עיבוד הקטלוג? האינדקס יישמר.""".splitlines()
TEXT = {parts[0]: dict(zip(LANG, parts[1:], strict=True)) for parts in (s.replace(r'\n', '\n').split('|') for s in LABELS)}


class SetupError(Exception):
    """Display only localized categories, never a raw path, token or traceback."""


def base_folder():
    local = os.environ.get('LOCALAPPDATA')
    if not local:
        raise SetupError('badProfile')
    return Path(local).resolve() / 'LinguistPro' / 'Knowledge'


def manifest_id(kind, path):
    value = kind + ':' + os.path.normcase(str(path.resolve()))
    return hashlib.sha256(value.encode('utf-8')).hexdigest()[:24]


def load_profile(path):
    """Read the supplied profile, never modify it. No code or token in this format."""
    if path.stat().st_size > 65536:
        raise SetupError('badProfile')
    raw = json.loads(path.read_text(encoding='utf-8-sig'))
    if not isinstance(raw, dict):
        raise SetupError('badProfile')
    result = {}
    for key in FIELDS:
        value = raw.get(key)
        if not value:
            continue
        if not isinstance(value, str) or not Path(value).is_absolute():
            raise SetupError('badProfile')
        result[key] = value
    result['device'] = 'cuda' if raw.get('device') == 'cuda' else 'cpu'
    workers = raw.get('workers')
    result['workers'] = workers if type(workers) is int and workers in range(1, 5) else 2
    result['lang'] = raw.get('lang') if raw.get('lang') in LANG else ''
    return result


def checked(values, base, initial):
    """Prepare paths without creating any file. A different source gets a fresh index."""
    kind = 'root' if values.get('root') else 'catalog'
    source = Path(values.get(kind) or '')
    if not source.is_absolute():
        raise SetupError('choose')
    source = source.resolve()
    if kind == 'root':
        if not source.is_dir():
            raise SetupError('choose')
        root = source
    else:
        if source.suffix.lower() != '.csv' or not source.is_file():
            raise SetupError('choose')
        root = source.parent
    data = base / manifest_id(kind, source)
    if initial.get('data') and initial.get(kind) and source == Path(initial[kind]).resolve():
        data = Path(initial['data'])
    data = data.resolve()
    if (data.is_relative_to(root) or base.resolve().is_relative_to(root) or root.is_relative_to(data)
            or (kind == 'root' and root == Path(root.anchor))):
        raise SetupError('badData')
    catalog = data / 'folder.csv' if kind == 'root' else source
    model = interpreter = models = None
    if values.get('semantic'):
        model, interpreter = Path(values['model']), Path(values['interpreter'])
        files = ('config.json', 'model.safetensors', 'tokenizer.json', 'tokenizer_config.json',
                 'special_tokens_map.json', 'sentencepiece.bpe.model')
        if (not model.is_absolute() or not all((model / f).is_file() for f in files)
                or not interpreter.is_absolute() or not interpreter.is_file()
                or interpreter.name.lower() != 'python.exe'):
            raise SetupError('badModel')
    if values.get('ocr'):
        models = Path(values['models'])
        if not models.is_absolute():
            raise SetupError('badOcr')
        rivok = models / RIVOK_FILE
        if rivok.is_file():
            # Match the worker's single permitted Rivok snapshot. Never silently
            # switch to another installed model after a failed integrity check.
            try:
                with rivok.open('rb') as stream:
                    if hashlib.file_digest(stream, 'sha256').hexdigest() != RIVOK_SHA256:
                        raise SetupError('badRivok')
            except OSError as exc:
                raise SetupError('badRivok') from exc
        elif not (models / 'heb.traineddata').is_file():
            raise SetupError('badOcr')
    return argparse.Namespace(data=data, root=source if kind == 'root' else None, catalog=catalog,
                              model=model, interpreter=interpreter, models=models,
                              device=values['device'], workers=int(values['workers']))


def preferences(settings, lang):
    return {**{k: str(getattr(settings, k)) if getattr(settings, k) else None for k in FIELDS},
            'device': settings.device, 'workers': settings.workers, 'lang': lang}

def status_lines(status, semantic, ocr, t):
    def count(key):
        value = status.get(key)
        return f'{value:,}'.replace(',', ' ') if isinstance(value, int) else '—'
    def group(items):
        return '   ·   '.join(t(label) + ' ' + count(key) for label, key in items)

    result = [
        t('files') + '  ' + count('done') + ' / ' + count('total') + '   ·   '
        + group([('documents', 'documents'), ('pages', 'pages')]),
        group([('errors', 'errors'), ('duplicates', 'duplicates')])
    ]
    if ocr or status.get('ocrPages'):
        model = status.get('ocrModel')
        if model:
            result.append('OCR · ' + model)
        result.append(group([('recognized', 'ocrPages'), ('processed', 'ocrProcessed')]))
        result.append(group([('pending', 'ocrPending'), ('review', 'ocrReview')]))
        if status.get('ocrRivokPages') or status.get('ocrFastPages'):
            fast = t('retained') if model and 'Rivok' in model else 'Tesseract Fast'
            result.append('Rivok Hebrew 2.2 ' + count('ocrRivokPages') + '   ·   '
                          + fast + ' ' + count('ocrFastPages'))
    if semantic:
        result.append(group([('embedded', 'embedded'), ('neuralPending', 'neuralPending')]))
        result.append(t('ready') if status.get('model') and status.get('embedded') else t('words'))
    return '\n'.join(result)


def code_status(access):
    # A single short read under the same lock as the HTTP authorization check.
    with access.lock:
        now = access.clock()
        if access.code and now < access.expires and access.attempts < 7:
            left = int(access.expires - now)
            return access.code, 'code', f'{left // 60:02d}:{left % 60:02d}'
        live = [seen for expiry, seen in access.sessions.values() if expiry > now]
        if access.public_key:
            return '', 'paired' if live and now - max(live) < 60 else 'trusted', ''
        if live:
            return '', 'temporary', ''
        return '', 'expired' if access.code else 'revoked', ''


class Running:
    """Own only the interactive bridge. Detached index jobs can outlive this window."""
    def __init__(self, config, jobs, library, server):
        self.config = config
        self.jobs = jobs
        self.library = library
        self.server = server

    def close(self, keep):
        try:
            if not keep:
                self.jobs.stop()
        finally:
            try:
                self.server.shutdown()
            finally:
                self.server.server_close()


def launch(config, base, lang):
    import importlib.util
    if sys.version_info < (3, 11) or not shutil.which('node') or importlib.util.find_spec('fitz') is None:
        raise SetupError('dependencies')
    from jobs import Jobs
    from bridge import Bridge, Library
    from catalog_db import atom

    try:
        node = subprocess.run(['node', '--version'], check=True, capture_output=True, text=True,
                              timeout=6, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if int(node.stdout.strip().lstrip('v').split('.')[0]) < 22:
            raise SetupError('dependencies')
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise SetupError('dependencies') from exc

    # Reserve the loopback port before starting any jobs. A second launcher
    # must never stop, replace or duplicate another window's tasks.
    try:
        server = Bridge(None)
    except OSError as exc:
        raise SetupError('busy') from exc
    try:
        base.mkdir(parents=True, exist_ok=True)
        # Check profile storage before creating a detached job. Failure must
        # never leave a newly launched job behind an inaccessible setup screen.
        atom(base / 'last-choice.json', preferences(config, lang))
        jobs = Jobs(config)
        jobs.start()
        # Keep search on the CPU even if background indexing uses a dedicated GPU.
        server.library = Library(config.data, config.catalog, config.model, config.interpreter, device='cpu',
                                 ensure_jobs=jobs, source_root=config.root)
        threading.Thread(target=server.serve_forever, daemon=True).start()
    except Exception:
        server.server_close()
        raise
    return Running(config, jobs, server.library, server)


# Native widgets are imported only on interactive launch. Tests do not open a GUI.
class Window:
    def __init__(self, root, base, initial, warning=''):
        import tkinter as tk
        from tkinter import ttk, filedialog, messagebox
        self.tk, self.ttk = tk, ttk
        self.dialog, self.questions = filedialog, messagebox
        self.root, self.base, self.initial = root, base, initial
        self.active = None
        self.terminated = False
        self.waiting = False
        self.frozen = []
        self.queue = Queue()
        self.snapshots = Queue()
        self.pending_status = None
        self.warning = warning
        self.status = {}
        self.counter = 0
        try:
            lang = locale.getlocale()[0] or ''
        except ValueError:
            lang = ''
        self.lang = tk.StringVar(value=initial.get('lang') or ('he' if lang.lower().startswith(('he', 'iw')) else
                                                              'ru' if lang.lower().startswith('ru') else 'en'))
        self.kind = tk.StringVar(value='root' if initial.get('root') or not initial.get('catalog') else 'catalog')
        self.fields = {k: tk.StringVar(value=initial.get(k, '')) for k in FIELDS}
        if initial.get('root'):
            self.fields['catalog'].set('')
        self.options = {
            'semantic': tk.BooleanVar(value=bool(initial.get('model'))),
            'ocr': tk.BooleanVar(value=bool(initial.get('models'))),
            'device': tk.StringVar(value=initial.get('device', 'cpu')),
            'workers': tk.StringVar(value=str(initial.get('workers', 2)))
        }
        self.primary = '#10665c'
        self.ink = '#173533'
        self.muted = '#526766'
        self.bg = '#f5f7f3'
        root.title('LinguistPro · Knowledge Library')
        root.geometry(f'{min(850, root.winfo_screenwidth()-32)}x{min(780, root.winfo_screenheight()-95)}')
        root.minsize(510, 400)
        root.configure(background=self.bg)
        root.protocol('WM_DELETE_WINDOW', self.close)
        style = ttk.Style(root)
        if 'clam' in style.theme_names():
            style.theme_use('clam')
        style.configure('.', font=('Segoe UI', 11), foreground=self.ink, background='white')
        style.configure('TButton', background='#eaf2ec', foreground=self.primary, borderwidth=0, padding=(14, 8))
        style.map('TButton', background=[('active', '#d8e9e0')])
        style.configure('Accent.TButton', font=('Segoe UI', 11, 'bold'), background=self.primary, foreground='white')
        style.map('Accent.TButton', background=[('active', '#084b45')])
        style.configure('TEntry', padding=6, fieldbackground='#fafcfb')
        style.configure('TCombobox', padding=6)
        style.configure('TProgressbar', background=self.primary, troughcolor='#d7e3d9')
        self.top = tk.Frame(root, bg=self.bg, padx=22, pady=12)
        self.top.pack(fill='x')
        self.footer = tk.Frame(root, bg='white', padx=22, pady=12)
        self.footer.pack(fill='x', side='bottom')
        self.canvas = tk.Canvas(root, bg=self.bg, highlightthickness=0)
        scroll = ttk.Scrollbar(root, orient='vertical', command=self.canvas.yview)
        self.canvas.configure(yscrollcommand=scroll.set)
        scroll.pack(side='right', fill='y')
        self.canvas.pack(fill='both', expand=True)
        self.body = tk.Frame(self.canvas, bg=self.bg, padx=18)
        inner = self.canvas.create_window(0, 0, window=self.body, anchor='nw')
        self.canvas.bind('<Configure>', lambda e: self.canvas.itemconfigure(inner, width=e.width))
        self.body.bind('<Configure>', lambda _: self.canvas.configure(scrollregion=self.canvas.bbox('all')))
        root.bind_all('<MouseWheel>', self.scroll)
        root.bind_all('<FocusIn>', self.ensure_visible)
        self.render()
        root.after(150, self.poll)

    def t(self, name):
        return TEXT[name][self.lang.get()]

    def scroll(self, event):
        if self.body.winfo_height() > self.canvas.winfo_height() and event.delta:
            self.canvas.yview_scroll(-1 if event.delta > 0 else 1, 'units')

    def ensure_visible(self, event):
        if not str(event.widget).startswith(str(self.body) + '.'):
            return
        height = self.body.winfo_height()
        if height <= self.canvas.winfo_height():
            return
        y = event.widget.winfo_rooty() - self.body.winfo_rooty()
        if y < self.canvas.canvasy(0) or y + event.widget.winfo_height() > self.canvas.canvasy(self.canvas.winfo_height()):
            self.canvas.yview_moveto(max(0, y - 24) / height)

    def label(self, parent, text='', style='body', **kwargs):
        size = {'title': 17, 'head': 14, 'code': 22, 'small': 10}.get(style, 11)
        font = ('Consolas' if style == 'code' else 'Segoe UI', size, 'bold' if style in ('head', 'title', 'code') else 'normal')
        color = self.primary if style == 'code' else self.muted if style == 'small' else self.ink
        label = self.tk.Label(parent, text=text, font=font, fg=color, bg=parent.cget('bg'),
                              anchor=self.anchor, justify=self.side, **kwargs)
        return label

    def line(self, parent, text, style='body'):
        label = self.label(parent, text, style)
        label.pack(fill='x', pady=4)
        label.bind('<Configure>', lambda event: label.configure(wraplength=max(100, event.width-8)))
        return label

    def row(self, parent):
        row = self.tk.Frame(parent, bg=parent.cget('bg'))
        row.pack(fill='x', pady=5)
        return row

    def card(self):
        box = self.tk.Frame(self.body, bg='white', padx=18, pady=12,
                            highlightbackground='#d7dfdb', highlightthickness=1)
        box.pack(fill='x', pady=(0, 12))
        return box

    def button(self, parent, key, fn, primary=False, opposite=False):
        widget = self.ttk.Button(parent, text=self.t(key), command=fn,
                                 style='Accent.TButton' if primary else 'TButton')
        widget.pack(side=self.opposite if opposite else self.side, padx=4, pady=2)
        return widget

    def choose(self, key):
        if key in ('catalog', 'interpreter'):
            ext = '*.csv' if key == 'catalog' else 'python.exe'
            path = self.dialog.askopenfilename(parent=self.root, filetypes=[(self.t(key), ext)])
        else:
            path = self.dialog.askdirectory(parent=self.root, mustexist=True)
        if path:
            self.fields[key].set(path)

    def path_row(self, parent, key):
        row = self.row(parent)
        if key not in ('root', 'catalog'):
            self.label(row, self.t(key), width=16).pack(side=self.side)
        self.button(row, 'browse', lambda: self.choose(key), opposite=True)
        entry = self.ttk.Entry(row, textvariable=self.fields[key], width=12)
        entry.pack(fill='x', expand=True, side=self.side)
        entry.xview_moveto(1)

    def refresh(self):
        if not self.waiting:
            self.render()

    def options_view(self):
        c = self.card()
        self.line(c, self.t('source'), 'head')
        source = self.row(c)
        for k, name in [('root', 'folder'), ('catalog', 'catalog')]:
            self.ttk.Radiobutton(source, text=self.t(name), variable=self.kind, value=k,
                                 command=self.refresh).pack(side=self.side, padx=(0, 14))
        self.path_row(c, self.kind.get())
        self.line(c, self.t('private'), 'small')

        c = self.card()
        self.line(c, self.t('optional'), 'head')
        self.line(c, self.t('lexical'), 'small')
        self.ttk.Checkbutton(c, text=self.t('semantic'), variable=self.options['semantic'],
                             command=self.refresh).pack(anchor=self.anchor, pady=6)
        if self.options['semantic'].get():
            self.path_row(c, 'model')
            self.path_row(c, 'interpreter')
            row = self.row(c)
            self.label(row, self.t('device'), width=16).pack(side=self.side)
            for value in ('cpu', 'cuda'):
                self.ttk.Radiobutton(row, text=value.upper(), variable=self.options['device'],
                                     value=value).pack(side=self.side, padx=6)
            self.line(c, self.t('runtime'), 'small')
        self.ttk.Separator(c).pack(fill='x', pady=6)
        self.ttk.Checkbutton(c, text=self.t('ocr'), variable=self.options['ocr'],
                             command=self.refresh).pack(anchor=self.anchor, pady=6)
        if self.options['ocr'].get():
            self.path_row(c, 'models')
            row = self.row(c)
            self.label(row, self.t('workers'), width=16).pack(side=self.side)
            self.ttk.Combobox(row, values=('1', '2', '3', '4'), textvariable=self.options['workers'],
                              state='readonly', width=5).pack(side=self.side)
            self.line(c, self.t('ocrHelp'), 'small')
        self.button(self.footer, 'start', self.start, True)
        self.button(self.row(c), 'setup', lambda: webbrowser.open_new_tab(SITE.replace('.html', '-setup.html')))

    def running_view(self):
        c = self.card()
        self.line(c, self.t('pair'), 'head')
        self.connection_hint = self.line(c, self.t('hint'))
        self.code = self.line(c, '', 'code')
        self.expiry = self.line(c, '', 'small')
        row = self.row(c)
        self.button(row, 'open', self.open_library, True)
        controls = self.row(c)
        self.button(controls, 'renew', self.renew)
        self.revoke_button = self.button(controls, 'revoke', self.revoke)
        c = self.card()
        self.phase = self.line(c, '', 'head')
        self.bar = self.ttk.Progressbar(c, maximum=1, mode='determinate')
        self.bar.pack(fill='x', pady=10)
        self.summary = self.line(c, '')
        row = self.row(c)
        self.pause = self.button(row, 'pause', self.toggle)
        self.scan = self.button(row, 'scan', lambda: self.control('scan'))
        self.button(self.footer, 'change', self.change)
        self.display()

    def render(self):
        self.side, self.opposite, self.anchor = ('right', 'left', 'e') if self.lang.get() == 'he' else ('left', 'right', 'w')
        for parent in (self.body, self.top, self.footer):
            for item in parent.winfo_children():
                item.destroy()
        self.root.title('LinguistPro · ' + self.t('name'))
        self.label(self.top, 'LinguistPro', 'title').pack(side=self.side)
        language = self.ttk.Combobox(self.top, textvariable=self.lang, width=5, state='readonly', values=LANG)
        language.pack(side=self.opposite)
        language.bind('<<ComboboxSelected>>', lambda _: self.refresh())
        self.label(self.top, self.t('name'), 'small').pack(side=self.side, padx=14)
        self.alert = self.line(self.footer, self.t(self.warning) if self.warning else '', 'small')
        self.alert.configure(fg='#8c3321')
        self.button(self.footer, 'exit', self.close, opposite=True)
        if self.active:
            self.running_view()
        else:
            self.options_view()

    def display(self):
        if not self.active:
            return
        code, key, remaining = code_status(self.active.library.access)
        hint = {'paired': 'activeHint', 'trusted': 'trustedHint', 'temporary': 'temporaryHint',
                'revoked': 'revokedHint'}.get(key, 'hint')
        self.connection_hint.configure(text=self.t(hint))
        self.code.configure(text=code or self.t(key), font=('Consolas' if code else 'Segoe UI', 20, 'bold'))
        if not self.waiting:
            self.revoke_button.configure(state='disabled' if key in ('revoked', 'expired') else 'normal')
        self.expiry.configure(text=(self.t(key) + ' ' + remaining) if code else '')
        status = self.status
        stage = status.get('state', '')
        name = {'running': 'processing', 'indexing': 'processing', 'paused': 'paused',
                'error': 'error', 'idle': 'idle'}.get(stage, 'waiting')
        self.phase.configure(text=self.t(name))
        if not status.get('filesBusy',True) and status.get('ocrPending',0)>0 and self.active.config.models:
            self.bar.configure(maximum=max(1,status.get('ocrProcessed',0)+status['ocrPending']),value=status.get('ocrProcessed',0))
        elif not status.get('filesBusy',True) and status.get('neuralPending',0)>0 and self.active.config.model:
            self.bar.configure(maximum=max(1,status.get('embedded',0)+status['neuralPending']),value=status.get('embedded',0))
        else:
            self.bar.configure(maximum=max(1, status.get('total', 0)), value=status.get('done', 0))
        config = self.active.config
        self.summary.configure(text=status_lines(status, config.model, config.models, self.t))
        self.pause.configure(text=self.t('resume' if stage == 'paused' else 'pause'))
        if not self.waiting:
            self.scan.configure(state='disabled' if status.get('filesBusy',name=='processing') or name=='paused' else 'normal')

    @staticmethod
    def open_library():
        # A fixed route only. Pairing codes and device identifiers never go into URLs.
        webbrowser.open_new_tab(SITE + '?pc=1')

    def renew(self):
        if not self.waiting and self.questions.askyesno(self.t('name'), self.t('confirmRenew'), parent=self.root):
            access = self.active.library.access
            # The code remains private to Access and the on-screen label.
            self.submit(lambda: bool(access.issue()), lambda _: self.display())

    def revoke(self):
        if not self.waiting and self.questions.askyesno(self.t('name'), self.t('confirmRevoke'), parent=self.root):
            self.submit(self.active.library.access.revoke_all, lambda _: self.display())

    def submit(self, fn, complete, progress='waiting'):
        if self.waiting:
            return
        self.waiting = True
        self.warning = ''
        self.alert.configure(text=self.t(progress))
        # Freeze the actual entries and selectors too, keeping their original
        # readonly/disabled flags. The controls must describe the job being started.
        def freeze(parent):
            for widget in parent.winfo_children():
                if hasattr(widget, 'state'):
                    previous = widget.state(['disabled'])
                    if previous:
                        self.frozen.append((widget, previous))
                freeze(widget)

        for parent in (self.top, self.body, self.footer):
            freeze(parent)

        def work():
            try:
                self.queue.put((complete, fn(), ''))
            except SetupError as e:
                self.queue.put((None, None, str(e)))
            except (ModuleNotFoundError, ImportError):
                self.queue.put((None, None, 'dependencies'))
            except Exception:
                self.queue.put((None, None, 'failure'))

        threading.Thread(target=work, daemon=True).start()

    def start(self):
        if self.waiting:
            return
        kind = self.kind.get()
        values = {key: var.get().strip() for key, var in self.fields.items()}
        values.update({key: var.get() for key, var in self.options.items()})
        values['root' if kind == 'catalog' else 'catalog'] = ''
        lang = self.lang.get()
        base, initial = self.base, self.initial

        def execute():
            return launch(checked(values, base, initial), base, lang)

        def connected(session):
            self.active = session
            self.initial = preferences(session.config, lang)
            self.status = {}
            self.render()
            self.canvas.yview_moveto(0)

        self.submit(execute, connected)

    def control(self, action):
        if not self.active:
            return
        library = self.active.library
        self.submit(lambda: library.operate(action, {}), lambda _: self.update())

    def toggle(self):
        self.control('resume' if self.status.get('state') == 'paused' else 'pause')

    def update(self):
        # OCR counts can require a SQLite read while the writer is busy. Never
        # wait for it on the GUI thread or let two polls pile up per catalogue.
        if not self.active or self.pending_status is self.active:
            return
        session = self.pending_status = self.active

        def read():
            try:
                data = session.library.status()
            except Exception:
                data = {'state': 'error'}
            self.snapshots.put((session, data))

        threading.Thread(target=read, daemon=True).start()

    def poll(self):
        try:
            session, data = self.snapshots.get_nowait()
        except Empty:
            pass
        else:
            if session is self.pending_status:
                self.pending_status = None
            if session is self.active:
                self.status = data
                if not self.waiting:
                    self.display()
        try:
            done, value, warning = self.queue.get_nowait()
        except Empty:
            pass
        else:
            self.waiting = False
            self.warning = warning
            for widget, flags in self.frozen:
                widget.state(flags)
            self.frozen.clear()
            self.alert.configure(text=self.t(warning) if warning else '')
            if done:
                done(value)
            if self.terminated:
                return
        self.counter += 1
        if self.active and not self.waiting:
            if self.counter % 7 == 0:
                self.display()
            if self.counter % 21 == 1:
                self.update()
        self.root.after(150, self.poll)

    def shutdown(self, keep, exit_app):
        session = self.active

        def stopped(_):
            self.active = None
            if exit_app:
                self.terminated = True
                self.root.destroy()
            else:
                self.render()
                self.canvas.yview_moveto(0)
        self.submit(lambda: session.close(keep), stopped, 'stopping')

    def close(self):
        if self.waiting:
            return
        if not self.active:
            self.root.destroy()
            return
        answer = self.questions.askyesnocancel(self.t('name'), self.t('keep'), parent=self.root)
        if answer is not None:
            self.shutdown(answer, True)

    def change(self):
        if not self.waiting and self.questions.askyesno(self.t('name'), self.t('switch'), parent=self.root):
            self.shutdown(False, False)


def main():
    import tkinter as tk
    from tkinter import messagebox
    parser = argparse.ArgumentParser()
    parser.add_argument('--profile', type=Path)
    args = parser.parse_args()
    root = tk.Tk()
    root.report_callback_exception = lambda *_: messagebox.showerror(
        'LinguistPro', TEXT['failure']['en'], parent=root)
    try:
        base = base_folder()
    except SetupError:
        messagebox.showerror('LinguistPro', TEXT['badProfile']['en'], parent=root)
        root.destroy()
        return
    initial, warning = {}, ''
    try:
        path = args.profile or base / 'last-choice.json'
        if args.profile or path.is_file():
            initial = load_profile(path)
    except (OSError, ValueError, SetupError):
        warning = 'badProfile'
    Window(root, base, initial, warning)
    root.mainloop()


if __name__ == '__main__':
    main()
