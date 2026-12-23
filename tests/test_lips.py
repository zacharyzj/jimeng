"""Run with the MuseTalk venv. This does not use the GPU or any model weights."""
import importlib.util
from contextlib import nullcontext
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
import wave

import av
import numpy as np

spec = importlib.util.spec_from_file_location(
    "sync_worker", Path(__file__).resolve().parents[1] / "scripts" / "musetalk.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class LipTests(unittest.TestCase):
    left = dict(x=.25, y=.5, width=.12)
    right = dict(x=.75, y=.5, width=.12)
    turns = [dict(start=0, end=.25, mouth=left), dict(start=.25, end=.5, mouth=right),
             dict(start=.75, end=1, mouth=left)]

    def test_25_hz_encoder_context(self):
        for fps in (16, 24, 25, 29.97, 32, 60):
            for i in range(int(fps * 2)):
                index = worker.whisper_index(i, fps, 50)
                self.assertLess(abs((index + .5) / 25 - (i + .5) / fps), .021)
        self.assertEqual(worker.whisper_index(159, 32, 124), 123)

    def test_calibration_limits_and_window(self):
        self.assertEqual(worker.timing_settings({}), ("musetalk", 0, None, 0))
        for bad in [dict(model="x"), dict(offsetMs=301), dict(offsetMs=True),
                    dict(start=.1), dict(end=.2), dict(start=0, end=32), dict(start=.25, end=.1)]:
            with self.assertRaises(worker.JobError):
                worker.timing_settings(bad)
        voice = np.zeros(24000, dtype="f")
        voice[[11999, 14400, 19201]] = 1
        for offset in (-80, 0, 80):
            drive = worker.drive_track(voice, .5, .8, offset)
            self.assertEqual(list(np.flatnonzero(drive)), [14400 + 24 * offset])
            self.assertEqual(list(np.flatnonzero(voice)), [11999, 14400, 19201])
        with self.assertRaises(worker.JobError):
            worker.drive_track(voice, .5, 1.2, 0)

    def test_manual_hint(self):
        self.assertIsNone(worker.mouth_hint({}))
        mouth = dict(x=.5, y=.4, width=.12)
        self.assertEqual(worker.mouth_hint(dict(mouth=mouth)), (.5, .4, .12))
        for change in [dict(x=True), dict(x=.02), dict(y=0), dict(width=.46), dict(y=float("nan"))]:
            with self.assertRaises(worker.JobError):
                worker.mouth_hint(dict(mouth={**mouth, **change}))

    def test_segment_settings(self):
        self.assertIsNone(worker.segment_settings({}))
        valid = dict(model="latentsync", segments=self.turns, offsetMs=-50)
        segments = worker.segment_settings(valid)
        self.assertEqual(segments, [(0, .25, (.25, .5, .12)), (.25, .5, (.75, .5, .12)),
                                    (.75, 1, (.25, .5, .12))])
        maximum = [dict(start=i, end=i + 1, mouth=self.left) for i in range(24)]
        self.assertEqual(len(worker.segment_settings({**valid, "segments": maximum})), 24)
        for mix in (dict(model="musetalk"), dict(start=0), dict(end=None), dict(mouth=self.left)):
            with self.subTest(mix=mix), self.assertRaises(worker.JobError):
                worker.segment_settings({**valid, **mix})
        for bad in [None, {}, [], maximum + [dict(start=24, end=25, mouth=self.left)], [None],
                    list(reversed(self.turns)), [self.turns[0], self.turns[0]], [dict(start=0, end=1)],
                    [dict(start=True, end=2, mouth=self.left)], [dict(start=0, end=31, mouth=self.left)],
                    [dict(start=0, end=float("nan"), mouth=self.left)], [dict(start=0, end=1, mouth=None)]]:
            with self.subTest(bad=bad), self.assertRaises(worker.JobError):
                worker.segment_settings({**valid, "segments": bad})

    @patch.object(worker, "face_locator")
    def test_isolated_tracks(self, locator):
        segments = worker.segment_settings(dict(model="latentsync", segments=self.turns))
        # A, B, offscreen, A. Give each a distinct level to catch even one leaked sample.
        voice = np.repeat(np.array([.1, .2, .3, .4], dtype="f"), 6000)
        for offset in (-50, 0, 50):
            runner = Mock()
            runner.predict.side_effect = [lambda i, frame: "A", lambda i, frame: "B"]
            edit, active = worker.segment_predictions(runner, "original", (160, 96, 24, 24),
                                                      voice, segments, offset, Path("."))
            self.assertEqual(runner.predict.call_count, 2)
            self.assertEqual(active, [True] * 12 + [False] * 6 + [True] * 6)
            self.assertEqual([edit(i, None) for i in range(24)],
                             ["A"] * 6 + ["B"] * 6 + [None] * 6 + ["A"] * 6)
            for call, turns in zip(runner.predict.call_args_list, ([0, 3], [1])):
                self.assertEqual(call.args[0], "original")
                self.assertTrue(call.kwargs["strict"])
                expected = np.zeros_like(voice)
                for turn in turns:
                    lo = turn * 6000 + max(0, offset * 24)
                    hi = (turn + 1) * 6000 + min(0, offset * 24)
                    expected[lo:hi] = voice[lo:hi]
                np.testing.assert_array_equal(call.args[2], expected)
            np.testing.assert_array_equal(voice, np.repeat(np.array([.1, .2, .3, .4], "f"), 6000))

    @patch.object(worker, "face_locator")
    def test_failed_turn_cannot_be_hidden_by_other_turns(self, locator):
        segments = worker.segment_settings(dict(model="latentsync", segments=self.turns))
        voice = np.ones(24000, dtype="f")
        runner = Mock()
        def predict():
            return worker.segment_predictions(runner, "original", (160, 96, 24, 24),
                                               voice, segments, 0, Path("."))
        voice[6000:12000] = 0
        with self.assertRaisesRegex(worker.JobError, "第 2 段"):
            predict()
        runner.predict.assert_not_called()
        voice[6000:12000] = 1
        runner.predict.side_effect = [Mock(), ValueError("未定位")]
        with self.assertRaisesRegex(worker.JobError, "第 2 段.*未定位"):
            predict()
        runner.predict.side_effect = [Mock(), lambda i, f: None]
        edit, _ = predict()
        with self.assertRaisesRegex(worker.JobError, "第 2 段"):
            edit(6, None)

    def test_single_render_multiple_speakers(self):
        # Exercise the actual PyAV decode, edit, frame rate, audio and mux path.
        # Substitute the GPU and network only. The input has no real faces.
        torch = Mock()
        torch.inference_mode.return_value = nullcontext()
        adapter = Mock()
        def predict(video, info, drive, active, hint, folder, *, strict):
            center = int(hint[0] * info[0])
            def edit(i, frame):
                self.assertTrue(active[i])
                frame[40:56, center - 8:center + 8] = 240
                return frame
            return edit
        adapter.LatentSync.return_value.predict.side_effect = predict
        segments = worker.segment_settings(dict(model="latentsync", segments=self.turns))
        with tempfile.TemporaryDirectory(dir=worker.LOCAL) as job:
            video, speech, output = (Path(job) / f for f in ("input.mp4", "speech.wav", "output.mp4"))
            with av.open(str(video), "w", format="mp4") as out:
                stream = out.add_stream("libx264", rate=24)
                stream.width, stream.height, stream.pix_fmt = 160, 96, "yuv420p"
                for i in range(24):
                    frame = av.VideoFrame.from_ndarray(np.full((96, 160, 3), 64, "uint8"), format="bgr24")
                    frame.pts = i
                    out.mux(stream.encode(frame))
                out.mux(stream.encode())
            with wave.open(str(speech), "wb") as wav:
                wav.setparams((1, 2, 24000, 0, "NONE", ""))
                wav.writeframes((12000 * np.sin(2 * np.pi * 440 * np.arange(24000) / 24000)).astype("<i2").tobytes())
            with (patch.dict("sys.modules", torch=torch), patch.object(worker, "prepare_worker"),
                  patch.object(worker, "face_locator", side_effect=lambda w, h, hint, need_lips: hint),
                  patch.object(worker, "local_module", side_effect=[adapter, Mock()]),
                  patch.object(worker, "encode", wraps=worker.encode) as encode):
                worker.render(video, speech, output, timing=("latentsync", 0, None, -50), segments=segments)
                adapter.LatentSync.assert_called_once()
                encode.assert_called_once()
                np.testing.assert_array_equal(encode.call_args.args[3], worker.read_voice(speech, 1))
            self.assertEqual(worker.measure(output), (160, 96, 24, 24))
            with worker.open_video(output) as source:
                self.assertEqual(len(source.streams.audio), 1)
                for i, frame in enumerate(source.decode(video=0)):
                    left, right = frame.to_ndarray(format="bgr24")[48, [40, 120], 0]
                    self.assertEqual(left > 160, i < 6 or i >= 18)
                    self.assertEqual(right > 160, 6 <= i < 12)

    def test_pauses(self):
        track = np.zeros(24000, np.float32)
        with self.assertRaises(worker.JobError):
            worker.speech_frames(track, 24, 24)
        track[8000:12000] = .25
        speaking = worker.speech_frames(track, 24, 24)
        self.assertEqual(speaking, [False] * 6 + [True] * 8 + [False] * 10)

    def test_only_mouth_changes(self):
        frame = np.full((96, 160, 3), 100, dtype=np.uint8)
        prediction = np.full((64, 80, 3), 240, dtype=np.uint8)
        result = worker.blend_lips(frame.copy(), prediction, (16, 16, 96, 80), (60, 56, 16))
        self.assertGreater(result[56, 60, 0], 100)
        np.testing.assert_array_equal(result[:44], frame[:44])
        np.testing.assert_array_equal(result[:, 76:], frame[:, 76:])

    def test_no_background_luma_or_chroma_jump(self):
        # Conversion to BGR and back across the whole frame can shift exposure.
        h, w = 96, 160
        plane = np.random.default_rng(123).integers(32, 200, (h * 3 // 2, w), dtype=np.uint8)
        for bt709 in (True, False):
            for x, y in ((0, 0), (57, 51), (152, 88)):
                frame = av.VideoFrame.from_ndarray(plane.copy(), format="yuv420p")
                before = frame.to_ndarray(format="bgr24")
                after = before.copy()
                after[y:y+8, x:x+8] = 240
                out = worker.apply_face_delta(frame, before, after, bt709).to_ndarray()
                self.assertTrue(np.any(out[:h] != plane[:h]))
                mask = np.ones_like(plane, dtype=bool)
                yy, xx = max(y - 8, 0), max(x - 8, 0)
                mask[yy:y+16, xx:x+16] = False
                mask[h:].reshape(2, h//2, w//2)[:, yy//2:(y+16)//2, xx//2:(x+16)//2] = False
                np.testing.assert_array_equal(out[mask], plane[mask])


if __name__ == "__main__":
    unittest.main()
