"""Exercise the local speech protocol without installing models or loading CUDA."""
from contextlib import nullcontext
import hashlib
import importlib.util
import os
from pathlib import Path
import shutil
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("local_speech", ROOT / "scripts/qwen-tts.py")
speech = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(speech)


class SpeechTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=ROOT, prefix=".speech-test-")
        self.addCleanup(temp.cleanup)
        self.jobs = Path(temp.name).resolve()
        self.enterContext(patch.multiple(speech, LOCAL=self.jobs.parent, JOBS=self.jobs))

    def test_shared_install_is_repeatable_and_rejects_bad_bytes(self):
        shared = self.jobs / "base"
        shared.mkdir()
        data = b"test tokenizer"
        (shared / "vocab.json").write_bytes(data)
        manifest = {"vocab.json": (len(data), hashlib.sha256(data).hexdigest())}
        target = self.jobs / "instructed"
        with patch.object(speech, "MODEL", shared), patch.object(speech.subprocess, "run") as run:
            for _ in range(2):
                speech.install_model(target, "revision", manifest)
                self.assertEqual((target / "vocab.json").read_bytes(), data)
            bad = self.jobs / "corrupt"
            bad.mkdir()
            (bad / "vocab.json").write_bytes(data.upper())
            with self.assertRaises(ValueError):
                speech.install_model(bad, "revision", manifest)
            self.assertEqual((shared / "vocab.json").read_bytes(), data)
            run.assert_not_called()

    def test_optional_installs_have_separate_environments(self):
        for part, target in [("instructed", speech.INSTRUCTED), ("align", speech.ALIGN_MODEL)]:
            with (
                patch.object(sys, "argv", ["worker", "setup", "--part", part]),
                patch.object(speech, "runtime_ready", return_value=True),
                patch.object(speech, "install_runtime") as runtime,
                patch.object(speech, "install_model") as model,
                patch("builtins.print"),
            ):
                speech.main()
                self.assertEqual(model.call_count, 1)
                self.assertEqual(model.call_args.args[0], target)
                if part == "instructed":
                    runtime.assert_not_called()
                else:
                    runtime.assert_called_once_with(align=True)

    def test_speaker_and_instruction_route(self):
        # Intercept at the SDK call boundary, before any audio can be generated.
        model = Mock()
        model.generate_custom_voice.side_effect = StopIteration
        loader = Mock(return_value=model)
        sdk = SimpleNamespace(Qwen3TTSModel=SimpleNamespace(from_pretrained=loader))
        torch = SimpleNamespace(cuda=SimpleNamespace(is_available=lambda: True,
                                is_bf16_supported=lambda: False), float16="fp16", inference_mode=nullcontext)
        modules = {"numpy": Mock(), "torch": torch, "soundfile": Mock(), "qwen_tts": sdk}
        for instruction, target in [({}, speech.MODEL), ({"instruct": "先轻声，再喊停。"}, speech.INSTRUCTED)]:
            data = dict(voice="Serena", text="快停！", output=str(self.jobs / "output.wav"), **instruction)
            with patch.object(speech, "read_json", return_value=data):
                request = speech.read_request()
            with patch.dict(sys.modules, modules), patch.dict(os.environ), self.assertRaises(StopIteration):
                speech.synthesize(**request)
            self.assertEqual(loader.call_args.args[0], str(target))
            options = model.generate_custom_voice.call_args.kwargs
            self.assertEqual(options["speaker"], "Serena")
            self.assertEqual(options["text"], "快停！")
            self.assertEqual(options.get("instruct"), instruction.get("instruct"))
        self.assertFalse((self.jobs / "output.wav").exists())

    def test_invalid_instructions(self):
        for invalid in ({"instruct": None}, {"instruct": "\0"}, {"instruct": " "},
                        {"instruct": "快" * 401}, {"instruct": "轻声", "reference": "elsewhere.wav"}):
            data = dict(voice="Serena", text="停", output=str(self.jobs / "output.wav"), **invalid)
            with patch.object(speech, "read_json", return_value=data), self.assertRaises(ValueError):
                speech.read_request()

    def test_existing_examples_and_job_path(self):
        path = self.jobs / "align-Abcd12" / "speech.wav"
        path.parent.mkdir()
        for voice, text, language in [("Serena", "你好", "Chinese"), ("Ryan", "Hello", "English")]:
            shutil.copyfile(ROOT / "public/voices" / (voice + ".wav"), path)
            with patch.object(speech, "read_json", return_value={"text": text, "audio": str(path)}):
                result = speech.read_alignment()
            self.assertEqual(result["language"], language)
            self.assertEqual(result["rate"], 24000)
        for invalid in ({"audio": str(ROOT / "public/voices/Serena.wav")}, {"language": "Japanese"},
                        {"audio": "https://example.org/audio.wav"}, {"text": "!"}, {"text": "停" * 4001}):
            data = {"text": "停", "audio": str(path), **invalid}
            with patch.object(speech, "read_json", return_value=data), self.assertRaises(ValueError):
                speech.read_alignment()

    def test_word_times_preserve_seconds_and_reject_uncertain_results(self):
        first = SimpleNamespace(text="停", start_time=0.28, end_time=0.74)
        last = SimpleNamespace(text="stop", start_time=1.3, end_time=1.82)
        words = speech.word_times([first, last], 1.81)
        self.assertEqual(words, [
            {"text": "停", "start": 0.28, "end": 0.74},
            {"text": "stop", "start": 1.3, "end": 1.81},
        ])
        for invalid in ([], [last, first], [first, first], [SimpleNamespace(text="停", start_time=0, end_time=0)]):
            with self.assertRaises(ValueError):
                speech.word_times(invalid, 2)
        with self.assertRaises(ValueError):
            speech.word_times([first, last], 1)


if __name__ == "__main__":
    unittest.main()
