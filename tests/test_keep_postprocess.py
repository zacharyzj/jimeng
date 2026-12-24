"""CPU-only coverage of KEEP staging, fractional timing and original audio muxing."""
import io
import json
import sys
import tempfile
import unittest
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import av
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import postprocess as post

FPS = Fraction(24000, 1001)
COUNT = 12


def encode_fixture(path):
    with av.open(str(path), "w") as out:
        video = out.add_stream("libx264", FPS)
        video.width, video.height, video.pix_fmt = 160, 96, "yuv420p"
        audio = out.add_stream("aac", rate=48000, layout="mono")
        for i in range(COUNT):
            pixels = np.full((96, 160, 3), 60 + 8 * i, dtype=np.uint8)
            frame = av.VideoFrame.from_ndarray(pixels, format="rgb24")
            frame.pts = i
            for packet in video.encode(frame):
                out.mux(packet)
        # Use digital silence to check audio timing without any speech or model.
        samples = int(48000 * COUNT / FPS)
        silence = av.AudioFrame.from_ndarray(np.zeros((1, samples), np.float32), format="fltp", layout="mono")
        silence.sample_rate, silence.pts, silence.time_base = 48000, 0, Fraction(1, 48000)
        for packet in audio.encode(silence):
            out.mux(packet)
        for stream in [video, audio]:
            for packet in stream.encode():
                out.mux(packet)


class TestKeepStaging(unittest.TestCase):
    def setUp(self):
        post.JOBS.mkdir(parents=True, exist_ok=True)
        temp = tempfile.TemporaryDirectory(dir=post.JOBS)
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.src = self.folder / "source.mp4"
        self.dst = self.folder / "finished.mp4"
        encode_fixture(self.src)
        self.original = self.src.read_bytes()
        self.counts = dict(tracks=1, frames=COUNT, faces=COUNT, skipped=2)
        self.keep = SimpleNamespace(ready=lambda: True, restore_video=self.intermediate)
        if "keep_faces" in sys.modules:
            self.addCleanup(sys.modules.__setitem__, "keep_faces", sys.modules["keep_faces"])
        else:
            self.addCleanup(sys.modules.pop, "keep_faces")
        sys.modules["keep_faces"] = self.keep

    def intermediate(self, src, dst, strength):
        # Stand in for GPU restoration. Produce a real silent, lossless RGB clip
        # with a visible patch so accidental use of the original frames is caught.
        self.assertEqual(src, self.src)
        self.assertEqual(strength, 0.6)
        with av.open(str(src)) as source, av.open(str(dst), "w") as output:
            track = output.add_stream("ffv1", FPS)
            track.width, track.height, track.pix_fmt = 160, 96, "bgr0"
            for i, frame in enumerate(source.decode(video=0)):
                data = frame.to_ndarray(format="rgb24")
                data[24:64, 48:112] = [215, 35, 40]
                changed = av.VideoFrame.from_ndarray(data, format="rgb24")
                changed.pts = i
                for packet in track.encode(changed):
                    output.mux(packet)
            for packet in track.encode():
                output.mux(packet)
        return {**self.counts, "private": "ignored"}

    def check_movie(self, options, multiple=1):
        result = post.enhance(self.src, self.dst, {"restoreFaces", *options})
        self.assertEqual(result["faceReport"], self.counts)
        self.assertAlmostEqual(result["seconds"], float(COUNT / FPS), places=6)
        self.assertEqual(self.original, self.src.read_bytes())
        self.assertEqual(set(self.folder.iterdir()), {self.src, self.dst})
        with av.open(str(self.dst)) as out:
            video, audio = out.streams.video[0], out.streams.audio[0]
            self.assertEqual(video.codec_context.name, "h264")
            self.assertEqual(video.average_rate, FPS * multiple)
            self.assertEqual(video.frames, COUNT * multiple)
            self.assertEqual(audio.codec_context.name, "aac")
            self.assertAlmostEqual(float(audio.duration * audio.time_base), float(COUNT / FPS), delta=0.002)
            for i, frame in enumerate(out.decode(video=0)):
                self.assertEqual(frame.pts * frame.time_base, i / (FPS * multiple))
                r, g, b = frame.to_ndarray(format="rgb24")[45, 80]
                self.assertGreater(r, 160)
                self.assertLess(max(g, b), 80)

    def test_restore_only(self):
        self.check_movie(set())

    def test_stabilize_after_restore(self):
        self.check_movie({"deflicker"})

    def test_lossless_through_stabilization_before_interpolation(self):
        def stand_in(source, enabled):
            self.assertEqual(source.streams.video[0].codec_context.name, "ffv1")
            for frame in source.decode(video=0):
                yield frame
                yield frame
        with patch.object(post, "native_frames", stand_in):
            self.check_movie({"deflicker", "interpolate"}, 2)

    def test_no_track_returns_original_mp4(self):
        self.counts.update(tracks=0, frames=0, faces=0)
        result = post.enhance(self.src, self.dst, {"restoreFaces"})
        self.assertEqual(result["faceReport"], self.counts)
        self.assertEqual(self.dst.read_bytes(), self.original)

    def test_failed_repair_never_publishes_a_partial_clip(self):
        for report in [None, dict(self.counts, frames=-1), self.counts]:
            self.keep.restore_video = lambda *args: report
            with self.assertRaises(post.JobError):
                post.enhance(self.src, self.dst, {"restoreFaces", "deflicker"})
            self.assertEqual(set(self.folder.iterdir()), {self.src})
            self.assertEqual(self.src.read_bytes(), self.original)

    def test_control_validation(self):
        def read(**args):
            data = dict(input=str(self.src), output=str(self.dst), restoreFaces=True, **args)
            stdin = SimpleNamespace(buffer=io.BytesIO(json.dumps(data).encode()))
            with patch.object(sys, "stdin", stdin), patch.object(post, "status", return_value={"restoreFaces": True}):
                return post.read_request()
        self.assertEqual(read()[-1], 0.6)
        self.assertEqual(read(faceStrength=0.1)[-1], 0.1)
        for bad in [0, 0.09, 1.01, True, "0.6", None, float("nan")]:
            with self.assertRaises(post.JobError):
                read(faceStrength=bad)


if __name__ == "__main__":
    unittest.main()
