"""Short-lived, shot-local face tracks. No portrait database or identity labels."""
from dataclasses import dataclass, field

import cv2
import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.optimize import linear_sum_assignment

# Five-point 512px alignment used by the pretrained face restoration model.
TEMPLATE = np.float32([[192.981, 239.947], [318.903, 240.194], [256.634, 314.019],
                       [201.261, 371.410], [313.089, 371.151]])
MAX_FACES = 8
MIN_RUN = 4


def alignment(points):
    """Deterministic similarity fit, without shear, reflection or RANSAC."""
    centered = points - points.mean(axis=0)
    dest = TEMPLATE - TEMPLATE.mean(axis=0)
    norm = float(np.sum(centered ** 2))
    if norm < 1:
        raise ValueError("degenerate landmarks")
    a = np.sum(centered * dest) / norm
    b = np.sum(centered[:, 0] * dest[:, 1] - centered[:, 1] * dest[:, 0]) / norm
    rot = np.float32([[a, -b], [b, a]])
    return np.column_stack((rot, TEMPLATE.mean(axis=0) - rot @ points.mean(axis=0)))


@dataclass
class Face:
    frame: int
    center: np.ndarray
    size: float
    points: np.ndarray
    appearance: np.ndarray
    score: float


def candidate(frame, row, image):
    x, y, w, h = row[:4]
    height, width = image.shape[:2]
    confidence = float(row[14])
    # Reject tiny or truncated boxes and extreme profiles. Hallucinating the hidden
    # half of a face is more distracting than leaving the input alone.
    if (confidence < .73 or w < 22 or h < 24 or x < 0 or y < 0
            or x + w > width or y + h > height or not .50 < w / h < 1.28):
        return
    points = row[4:14].reshape(5, 2)
    left, right, nose, lip_l, lip_r = points
    eye = right - left
    d = np.linalg.norm(eye)
    if d < max(8, .29 * w) or eye[0] < .68 * d or lip_r[0] <= lip_l[0]:
        return
    yaw = np.dot(nose - left, eye) / (d * d)
    if not .12 < yaw < .88:
        return
    mat = alignment(points)
    residual = points @ mat[:, :2].T + mat[:, 2] - TEMPLATE
    if np.max(np.linalg.norm(residual, axis=1)) > 27:
        return
    # A tiny contrast-normalized thumbnail resolves ties without a recognition model.
    crop = cv2.warpAffine(image, mat / 16, (32, 32), flags=cv2.INTER_LINEAR)[10:25, 8:24]
    gray = cv2.cvtColor(cv2.resize(crop, (8, 8)), cv2.COLOR_BGR2GRAY).astype(np.float32)
    patch = (gray - gray.mean()) / max(12., float(gray.std()))
    return Face(frame, points.mean(axis=0), float(w), points.copy(), patch, confidence)


@dataclass
class Track:
    key: int
    faces: list = field(default_factory=list)

    def cost(self, face):
        last = self.faces[-1]
        gap = face.frame - last.frame
        scale = face.size / last.size
        if gap > 3 or not .71 < scale < 1.4:
            return 100.
        predicted = last.center
        if len(self.faces) > 1:
            prev = self.faces[-2]
            predicted = predicted + (last.center - prev.center) * gap / (last.frame - prev.frame)
        distance = np.linalg.norm(predicted - face.center) / last.size
        if distance > .58 + .08 * (gap - 1):
            return 100.
        appearance = np.mean(np.abs(last.appearance - face.appearance))
        if appearance > .94:
            return 100.
        return distance + .38 * appearance + .6 * abs(np.log(scale)) + .09 * (gap - 1)


class Tracker:
    def __init__(self):
        self.tracks = []
        self.active = []

    def add(self, frame, detections, cut=False):
        self.active = [] if cut else [t for t in self.active if frame - t.faces[-1].frame <= 3]
        used = set()
        if self.active and detections:
            costs = np.array([[t.cost(face) for face in detections] for t in self.active])
            rows, cols = linear_sum_assignment(costs)
            for i, j in zip(rows, cols):
                if costs[i, j] < .92:
                    self.active[i].faces.append(detections[j])
                    used.add(j)
        for j, face in enumerate(detections):
            if j not in used:
                track = Track(len(self.tracks), [face])
                self.active.append(track)
                self.tracks.append(track)

    def plan(self, length):
        """Map each frame to visible tracks. Never paste into a detection gap."""
        plan = [{} for _ in range(length)]
        for track in self.tracks:
            faces = track.faces
            if len(faces) < MIN_RUN:
                continue
            boundaries = [i for i in range(1, len(faces)) if faces[i].frame - faces[i - 1].frame != 1]
            start = 0
            for end in boundaries + [len(faces)]:
                run = faces[start:end]
                start = end
                if len(run) < MIN_RUN or max(f.score for f in run) < .80:
                    continue
                points = np.stack([f.points for f in run])
                smooth = gaussian_filter1d(points, .85, axis=0, mode="nearest")
                for i, face in enumerate(run):
                    # Smooth detector jitter, limiting lag on faster movement.
                    limit = .04 * face.size
                    aligned = face.points + np.clip(smooth[i] - face.points, -limit, limit)
                    opacity = min(1., (i + 1) / 3 if run[0].frame else 1.,
                                  (len(run) - i) / 3 if run[-1].frame < length - 1 else 1.)
                    plan[face.frame][track.key] = (alignment(aligned), opacity)
        return plan


def analyze(frames, model_path, max_frames):
    cv2.setNumThreads(3)
    detector = cv2.FaceDetectorYN.create(str(model_path), "", (320, 320), .65, .3, 2000)
    tracker = Tracker()
    previous = None
    total = length = 0
    for i, image in enumerate(frames):
        if i >= max_frames:
            raise ValueError("镜头超过时长上限")
        length += 1
        h, w = image.shape[:2]
        sample = cv2.resize(image, (48, 36), interpolation=cv2.INTER_AREA)
        cut = previous is not None and cv2.absdiff(sample, previous).mean() > 35
        previous = sample
        scale = min(2., (2_073_600 / (w * h)) ** .5)
        large = cv2.resize(image, None, fx=scale, fy=scale)
        detector.setInputSize(large.shape[1::-1])
        _, rows = detector.detect(large)
        valid = []
        if rows is not None:
            total += len(rows)
            rows[:, :14] /= scale
            for row in rows:
                face = candidate(i, row, image)
                if face is not None:
                    valid.append(face)
        valid.sort(key=lambda f: f.size * f.score, reverse=True)
        tracker.add(i, valid[:MAX_FACES], cut)
    if not length:
        raise ValueError("空视频")
    return tracker.plan(length), total
