"""Run with the local ComfyUI Python. Synthetic shots need no GPU or model files."""
from fractions import Fraction
from pathlib import Path
import sys
import tempfile
import unittest

import av
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from deflicker import stabilize_video


def encode(path, frames):
    with av.open(str(path), "w") as dst:
        stream = dst.add_stream("libx264", rate=Fraction(24000, 1001))
        stream.width, stream.height = 160, 96
        stream.pix_fmt = "yuv420p"
        stream.options = {"crf": "8", "threads": "2"}
        for i, y in enumerate(frames):
            data = np.full((144, 160), 128, dtype=np.uint8)
            data[:96] = y
            frame = av.VideoFrame.from_ndarray(data, format="yuv420p")
            frame.pts = i
            for pkt in stream.encode(frame):
                dst.mux(pkt)
        for pkt in stream.encode():
            dst.mux(pkt)


class TestDeflicker(unittest.TestCase):
    def run_shot(self, frames):
        work = Path(__file__).resolve().parents[1] / ".local" / "jobs"
        work.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=work) as folder:
            src = Path(folder, "clip.mp4")
            dst = Path(folder, "output.mp4")
            encode(src, frames)
            original = src.read_bytes()
            stabilize_video(src, dst)
            self.assertEqual(original, src.read_bytes())
            with self.assertRaises(FileExistsError):
                stabilize_video(src, dst)
            with av.open(str(dst)) as movie:
                v = movie.streams.video[0]
                self.assertEqual(v.frames, len(frames))
                self.assertAlmostEqual(float(v.average_rate), 24000 / 1001)
                return np.array([f.to_ndarray(format="yuv420p")[:96] for f in movie.decode(video=0)], dtype=float)

    def test_pulse_with_moving_foreground(self):
        y = np.empty((48, 96, 160), dtype=float)
        for i in range(48):
            y[i] = np.linspace(35, 178, 160) * (1.10 if 0 <= i % 12 < 5 else 1)
            y[i, 60:84, 8 + i:24 + i] = 225
        result = self.run_shot(y)
        # Exposure pulses on static areas are reduced while an occluding edge stays put.
        for block in (slice(0, 50), slice(100, 150)):
            change = lambda a: np.abs(np.diff(a[:, :40, block].mean(axis=(1, 2)))).mean()
            self.assertLess(change(result), change(y) * .4)
        for i in range(48):
            self.assertGreater(result[i, 70, 9 + i], 180)
            self.assertLess(result[i, 70, 6 + i], 130)

    def test_short_cuts_and_single_frame(self):
        for values in ([115], [43, 43, 202, 202, 51, 184]):
            result = self.run_shot([np.full((96, 160), v) for v in values])
            np.testing.assert_allclose(result.mean(axis=(1, 2)), values, atol=2)


if __name__ == "__main__":
    unittest.main()
