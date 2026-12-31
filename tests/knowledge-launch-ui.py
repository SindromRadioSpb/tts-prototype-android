"""Run python -B tests/knowledge-launch-ui.py. All I/O, windows and jobs are fakes."""
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
import sys
import tempfile
import threading
import unittest
from unittest.mock import MagicMock, Mock, patch

HERE = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('library_launcher', HERE / 'tools/knowledge-local/launch.py')
sys.path.insert(0, str(HERE / 'tools/knowledge-local'))
ui = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ui)
DUMMY = HERE / '.tmp' / 'fictional-only'
BOOKS = DUMMY / 'books'
DATA = DUMMY / 'private'
MODEL = DUMMY / 'model'
PYTHON = DUMMY / 'venv' / 'python.exe'
OCR = DUMMY / 'ocr'


def values(**changes):
    return {'root': str(BOOKS), 'catalog': '', 'model': str(MODEL), 'interpreter': str(PYTHON),
            'models': str(OCR), 'device': 'cuda', 'workers': '2', 'semantic': True, 'ocr': True, **changes}


def args():
    return SimpleNamespace(data=DATA, root=BOOKS, catalog=DATA / 'folder.csv', model=MODEL,
                           interpreter=PYTHON, models=OCR, device='cuda', workers=2)


class Settings(unittest.TestCase):
    @patch.object(Path, 'is_dir', return_value=True)
    @patch.object(Path, 'is_file', return_value=True)
    def test_paths_and_optional_models(self, file, directory):
        with patch.object(Path, 'open'), patch.object(ui.hashlib, 'file_digest') as digest:
            digest.return_value.hexdigest.return_value = ui.RIVOK_SHA256
            folder = ui.checked(values(), DATA, {})
        self.assertEqual(folder.root, BOOKS)
        self.assertEqual(folder.catalog, folder.data / 'folder.csv')
        self.assertFalse(folder.data.is_relative_to(BOOKS))
        self.assertEqual(folder.workers, 2)
        self.assertEqual(folder.model, MODEL)
        self.assertEqual(folder.interpreter, PYTHON)
        self.assertEqual(folder.models, OCR)
        plain = ui.checked(values(semantic=False, ocr=False), DATA, {})
        self.assertIsNone(plain.model)
        self.assertIsNone(plain.models)
        self.assertIsNone(plain.interpreter)
        self.assertEqual(folder.data, plain.data)
        csv = BOOKS / 'list.csv'
        initial = {'data': str(DATA / 'custom'), 'catalog': str(csv)}
        known = ui.checked(values(root='', catalog=str(csv), ocr=False), DATA, initial)
        self.assertIsNone(known.root)
        self.assertEqual(known.catalog, csv)
        self.assertEqual(known.data, DATA / 'custom')
        other = ui.checked(values(root='', catalog=str(BOOKS / 'next.csv'), ocr=False), DATA, initial)
        self.assertNotEqual(other.data, known.data)

    @patch.object(Path, 'is_dir', return_value=True)
    @patch.object(Path, 'is_file', return_value=True)
    def test_profile_safety(self, file, directory):
        with self.assertRaisesRegex(ui.SetupError, 'badData'):
            ui.checked(values(), BOOKS / 'index', {})
        with self.assertRaisesRegex(ui.SetupError, 'badData'):
            ui.checked(values(), DATA, {'root': str(BOOKS), 'data': str(BOOKS)})
        with self.assertRaisesRegex(ui.SetupError, 'badData'):
            ui.checked(values(), DATA, {'root': str(BOOKS), 'data': str(DUMMY)})
        with self.assertRaisesRegex(ui.SetupError, 'choose'):
            ui.checked(values(root='', catalog='relative.csv'), DATA, {})
        with self.assertRaisesRegex(ui.SetupError, 'badModel'):
            ui.checked(values(interpreter=str(DUMMY / 'other.exe')), DATA, {})
        file.side_effect = lambda: False
        with self.assertRaisesRegex(ui.SetupError, 'badOcr'):
            ui.checked(values(semantic=False), DATA, {})

    @patch.object(Path, 'is_dir', return_value=True)
    def test_ocr_profile_choices_are_local_and_fail_closed(self, directory):
        for names in [{'heb_rivok.traineddata'}, {'heb_rivok.traineddata', 'heb.traineddata', 'eng.traineddata'},
                      {'heb.traineddata'}, {'eng.traineddata'}, {'heb_rivok_lite.traineddata'}]:
            with self.subTest(names=names), patch.object(Path, 'is_file', lambda p: p.name in names), \
                    patch.object(Path, 'open'), patch.object(ui.hashlib, 'file_digest') as digest:
                digest.return_value.hexdigest.return_value = ui.RIVOK_SHA256
                if 'heb_rivok.traineddata' in names:
                    self.assertEqual(ui.checked(values(semantic=False), DATA, {}).models, OCR)
                    digest.assert_called_once()
                    digest.return_value.hexdigest.return_value = '0' * 64
                    with self.assertRaisesRegex(ui.SetupError, 'badRivok'):
                        ui.checked(values(semantic=False), DATA, {})
                elif 'heb.traineddata' in names:
                    self.assertEqual(ui.checked(values(semantic=False), DATA, {}).models, OCR)
                    digest.assert_not_called()
                else:
                    with self.assertRaisesRegex(ui.SetupError, 'badOcr'):
                        ui.checked(values(semantic=False), DATA, {})
        self.assertEqual(ui.RIVOK_SHA256, '48119fd81f779b3644103b5726f7e08bedfd33cc7f34fa33e13d8cc13ec56d3e')
        lines = ui.status_lines({'ocrModel': 'Rivok Hebrew 2.2', 'ocrProcessed': 80, 'ocrRivokPages': 70,
                                 'ocrFastPages': 15, 'ocrPending': 6, 'ocrReview': 10}, False, True, lambda k: k)
        for part in ['Rivok Hebrew 2.2 70', 'retained 15', 'processed 80', 'pending 6', 'review 10']:
            self.assertIn(part, lines)

    def test_flat_json_is_not_executable_or_a_token_store(self):
        profile = ui.preferences(args(), 'he')
        raw = json.dumps({**profile, 'start': True, 'token': 'synthetic', 'code': 'synthetic'})
        with patch.object(Path, 'stat', return_value=SimpleNamespace(st_size=len(raw))), \
                patch.object(Path, 'read_text', return_value=raw):
            self.assertEqual(ui.load_profile(DATA / 'private.json'), profile)
        self.assertEqual(set(profile), {*ui.FIELDS, 'device', 'workers', 'lang'})
        self.assertEqual(set(ui.LANG), {'ru', 'en', 'he'})
        for key in ui.TEXT:
            self.assertEqual(set(ui.TEXT[key]), set(ui.LANG))
            self.assertTrue(all(ui.TEXT[key].values()))

    def test_pairing_expiry_and_one_time_use(self):
        access = SimpleNamespace(clock=lambda: 100, expires=700, lock=threading.Lock(), attempts=0,
                                 code='synthetic', public_key=None, sessions={})
        self.assertEqual(ui.code_status(access), ('synthetic', 'code', '10:00'))
        access.attempts = 7
        self.assertEqual(ui.code_status(access), ('', 'expired', ''))
        access.code = ''
        self.assertEqual(ui.code_status(access), ('', 'revoked', ''))
        access.sessions = {'demo': (700, 100)}
        self.assertEqual(ui.code_status(access), ('', 'temporary', ''))
        access.public_key = 'test-only'
        self.assertEqual(ui.code_status(access), ('', 'paired', ''))
        access.clock = lambda: 160
        self.assertEqual(ui.code_status(access), ('', 'trusted', ''))
        access.clock = lambda: 801
        self.assertEqual(ui.code_status(access), ('', 'trusted', ''))
        lines = ui.status_lines({'pages': 100, 'embedded': 0}, True, True, lambda k: k)
        self.assertIn('words', lines)
        self.assertNotIn('ready', lines)


