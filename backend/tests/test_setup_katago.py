"""Setup regressions without downloads, a KataGo process, or Windows hardware."""
from contextlib import redirect_stdout
import hashlib
import importlib.util
import io
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("setup_katago", ROOT / "scripts" / "setup_katago.py")
setup = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(setup)


def zip_bytes(files):
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, value in files:
            archive.writestr(name, value)
    return content.getvalue()


class SetupTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="go-coach-setup-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.env = self.root / ".env"

    def archive(self, data):
        path = self.root / "fixture.zip"
        path.write_bytes(data)
        return path

    def local_engine(self):
        engine = self.root / "engine with spaces" / "katago.exe"
        engine.parent.mkdir(parents=True)
        engine.write_bytes(b"only a local test fixture, never executed")
        model = self.root / "model with spaces.bin.gz"
        model.write_bytes(b"test model fixture, real loading is mocked")
        return engine, model

    def invoke(self, argv, **kwargs):
        output = io.StringIO()
        with redirect_stdout(output):
            code = setup.main(argv, root=self.root, **kwargs)
        return code, output.getvalue()

    def test_env_updates_only_managed_keys_and_preserves_original_backup(self):
        original = ("# 家庭配置\r\nGOCOACH_TOKEN=\"secret-value # preserved\"\r\n"
                    "GOCOACH_DB=custom/data.sqlite3\r\nOTHER_SETTING=keep\r\n"
                    " KATAGO_BIN = old\r\nKATAGO_BIN=duplicate\r\n"
                    "KATAGO_CUSTOM_OPTION=leave-me\r\n# trailing comment").encode("utf-8")
        self.env.write_bytes(original)
        backup = setup.update_environment(self.env, {"KATAGO_BIN": "C:/引擎 folder/katago.exe", "KATAGO_TIMEOUT": "60"})
        updated = self.env.read_bytes().decode("utf-8")
        self.assertEqual(backup.read_bytes(), original)
        self.assertIn('GOCOACH_TOKEN="secret-value # preserved"\r\n', updated)
        self.assertIn("OTHER_SETTING=keep\r\n", updated)
        self.assertIn("KATAGO_CUSTOM_OPTION=leave-me\r\n", updated)
        self.assertEqual(updated.count("KATAGO_BIN=C:/引擎 folder/katago.exe\r\n"), 2)
        self.assertTrue(updated.endswith("# trailing comment\r\nKATAGO_TIMEOUT=60\r\n"))
        self.assertEqual(setup.read_katago_values(self.env)["KATAGO_BIN"], "C:/引擎 folder/katago.exe")

    def test_new_env_uses_template_without_modifying_it(self):
        template = self.root / ".env.example"
        content = "GOCOACH_ENV=development\nGOCOACH_TOKEN=\nKATAGO_BIN=\n"
        template.write_text(content, encoding="utf-8")
        self.assertIsNone(setup.update_environment(self.env, {"KATAGO_BIN": "C:/KataGo/katago.exe"}, template))
        self.assertEqual(template.read_text(encoding="utf-8"), content)
        self.assertIn("GOCOACH_TOKEN=\n", self.env.read_text(encoding="utf-8"))

    def test_rejects_env_injection_and_unmanaged_key(self):
        for updates in ({"GOCOACH_TOKEN": "replacement"}, {"KATAGO_BIN": "x\nGOCOACH_TOKEN=injected"}):
            with self.subTest(updates=list(updates)), self.assertRaises(setup.SetupError):
                setup.update_environment(self.env, updates)
        self.assertFalse(self.env.exists())

    def test_failed_atomic_replace_preserves_old_env(self):
        self.env.write_text("GOCOACH_TOKEN=keep\nKATAGO_BIN=old\n", encoding="utf-8")
        original = self.env.read_bytes()
        with patch.object(setup.os, "replace", side_effect=OSError("fixture replace failure")):
            with self.assertRaises(OSError):
                setup.update_environment(self.env, {"KATAGO_BIN": "new"})
        self.assertEqual(self.env.read_bytes(), original)
        self.assertEqual(list(self.root.glob(".setup-*")), [])
        self.assertEqual(len(list(self.root.glob(".env.backup-*"))), 1)

    def test_discovery_stays_in_project_engine_directory(self):
        inside = self.root / "tools" / "katago" / "unpacked"
        inside.mkdir(parents=True)
        binary = inside / "katago.exe"
        binary.touch()
        model = inside / "small.bin.gz"
        model.touch()
        (inside / "not-a-model.onnx").touch()
        outside = self.root / "katago.exe"
        outside.touch()
        self.assertEqual(setup.discover_files(self.root), [binary.resolve()])
        self.assertEqual(setup.discover_files(self.root, model=True), [model.resolve()])
        self.assertEqual(setup.local_path('"tools/katago/unpacked/katago.exe"', self.root), binary.resolve())

    def test_safe_extract_preserves_companion_files(self):
        archive = self.archive(zip_bytes([("katago/", b""), ("katago/katago.exe", b"exe"),
                                          ("katago/required.dll", b"dll"), ("katago/data/file.txt", b"data")]))
        target = self.root / "unpacked"
        setup.safe_extract(archive, target)
        self.assertEqual((target / "katago/required.dll").read_bytes(), b"dll")
        self.assertEqual((target / "katago/data/file.txt").read_bytes(), b"data")

    def test_safe_extract_rejects_path_and_windows_name_tricks(self):
        for name in ("../escaped.exe", "/absolute.exe", "C:/absolute.exe", "dir\\..\\escaped.exe",
                     "dir/.. /escaped.exe", "dir./file.exe", "NUL.txt", "COM1.exe", "dir/file.exe:stream"):
            with self.subTest(name=name):
                archive = self.archive(zip_bytes([(name, b"bad")]))
                with self.assertRaises(setup.SetupError):
                    setup.safe_extract(archive, self.root / "unpacked")
        self.assertFalse((self.root / "unpacked").exists(), "Validate all entries before writing")

    def test_safe_extract_rejects_symlinks_case_collisions_and_oversize(self):
        link = zipfile.ZipInfo("link")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        bad_archives = [zip_bytes([(link, "../../outside")]),
                        zip_bytes([("KataGo.exe", b"a"), ("katago.exe", b"b")]),
                        zip_bytes([("large.bin", b"x" * 100)])]
        for data in bad_archives:
            with self.subTest(length=len(data)), self.assertRaises(setup.SetupError):
                setup.safe_extract(self.archive(data), self.root / "unpacked", maximum=32)

    def fake_asset(self, data):
        return {"url": "https://github.com/lightvector/KataGo/releases/download/test/fixture.zip",
                "size": len(data), "sha256": hashlib.sha256(data).hexdigest(), "directory": "fixture-version"}

    def test_optional_download_verifies_hash_and_keeps_complete_directory(self):
        data = zip_bytes([("katago.exe", b"fixture executable"), ("runtime.dll", b"fixture companion")])
        asset = self.fake_asset(data)
        calls = []
        def opener(request, timeout):
            calls.append((request.full_url, timeout))
            return io.BytesIO(data)
        binary = setup.download_cpu(self.root, opener=opener, asset=asset)
        self.assertEqual(binary.read_bytes(), b"fixture executable")
        self.assertEqual((binary.parent / "runtime.dll").read_bytes(), b"fixture companion")
        self.assertEqual(calls, [(asset["url"], 30)])
        self.assertEqual(list(binary.parent.parent.glob(".download-*")), [])
        with self.assertRaises(setup.SetupError):
            setup.download_cpu(self.root, opener=opener, asset=asset)
        self.assertEqual(len(calls), 1, "Existing install must not be downloaded over")

    def test_wrong_download_digest_leaves_no_installed_or_temporary_files(self):
        data = zip_bytes([("katago.exe", b"fixture")])
        asset = {**self.fake_asset(data), "sha256": "0" * 64}
        with self.assertRaisesRegex(setup.SetupError, "SHA-256"):
            setup.download_cpu(self.root, opener=lambda *args, **kwargs: io.BytesIO(data), asset=asset)
        self.assertEqual(list((self.root / "tools/katago").iterdir()), [])

    def test_download_requires_explicit_confirmation(self):
        with patch.object(setup, "download_cpu") as download, redirect_stdout(io.StringIO()):
            for answer in ("", "y", "no"):
                with self.subTest(answer=answer), self.assertRaises(setup.SetupError):
                    setup.confirm_download(self.root, input_fn=lambda _: answer)
            download.assert_not_called()
            setup.confirm_download(self.root, input_fn=lambda _: "yes")
            download.assert_called_once_with(self.root)

    def test_config_is_single_serial_analysis_with_black_perspective(self):
        config = setup.analysis_config(4, 100)
        self.assertIn("numAnalysisThreads = 1\n", config)
        self.assertIn("numSearchThreadsPerAnalysisThread = 4\n", config)
        self.assertIn("reportAnalysisWinratesAs = BLACK\n", config)
        self.assertIn("onnxProvider = directml", setup.analysis_config(4, 100, "directml"))
        self.assertIn("onnxOpenVINODeviceType = GPU", setup.analysis_config(4, 100, "openvino"))
        for threads, visits in ((0, 100), (65, 100), (4, 0)):
            with self.subTest(threads=threads, visits=visits), self.assertRaises(setup.SetupError):
                setup.analysis_config(threads, visits)

    def test_local_success_invokes_real_check_without_download_or_secret_output(self):
        binary, model = self.local_engine()
        self.env.write_text("GOCOACH_TOKEN=private-fixture-token\nGOCOACH_DB=family.sqlite3\n", encoding="utf-8")
        with patch.object(setup, "run_command", side_effect=[(0, "KataGo v1.18.1"), (0, '{"verified": true}')]) as run, \
                patch.object(setup, "download_cpu") as download:
            code, output = self.invoke(["--binary", str(binary), "--model", str(model)])
        self.assertEqual(code, 0)
        self.assertIn("真实引擎验证通过", output)
        self.assertNotIn("private-fixture-token", output)
        self.assertIn("GOCOACH_TOKEN=private-fixture-token", self.env.read_text(encoding="utf-8"))
        self.assertEqual(run.call_args_list[0].args[0], [str(binary), "version"])
        self.assertEqual(Path(run.call_args_list[1].args[0][1]), self.root / "scripts/check_engine.py")
        self.assertEqual(run.call_args_list[1].kwargs["env"]["KATAGO_MODEL"], model.as_posix())
        self.assertTrue((self.root / "tools/katago/go-coach-analysis.cfg").is_file())
        download.assert_not_called()

    def test_bad_version_does_not_change_env_or_write_config(self):
        binary, model = self.local_engine()
        self.env.write_text("GOCOACH_TOKEN=keep\nKATAGO_BIN=old\n", encoding="utf-8")
        original = self.env.read_bytes()
        with patch.object(setup, "run_command", return_value=(1, "fixture: failed to start")) as run:
            code, output = self.invoke(["--binary", str(binary), "--model", str(model)])
        self.assertEqual(code, 1)
        self.assertEqual(self.env.read_bytes(), original)
        self.assertFalse((self.root / "tools/katago/go-coach-analysis.cfg").exists())
        self.assertNotIn("真实引擎验证通过", output)
        self.assertEqual(run.call_count, 1)

    def test_unverified_engine_is_failure_even_after_config_saved(self):
        binary, model = self.local_engine()
        with patch.object(setup, "run_command", side_effect=[(0, "KataGo v1.18.1"), (1, '{"verified": false}')]):
            code, output = self.invoke(["--binary", str(binary), "--model", str(model)])
        self.assertEqual(code, 1)
        self.assertIn("不能标记为已接通", output)
        self.assertNotIn("真实引擎验证通过", output)
        self.assertTrue(self.env.is_file(), "Keep the selected paths so the user can diagnose/retry")

    def test_skip_check_is_explicitly_unverified_and_does_not_run_benchmark(self):
        binary, model = self.local_engine()
        with patch.object(setup, "run_command", return_value=(0, "KataGo v1.18.1")) as run:
            code, output = self.invoke(["--binary", str(binary), "--model", str(model), "--skip-check"])
        self.assertEqual(code, 0)
        self.assertEqual(run.call_count, 1)
        self.assertIn("尚不能称引擎已接通", output)
        self.assertNotIn("真实引擎验证通过", output)

    def test_warmup_and_check_are_separate_processes(self):
        binary, model = self.local_engine()
        with patch.object(setup, "run_command", side_effect=[(0, "KataGo v1.18.1"), (0, "benchmark complete"), (0, "verified")]) as run:
            code, _ = self.invoke(["--binary", str(binary), "--model", str(model), "--warmup", "--backend", "directml"])
        self.assertEqual(code, 0)
        self.assertEqual(run.call_args_list[1].args[0][1], "benchmark")
        self.assertEqual(run.call_args_list[1].kwargs["timeout"], 300)
        self.assertTrue(run.call_args_list[2].args[0][1].endswith("check_engine.py"))
        self.assertIn("onnxProvider = directml", (self.root / "tools/katago/go-coach-analysis.cfg").read_text())

    def test_system_env_conflict_names_key_without_leaking_value(self):
        binary, model = self.local_engine()
        with patch.dict(os.environ, {"KATAGO_BIN": "hidden-environment-value"}), \
                patch.object(setup, "run_command", return_value=(0, "KataGo v1.18.1")) as run:
            code, output = self.invoke(["--binary", str(binary), "--model", str(model)])
        self.assertEqual(code, 0)
        self.assertIn("系统中已有同名变量", output)
        self.assertIn("KATAGO_BIN", output)
        self.assertNotIn("hidden-environment-value", output)
        self.assertEqual(run.call_args_list[-1].kwargs["env"]["KATAGO_BIN"], binary.as_posix())

    def test_subprocess_uses_argument_list_and_no_shell(self):
        command = ["C:/a path/katago.exe", "version"]
        completed = subprocess.CompletedProcess(command, 0, stdout="KataGo\n", stderr="")
        with patch.object(setup.subprocess, "run", return_value=completed) as run:
            code, text = setup.run_command(command, cwd=self.root, timeout=20)
        self.assertEqual((code, text), (0, "KataGo"))
        self.assertEqual(run.call_args.args[0], command)
        self.assertIs(run.call_args.kwargs["shell"], False)

    def test_subprocess_timeout_is_actionable_without_claiming_success(self):
        with patch.object(setup.subprocess, "run", side_effect=subprocess.TimeoutExpired("fixture", 20)):
            with self.assertRaisesRegex(setup.SetupError, "超过 20 秒"):
                setup.run_command(["fixture"], cwd=self.root, timeout=20)


if __name__ == "__main__":
    unittest.main()
