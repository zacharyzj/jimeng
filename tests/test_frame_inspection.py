"""CPU-only checks of first-frame measurements; no model or project required."""

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import keep_setup

if (keep_setup.SITE / "cv2.pyd").is_file():
    sys.path.insert(0, str(keep_setup.SITE))

import face_match as worker

worker.cv2.ocl.setUseOpenCL(False)
worker.cv2.setNumThreads(2)


def face(x=0, y=0, size=40, confidence=.92):
    points = np.float64([[.28, .33], [.72, .33], [.5, .546], [.35, .73], [.65, .73]])
    return np.r_[x, y, size, size, (points * size + [x, y]).ravel(), confidence]


class Detector:
    def __init__(self, normal, enlarged=()):
        self.rows = iter([normal, enlarged])

    def setInputSize(self, size):
        self.size = size

    def detect(self, image):
        assert self.size == image.shape[1::-1]
        return None, next(self.rows)


class InspectionTests(unittest.TestCase):
    def test_multiscale_distinct_and_largest_first(self):
        image = np.full((200, 200, 3), 86, np.uint8)
        detector = Detector([face(10, 10), face(125, 100, 49), face(2, 175, 20, .6)],
                            [face(20, 20, 80), face(160, 160, 40)])
        result = worker.inspect_frame(detector, image)
        self.assertEqual(result['width'], 200)
        self.assertEqual([f['w'] for f in result['faces']], [.245, .20, .10])
        small = result['faces'][-1]
        self.assertEqual((small['x'], small['y']), (.45, .45))
        self.assertEqual((small['light'], small['contrast']), (86., 0.))
        self.assertFalse(result['similar'])

    def test_cap_and_empty(self):
        image = np.zeros((96, 600, 3), np.uint8)
        many = [face(i * 40, 0, 20 + i) for i in range(14)]
        self.assertEqual(len(worker.inspect_candidates(Detector(many), image)), 12)
        self.assertEqual(worker.inspect_frame(Detector(None, None), image)['faces'], [])

    def test_angles_from_landmarks_are_absolute_and_profiles_excluded(self):
        row = face()
        np.testing.assert_allclose(worker.face_pose(row), (0, 0, 0), atol=.01)
        for sign in (-1, 1):
            turn = row.copy()
            turn[8] += 6 * sign
            angles = worker.face_pose(turn)
            self.assertGreater(angles[0], 40.)
            self.assertIsNone(worker.face_patch(None, turn, angles, 45))
            tilt = row.copy()
            tilt[9] += 4 * sign
            self.assertGreater(worker.face_pose(tilt)[1], 30.)
            lean = row.copy()
            lean[7] += 10 * sign
            self.assertGreater(worker.face_pose(lean)[2], 25.)

    def test_similarity_is_in_frame_only_and_ignores_matching_background(self):
        rng = np.random.default_rng(3)
        patch = rng.integers(0, 256, (40, 40, 3), dtype=np.uint8)
        other = patch.copy()
        other[6:34, 6:34] = 255 - other[6:34, 6:34]
        image = np.hstack((patch, other, patch))
        result = worker.inspect_frame(Detector([face(), face(40), face(80)]), image)
        pairs = result['similar']
        self.assertEqual((pairs[0]['a'], pairs[0]['b']), (0, 2))
        self.assertGreater(pairs[0]['score'], .999)
        self.assertTrue(all(p['score'] < .3 for p in pairs[1:]))
        self.assertEqual(set(result), {'faces', 'similar', 'width', 'height'})
        self.assertEqual(set(result['faces'][0]), {
            'x', 'y', 'w', 'h', 'confidence', 'yaw', 'pitch', 'roll', 'light', 'contrast'})


if __name__ == '__main__':
    unittest.main()