class BridgeContract(unittest.TestCase):
    def setUp(self):
        self.jobs = Mock()
        self.bridge = Mock()
        self.library = Mock()
        self.save = Mock()
        self.remote = Mock()
        mocks = [
            patch.dict(sys.modules, {'jobs': SimpleNamespace(Jobs=self.jobs),
                                     'bridge': SimpleNamespace(Bridge=self.bridge, Library=self.library),
                                     'catalog_db': SimpleNamespace(atom=self.save),
                                     'remote_worker': SimpleNamespace(RemoteWorker=self.remote)}),
            patch.object(Path, 'mkdir'),
            patch.object(ui.shutil, 'which', return_value='node'),
            patch.object(ui.subprocess, 'run', return_value=SimpleNamespace(stdout='v22.1.0')),
            patch.object(importlib.util, 'find_spec', return_value=object()),
            patch.object(ui.threading, 'Thread'),
        ]
        for mock in mocks:
            mock.start()
            self.addCleanup(mock.stop)

    def test_cpu_search_gpu_index_and_keep_jobs(self):
        config = args()
        window = ui.launch(config, DATA, 'ru')
        self.jobs.assert_called_once_with(config)
        self.jobs.return_value.start.assert_called_once()
        self.library.assert_called_once_with(config.data, config.catalog, config.model, config.interpreter,
                                              device='cpu', ensure_jobs=window.jobs, source_root=BOOKS)
        self.assertEqual(config.device, 'cuda')
        self.remote.return_value.enable.assert_not_called()
        self.save.assert_called_once_with(DATA / 'last-choice.json', ui.preferences(config, 'ru'))
        window.close(True)
        window.server.shutdown.assert_called_once()
        self.remote.return_value.disable.assert_called_once()
        window.server.server_close.assert_called_once()
        window.jobs.stop.assert_not_called()

    def test_one_shot_upgrade_launch_preserves_profile_and_does_not_start_jobs(self):
        with patch.object(Path,'is_dir',return_value=True),patch.object(Path,'is_file',return_value=True),patch.object(Path,'exists',return_value=False):
            running=ui.launch(args(),DATA,'ru',resume_existing=True)
        self.remote.return_value.resume_existing.assert_called_once_with()
        self.remote.return_value.enable.assert_not_called();self.jobs.return_value.start.assert_not_called();self.save.assert_not_called()
        running.close(True)
        self.remote.return_value.disable.assert_called_once();self.jobs.return_value.stop.assert_not_called()

    def test_stop_and_busy_port(self):
        self.bridge.side_effect = OSError()
        with self.assertRaisesRegex(ui.SetupError, 'busy'):
            ui.launch(args(), DATA, 'en')
        self.jobs.assert_not_called()
        self.save.assert_not_called()
        self.bridge.side_effect = None
        window = ui.launch(args(), DATA, 'en')
        window.close(False)
        window.jobs.stop.assert_called_once()
        window.server.server_close.assert_called_once()

    def test_storage_failure_does_not_start_background_tasks(self):
        self.save.side_effect = PermissionError()
        with self.assertRaises(PermissionError):
            ui.launch(args(), DATA, 'en')
        self.jobs.assert_not_called()
        self.bridge.return_value.server_close.assert_called_once()

    def test_no_install_or_activation_for_old_node(self):
        ui.subprocess.run.return_value.stdout = 'v18.0.0'
        with self.assertRaisesRegex(ui.SetupError, 'dependencies'):
            ui.launch(args(), DATA, 'he')
        self.jobs.assert_not_called()
        self.bridge.assert_not_called()
        self.save.assert_not_called()


