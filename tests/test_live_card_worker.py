import importlib.util
import io
import json
from pathlib import Path
import unittest
from urllib.request import Request

path = Path(__file__).resolve().parent.parent / "scripts" / "news" / "live-card-translate.py"
if not path.exists():
    path = Path(__file__).with_name("live-card-translate.py")
spec = importlib.util.spec_from_file_location("worker", path)
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class FakeOpener:
    def __init__(self, responses):
        self.responses = iter(responses)
        self.requests = []

    def open(self, req, *, timeout):
        self.requests.append((req, timeout))
        return io.BytesIO(json.dumps(next(self.responses)).encode())


class WorkerTest(unittest.TestCase):
    def test_exact_source_and_only_queued_fields(self):
        exact = " כותרת\u200f "
        opener = FakeOpener([{"ok": True, "items": [
            {"item_key": "a", "fields": {"title_he": exact, "lead_he": "תקציר"}},
            {"item_key": "b", "fields": {"subtitle_he": exact}},
        ]}, {"ok": True, "published": 3}])
        api = worker.NewsApi("https://example.test/", "test", timeout=3, opener=opener)

        def translate(sources):
            self.assertEqual(sources, [exact, "תקציר"])
            return [" Заголовок ", "Краткое содержание"]

        self.assertEqual(worker.translate_cycle(api, translate, 25), (2, 2, 0, {"published": 3}))
        (get_req, timeout), (post_req, _) = opener.requests
        self.assertEqual(timeout, 3)
        self.assertEqual(get_req.full_url, "https://example.test" + worker.BASE + "/next?limit=25")
        self.assertEqual(post_req.full_url, "https://example.test" + worker.BASE)
        self.assertEqual(get_req.get_header("Authorization"), "Bearer test")
        self.assertEqual(json.loads(post_req.data), {"items": [
            {"item_key": "a", "fields": {
                "title": {"source": exact, "translation": "Заголовок"},
                "lead": {"source": "תקציר", "translation": "Краткое содержание"},
            }},
            {"item_key": "b", "fields": {"subtitle": {"source": exact, "translation": "Заголовок"}}},
        ]})

    def test_non_hebrew_source_stays_pending_without_blocking_a_hebrew_field(self):
        opener = FakeOpener([{"ok": True, "items": [
            {"item_key": "a", "fields": {"title_he": "عنوان عربي", "lead_he": "פתיח בעברית"}},
        ]}, {"ok": True, "published": 1}])
        api = worker.NewsApi("https://example.test", "test", opener=opener)
        def translate(sources):
            self.assertEqual(sources, ["פתיח בעברית"])
            return ["Вступление на иврите"]
        self.assertEqual(worker.translate_cycle(api, translate, 25), (1, 1, 1, {"published": 1}))
        self.assertEqual(list(json.loads(opener.requests[-1][0].data)["items"][0]["fields"]), ["lead"])

    def test_idle_does_not_load_model_or_post(self):
        opener = FakeOpener([{"ok": True, "items": []}])
        api = worker.NewsApi("https://example.test", "test", opener=opener)
        self.assertEqual(worker.translate_cycle(api, lambda _: self.fail(), 25), (0, 0, 0, None))
        self.assertEqual(len(opener.requests), 1)

    def test_blank_and_non_russian_fields_never_submitted(self):
        opener = FakeOpener([{"ok": True, "items": [
            {"item_key": "a", "fields": {"title_he": "כותרת", "lead_he": "תקציר"}},
        ]}])
        api = worker.NewsApi("https://example.test", "test", opener=opener)
        with self.assertRaises(worker.WorkerError):
            worker.translate_cycle(api, lambda _: ["כותרת", ""], 25)
        self.assertEqual(len(opener.requests), 1)

    def test_translation_count_mismatch_is_not_posted(self):
        opener = FakeOpener([{"ok": True, "items": [
            {"item_key": "a", "fields": {"title_he": "כותרת"}},
        ]}])
        api = worker.NewsApi("https://example.test", "test", opener=opener)
        with self.assertRaises(worker.WorkerError):
            worker.translate_cycle(api, lambda _: [], 25)
        self.assertEqual(len(opener.requests), 1)

    def test_drains_only_when_full_and_making_progress(self):
        self.assertEqual(worker.next_poll_delay({"published": 1}, 25, 25, 120), 3)
        self.assertEqual(worker.next_poll_delay({"published": 0}, 25, 25, 120), 120)
        self.assertEqual(worker.next_poll_delay({"published": 1}, 24, 25, 120), 120)
        self.assertEqual(worker.next_poll_delay(None, 0, 25, 120), 120)

    def test_posts_stay_below_server_limit(self):
        opener = FakeOpener([{"ok": True, "published": 18}] * 4 + [{"ok": True, "published": 3}])
        api = worker.NewsApi("https://example.test", "test", opener=opener)
        pair = {"source": "כ" * 6000, "translation": "я" * 6000}
        items = [{"item_key": str(i), "fields": {"title": pair, "subtitle": pair, "lead": pair}}
                 for i in range(25)]
        self.assertEqual(api.submit(items), {"published": 75})
        self.assertEqual([i for req, _ in opener.requests for i in json.loads(req.data)["items"]], items)
        self.assertTrue(all(len(req.data) < worker.MAX_POST for req, _ in opener.requests))

    def test_rejects_unsafe_origin_and_all_redirects(self):
        for origin in ("http://x.test", "https://x.test/path", "https://x.test?x=y",
                       "https://x.test#", "https://x.test\\p", "https://user@x.test"):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                worker.https_origin(origin)
        with self.assertRaises(ValueError):
            worker.NewsApi("https://example.test", "test")
        redirect = worker.RejectRedirects()
        for target in ("https://example.test/other", "https://outside.test/", "http://example.test/"):
            self.assertIsNone(redirect.redirect_request(
                Request("https://example.test", headers={"Authorization": "Bearer test"}),
                None, 302, "", {}, target))


if __name__ == "__main__":
    unittest.main()
