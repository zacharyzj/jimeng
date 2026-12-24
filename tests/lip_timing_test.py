"""Run with the Python environment installed by npm run local:sync."""
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from lip_timing import alignment, opening, held_after_voice, speech_error


class TimingTest(unittest.TestCase):
    # Frame-wise measurements, not an audio signal. The pauses differ in length
    # so the test can distinguish a leading mouth from a trailing one.
    levels = np.asarray(
        [0.] * 9 + [.2, .6, .9, .65, .3] + [0.] * 4 + [.5, .8, .58] +
        [0.] * 8 + [.2, .5, .64, .3, .6, .98, .51] + [0.] * 10
    )

    def test_early_late_and_aligned(self):
        for offset in (-4, 0, 4):
            with self.subTest(offset=offset):
                mouth = .09 + np.roll(self.levels, offset) * .43
                mouth[16:18] = np.nan
                result = alignment(mouth, self.levels, 32)
                self.assertEqual(result["shift"], offset)
                self.assertEqual(result["lagMs"], round(offset * 1000 / 32))
                self.assertGreater(result["best"], .99)

    def test_held_jaw_needs_a_contiguous_end_and_clear_closed_pose(self):
        voice = np.r_[np.zeros(6), np.ones(18), np.zeros(40)]
        lips = np.r_[np.zeros(6), np.full(34, .32), np.zeros(24)]
        self.assertTrue(held_after_voice(lips, voice, 16))
        self.assertFalse(held_after_voice(voice * .3, voice, 16))
        self.assertFalse(held_after_voice(lips + .20, voice, 16))
        lips[24:30] = np.nan
        self.assertFalse(held_after_voice(lips, voice, 16))

    def test_failed_performance_beats_keep_original_time(self):
        for fps in (16, 24, 30, 48):
            with self.subTest(fps=fps):
                frames = 4*fps
                a,b,c,d = fps, round(1.5*fps), 2*fps, 3*fps
                voice = np.zeros(frames)
                voice[a:b] = voice[c:d] = .8
                lips = voice*.47
                self.assertIsNone(speech_error(lips, voice, fps))
                for kind,start,end,openness in (
                    ('early',0,a,.32), ('pause',b,c,.32),
                    ('silent',c,d,.01), ('tail',d,frames,.32),
                ):
                    candidate = lips.copy()
                    candidate[start:end] = openness
                    problem = speech_error(candidate, voice, fps, 2*fps)
                    self.assertEqual(problem['kind'],kind)
                    self.assertGreaterEqual(problem['start'],2+start/fps-.001)
                    self.assertLessEqual(problem['end'],2+end/fps+.001)
                    self.assertGreater(problem['end'],problem['start'])

    def test_insufficient_or_unrelated_evidence_is_not_a_retake(self):
        voice = np.r_[np.zeros(12),np.ones(12),np.zeros(12),np.ones(12),np.zeros(24)]
        self.assertIsNone(speech_error(np.zeros_like(voice),voice,24))
        self.assertIsNone(speech_error(np.full_like(voice,.35),voice,24))
        self.assertIsNone(speech_error(np.full_like(voice,np.nan),voice,24))
        self.assertIsNone(speech_error(voice*.4, np.zeros_like(voice),24))
        lips=voice*.4
        lips[36:48]=np.nan
        self.assertIsNone(speech_error(lips,voice,24))
        lips=voice*.4
        lips[55:]=.4  # a separate reaction, following a period of closure
        self.assertIsNone(speech_error(lips,voice,24))
        lips=voice*.4
        lips[24:28]=.4 # slight overrun without a prolonged hold
        self.assertIsNone(speech_error(lips,voice,24))

    def test_ambiguous_measurements_are_not_edits(self):
        hidden = self.levels.copy()
        hidden[9:36] = np.nan
        self.assertIsNone(alignment(hidden, self.levels, 32))
        self.assertIsNone(alignment(self.levels, np.zeros_like(self.levels), 32))
        self.assertIsNone(alignment(np.ones_like(self.levels), self.levels, 32))
        self.assertIsNone(alignment(self.levels[8:15], self.levels[8:15], 32))
        frame = np.full((160, 160, 3), 137, dtype=np.uint8)
        for cartoon in (False, True):
            self.assertIsNone(opening(frame, (80., 80., 50.), cartoon))
            self.assertIsNone(opening(frame, (1., 1., 50.), cartoon))


if __name__ == "__main__":
    unittest.main()