class FakeVar:
    def __init__(self, value):
        self.value = value

    def get(self):
        return self.value

    def set(self, value):
        self.value = value


class WindowContract(unittest.TestCase):
    def test_no_display_no_activation_until_click_and_explicit_exit(self):
        fake = MagicMock()
        fake.StringVar = fake.BooleanVar = FakeVar
        fake.ttk.Style.return_value.theme_names.return_value = ('clam',)
        root = MagicMock()
        root.winfo_screenwidth.return_value = 1200
        root.winfo_screenheight.return_value = 840
        with patch.dict(sys.modules, {'tkinter': fake}), patch.object(ui, 'launch') as launch, \
                patch.object(ui, 'checked', return_value=args()), patch.object(ui, 'webbrowser') as browser, \
                patch.object(ui.threading, 'Thread', side_effect=lambda target, **_: SimpleNamespace(start=target)):
            for lang in ui.LANG:
                window = ui.Window(root, DATA, ui.preferences(args(), lang))
                self.assertEqual(window.side == 'right', lang == 'he')
                self.assertFalse(window.active)
            launch.assert_not_called()
            browser.open_new_tab.assert_not_called()
            session = launch.return_value
            session.config = args()
            session.library.access = SimpleNamespace(lock=threading.Lock(), clock=lambda: 10, expires=610,
                                                    public_key=None, sessions={}, code='synthetic', attempts=0,
                                                    issue=Mock(), revoke_all=Mock())
            session.library.status.return_value = {'state': 'running', 'done': 1, 'total': 2}
            session.remote.snapshot.return_value = dict(state='off',pairs=[],phones=[],claimPending=False)
            session.remote.has_remembered_grant.return_value=False
            window.start()
            window.poll()
            launch.assert_called_once()
            session.remote.enable.assert_not_called()
            window.open_library()
            browser.open_new_tab.assert_called_once_with('https://linguistpro.kolosei.com/knowledge-classic.html?pc=1')
            window.toggle()
            window.poll()
            session.library.operate.assert_called_once_with('pause', {})
            fake.messagebox.askyesno.return_value = False
            window.renew()
            window.revoke()
            session.library.access.issue.assert_not_called()
            session.library.access.revoke_all.assert_not_called()
            fake.messagebox.askyesno.return_value = True
            window.renew()
            window.poll()
            session.library.access.issue.assert_called_once()
            window.revoke()
            window.poll()
            session.library.access.revoke_all.assert_called_once()
            session.close.assert_not_called()
            fake.messagebox.askyesnocancel.return_value = None
            window.close()
            session.close.assert_not_called()
            fake.messagebox.askyesnocancel.return_value = True
            window.close()
            window.poll()
            session.close.assert_called_once_with(True)
            root.destroy.assert_called_once()


    def test_books_go_to_the_account_after_one_press_and_then_by_themselves(self):
        import cloud_upload
        fake=MagicMock();fake.StringVar=fake.BooleanVar=FakeVar
        fake.ttk.Style.return_value.theme_names.return_value=('clam',)
        root=MagicMock();root.winfo_screenwidth.return_value=1200;root.winfo_screenheight.return_value=840
        with tempfile.TemporaryDirectory() as folder, patch.dict(sys.modules,{'tkinter':fake}), patch.object(ui,'launch') as launch, patch.object(ui,'checked',return_value=args()), \
                patch.object(cloud_upload,'upload') as send, patch.object(cloud_upload,'connect_account') as join, \
                patch.object(ui.threading,'Thread',side_effect=lambda target,**_:SimpleNamespace(start=target)):
            window=ui.Window(root,DATA,ui.preferences(args(),'ru'))
            session=launch.return_value;session.config=SimpleNamespace(**{**vars(args()),'data':Path(folder)})
            session.library.access=SimpleNamespace(lock=threading.Lock(),clock=lambda:10,expires=610,public_key=None,sessions={},code='synthetic',attempts=0)
            session.library.status.return_value={'state':'idle','filesBusy':False}
            session.remote.snapshot.return_value=dict(state='off',pairs=[],phones=[],claimPending=False);session.remote.has_remembered_grant.return_value=False
            window.start();window.poll();window.display()
            send.assert_not_called();join.assert_not_called()
            window.cloud_text=MagicMock()   # its own label: the fakes of one class share one mock
            send.side_effect=cloud_upload.CloudError('cloudFull');join.return_value='key'
            window.cloud_press();join.assert_called_once();window.cloud_display()
            window.cloud_text.configure.assert_called_with(text=window.t('cloudFull'))
            send.side_effect=None;send.return_value=cloud_upload.Summary(3,9,2,0,1)
            window.cloud_press();window.cloud_display()
            window.cloud_text.configure.assert_called_with(text=window.t('cloudDone')+'\n'+window.t('cloudSome')+': 1')
            cloud_upload.keep_key(folder,'lpl_'+'k'*43);join.reset_mock();send.reset_mock()
            window.display();send.assert_not_called()          # nothing has changed since
            window.status={'state':'running','filesBusy':True};window.display()
            window.status={'state':'idle','filesBusy':False};window.display();window.display()
            send.assert_called_once();join.assert_not_called() # new books: once, by themselves
            for lang in ui.LANG:
                window.lang.set(lang)
                for key in [k for k in ui.TEXT if k.startswith('cloud')]:self.assertTrue(window.t(key))

    def test_cold_start_registration_steps_copy_expiry_and_manual_restart(self):
        fake=MagicMock();fake.StringVar=fake.BooleanVar=FakeVar
        fake.ttk.Style.return_value.theme_names.return_value=('clam',)
        root=MagicMock();root.winfo_screenwidth.return_value=1200;root.winfo_screenheight.return_value=840
        with patch.dict(sys.modules,{'tkinter':fake}), patch.object(ui,'launch') as launch, patch.object(ui,'checked',return_value=args()), patch.object(ui.threading,'Thread',side_effect=lambda target,**_:SimpleNamespace(start=target)):
            window=ui.Window(root,DATA,ui.preferences(args(),'ru'));launch.assert_not_called()
            session=launch.return_value;session.config=args()
            session.library.access=SimpleNamespace(lock=threading.Lock(),clock=lambda:10,expires=610,public_key=None,sessions={},code='synthetic',attempts=0)
            session.library.status.return_value={'state':'idle'}
            remote=session.remote;remote.has_remembered_grant.return_value=False;remote.remembered_render_allowed.return_value=False;remote.remembered_file_allowed.return_value=False;remote.remembered_locked_allowed.return_value=False
            baseline=dict(state='off',pairs=[],phones=[],claimPending=False,canEnable=False)
            remote.snapshot.return_value=baseline;remote.can_enable.return_value=False
            window.start();window.poll();remote.enable.assert_not_called()
            window.remote_on.configure.assert_any_call(text=window.t('remoteOn'),state='disabled')
            window.remote_enable();remote.enable.assert_not_called()
            remote.can_enable.return_value=True;remote.snapshot.return_value={**baseline,'canEnable':True}
            fake.messagebox.askyesno.return_value=True;window.remote_refresh();window.remote_enable()
            remote.enable.assert_called_once_with(remember=False,allow_locked=False,allow_render=False,allow_file=False)
            state={**baseline,'state':'claim','claimAvailable':True,'claimCopyAllowed':True,'claimSeconds':79}
            remote.snapshot.return_value=state;window.remote_refresh()
            window.remote_countdown.configure.assert_any_call(text=f"{window.t('remoteClaimTime')}: 01:19")
            window.remote_claim.configure.assert_any_call(state='disabled')
            remote.claim_data.return_value={'pcId':'syntheticPC','claimId':'syntheticClaim','claimSecret':'synthetic-only','claimMillis':78900}
            window.remote_copy_data();token=window.remote_clipboard
            self.assertIsNotNone(token);self.assertIn('synthetic-only',token)
            self.assertTrue(any(c.args and c.args[0]==78900 for c in root.after.call_args_list))
            root.clipboard_get.return_value=token
            remote.snapshot.return_value={**state,'claimPending':True,'claimCopyAllowed':False};window.remote_refresh()
            self.assertIsNone(window.remote_clipboard);window.remote_copy.configure.assert_any_call(state='disabled');window.remote_claim.configure.assert_any_call(state='normal')
            remote.approve_claim.assert_not_called()
            remote.snapshot.return_value={**baseline,'state':'expired','canEnable':True};window.remote_refresh()
            window.remote_on.configure.assert_any_call(text=window.t('remoteRestart'),state='normal')
            window.remote_claim.configure.assert_any_call(state='disabled');window.remote_countdown.configure.assert_any_call(text='')
            self.assertEqual(remote.enable.call_count,1);window.remote_enable();self.assertEqual(remote.enable.call_count,2)
            remote.snapshot.return_value={**baseline,'state':'ready'};window.remote_refresh()
            window.remote_phone_hint.configure.assert_any_call(text=window.t('remotePhoneStep'))
            remote.approve_pair.assert_not_called()
            remote.disable.return_value=False;window.remote_disable()
            fake.messagebox.showwarning.assert_called_with(window.t('remoteHead'),window.t('remoteStopUnconfirmed'),parent=root)


if __name__ == '__main__':
    unittest.main()
