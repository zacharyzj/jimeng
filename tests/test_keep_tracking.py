"""CPU regression tests using generated landmarks. No inference or model downloads."""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import keep_setup

if (keep_setup.SITE / "cv2.pyd").is_file():
    sys.path.insert(0, str(keep_setup.SITE))

import cv2
from keep_faces import local_blend, windows
from keep_tracking import TEMPLATE, Face, Tracker, alignment, candidate


def sample(i, x, appearance=0, score=.93):
    pts = (TEMPLATE - [256, 290]).astype(np.float32) * .15 + np.float32([x, 80])
    return Face(i, pts.mean(axis=0), 40, pts, np.full((8, 8), appearance), score)


class TrackTests(unittest.TestCase):
    def test_order_swaps_and_crossing(self):
        tracker = Tracker()
        for i in range(12):
            pair = [sample(i, 50 + i * 8), sample(i, 138 - i * 8, 1)]
            tracker.add(i, pair[::-1] if i % 2 else pair)
        self.assertEqual(len(tracker.tracks), 2)
        self.assertEqual([len(t.faces) for t in tracker.tracks], [12, 12])
        plan = tracker.plan(12)
        for i, row in enumerate(plan):
            for key, expected in enumerate([50 + i * 8, 138 - i * 8]):
                mat, opacity = row[key]
                self.assertAlmostEqual(float((cv2.invertAffineTransform(mat) @ [256, 290, 1])[0]),
                                       expected, delta=1.7)
                self.assertEqual(opacity, 1.)

    def test_never_fills_gaps_or_tracks_across_cuts(self):
        tracker = Tracker()
        for i in range(16):
            tracker.add(i, [] if i == 6 else [sample(i, 60)], cut=i == 11)
        plan = tracker.plan(16)
        self.assertEqual(plan[6], {})
        self.assertIn(0, plan[7])
        self.assertNotIn(0, plan[11])
        self.assertIn(1, plan[11])

    def test_rejects_brief_or_uncertain_and_tiny_or_profile(self):
        tracker = Tracker()
        for i in range(7):
            tracker.add(i, [sample(i, 50, score=.76)] + ([sample(i, 150)] if i <= 2 else []))
        self.assertFalse(any(tracker.plan(7)))
        image = np.zeros((180, 180, 3), np.uint8)
        row = np.r_[np.float32([50, 51, 40, 51]), sample(0, 70).points.flatten(), np.float32(.9)]
        self.assertIsNotNone(candidate(0, row, image))
        small = row.copy()
        small[2] = 14
        self.assertIsNone(candidate(0, small, image))
        row[8] = row[4]
        self.assertIsNone(candidate(0, row, image))

    def test_window_overlap_separates_people_and_ends_at_gaps(self):
        left = alignment(sample(0, 45).points)
        right = alignment(sample(0, 145).points)
        plan = [{0: (left, 1.)} for _ in range(23)]
        for i in [*range(8, 13), *range(15, 23)]:
            plan[i][1] = (right, 1.)

        def predict(crops):
            self.assertLessEqual(len(crops), 10)
            self.assertEqual(len(set(int(c[256, 256, 0]) for c in crops)), 1)
            return crops

        image = np.zeros((168, 200, 3), np.uint8)
        image[:, 100:] = 190
        seen = 0
        for i, (_, visible, restored) in enumerate(windows(iter([image] * len(plan)), plan, predict)):
            self.assertEqual(visible.keys(), restored.keys())
            self.assertEqual(restored[0][256, 256, 0], 0)
            if 1 in restored:
                self.assertEqual(restored[1][256, 256, 0], 190)
            seen += 1
        self.assertEqual(seen, len(plan))

    def test_eye_detail_has_a_lower_local_blend_than_cheeks(self):
        mat = np.eye(2, 3, dtype=np.float32)
        original = np.full((512, 512, 3), 100, np.uint8)
        prediction = original.copy()
        for x, y in [(193, 240), (319, 240), (193, 315), (319, 315)]:
            prediction[y-2:y+3, x-2:x+3] += 60
        local_blend(original, mat, prediction, .6)
        for x in (193, 319):
            eye = float(original[240, x, 0]) - 100
            cheek = float(original[315, x, 0]) - 100
            self.assertGreater(eye, 0)
            self.assertAlmostEqual(eye / cheek, .55, delta=.06)

    def test_mask_does_not_touch_costume_background_or_neighbor(self):
        mat = alignment(sample(0, 48).points)
        dst = np.full((240, 300, 3), 120, np.uint8)
        face = np.full((512, 512, 3), 120, np.uint8)
        face[210:360, 180:320] = 220
        low = dst.copy()
        local_blend(low, mat, face, .2)
        local_blend(dst, mat, face, .9)
        self.assertGreater(dst[80, 48, 1], low[80, 48, 1])
        self.assertGreater(low[80, 48, 1], 120)
        self.assertTrue((dst[:, 72:] == 120).all())
        self.assertTrue((dst[106:] == 120).all())
        self.assertTrue((dst[:54] == 120).all())


if __name__ == "__main__":
    unittest.main()
