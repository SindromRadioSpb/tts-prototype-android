"""Offline bridge tests: no ASR engine, subprocess/network or installed state."""
import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

path = Path(__file__).with_name("home-worker-preflight.py")
spec = importlib.util.spec_from_file_location("site_worker_preflight", path)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
VID = "dQw4w9WgXcQ"


class BridgeTest(unittest.TestCase):
    def run_bridge(self, root, captions, result, *, audio_sha=None, valid_audio_name=True, inventory_result=None):
        audio = root / ((VID if valid_audio_name else "other") + ".m4a")
        audio.write_bytes(b"authorised local audio")
        argv = ["bridge", "--audio", str(audio), "--video-id", VID, "--yt-dlp", "fixed-yt-dlp.exe"]
        status = result.get("preflight_status") if result else None
        if status == "ready":
            archive = root / result["zip"]
            archive.write_bytes(b"exact tested archive bytes")
            bridge.asr_preflight.proof_path(archive).write_text(json.dumps({
                "schema_version": 1, "status": "ready", **({"mode": "audio_only"} if inventory_result and inventory_result["state"] == "audio_only" else {}),
                "archive_sha256": bridge.asr_preflight.digest(archive),
                "source_audio_sha256": audio_sha or bridge.asr_preflight.digest(audio),
            }), encoding="utf-8")
        leases = []

        @contextlib.contextmanager
        def fake_batch(stop, report, *, wait_if_busy):
            leases.append(wait_if_busy)
            yield (lambda _source, _vtt: result) if result else None

        output = io.StringIO()
        with patch.object(sys, "argv", argv), patch.object(bridge.signal, "signal"), \
                patch.dict(sys.modules, {"batch_asr": types.SimpleNamespace(gpu_batch=fake_batch)}), \
                patch.object(bridge.asr_preflight, "fetch", return_value=captions) as fetch, \
                patch.object(bridge, "inventory_for_missing_caption", return_value=inventory_result or captions) as inventory, \
                contextlib.redirect_stdout(output):
            self.assertEqual(bridge.main(), 0)
        if valid_audio_name:
            self.assertEqual(fetch.call_args.kwargs["yt_dlp"], "fixed-yt-dlp.exe")
            self.assertIsNotNone(fetch.call_args.kwargs["stop"])
            self.assertEqual(inventory.call_args.kwargs["yt_dlp"], "fixed-yt-dlp.exe")
        else:
            fetch.assert_not_called()
        lines = output.getvalue().splitlines()
        self.assertEqual(len(lines), 1)
        self.assertTrue(lines[0].startswith(bridge.MARKER))
        return json.loads(lines[0][len(bridge.MARKER):]), leases

    def test_ready_requires_source_sha_and_uses_nonblocking_gpu_mode(self):
        result = {"preflight_status": "ready", "zip": VID + "_ASR.zip", "preflight_unresolved": 0}
        with tempfile.TemporaryDirectory() as d:
            ready, leases = self.run_bridge(Path(d), {"state": "ok"}, result)
            self.assertEqual(leases, [False])
            self.assertEqual(ready["status"], "ready")
            self.assertRegex(ready["archive_sha256"], r"^[a-f0-9]{64}$")
            bad, _ = self.run_bridge(Path(d), {"state": "ok"}, result, audio_sha="0" * 64)
            self.assertEqual(bad["status"], "invalid")
            self.assertNotIn("archive", bad)

    def test_provider_pause_and_wrong_source_do_not_open_gpu(self):
        with tempfile.TemporaryDirectory() as d:
            report, leases = self.run_bridge(Path(d), {"state": "network_paused"}, None)
            self.assertEqual(report["status"], "network_paused")
            self.assertEqual(leases, [])
            report, leases = self.run_bridge(Path(d), {"state": "ok"}, None, valid_audio_name=False)
            self.assertEqual(report["status"], "invalid")
            self.assertEqual(leases, [])

    def test_missing_original_runs_baseline_but_does_not_emit_archive(self):
        with tempfile.TemporaryDirectory() as d:
            result = {"preflight_status": "review_required", "preflight_unresolved": 1}
            for reason in ("original_track_present", "alternative_hebrew_track_present", "inventory_unknown"):
                report, leases = self.run_bridge(Path(d), {"state": "vtt_unavailable"}, result,
                    inventory_result={"state": reason})
                self.assertEqual(leases, [False])
                self.assertEqual(report["status"], reason)
                self.assertNotIn("archive", report)
            report, leases = self.run_bridge(Path(d), {"state": "network_review_required"}, None)
            self.assertEqual(leases, [])
            self.assertEqual(report["status"], "network_review_required")

    def test_confirmed_absence_may_use_real_audio_mode_and_pause_does_not(self):
        with tempfile.TemporaryDirectory() as d:
            report, leases = self.run_bridge(Path(d), {"state": "vtt_unavailable"},
                {"preflight_status": "ready", "zip": VID + "_ASR.zip", "preflight_unresolved": 0},
                inventory_result={"state": "audio_only"})
            self.assertEqual(leases, [False])
            self.assertEqual((report["status"], report["mode"]), ("ready", "audio_only"))
            report, leases = self.run_bridge(Path(d), {"state": "vtt_unavailable"}, None,
                inventory_result={"state": "network_paused"})
            self.assertEqual(leases, [])
            self.assertEqual(report["status"], "network_paused")

    def test_review_does_not_emit_candidate_path_and_busy_is_not_failure(self):
        result = {"preflight_status": "review_required", "zip": VID + "_ASR.zip", "preflight_unresolved": 3}
        with tempfile.TemporaryDirectory() as d:
            report, _ = self.run_bridge(Path(d), {"state": "ok"}, result)
            self.assertEqual(report["status"], "review_required")
            self.assertEqual(report["unresolved"], 3)
            self.assertNotIn("archive", report)
            report, _ = self.run_bridge(Path(d), {"state": "ok"}, None)
            self.assertEqual(report["status"], "busy")


if __name__ == "__main__":
    unittest.main()
