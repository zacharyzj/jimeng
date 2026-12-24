"""CPU-only YuNet candidates and appearance distances. No files or model downloads."""

import base64
import hashlib
import json
import math
import os
from pathlib import Path
import sys

os.environ["OPENCV_IO_MAX_IMAGE_PIXELS"] = str(1280 * 1280)
os.environ["OPENCV_IO_MAX_IMAGE_WIDTH"] = "1280"
os.environ["OPENCV_IO_MAX_IMAGE_HEIGHT"] = "1280"
os.environ["OPENCV_OPENCL_RUNTIME"] = "disabled"
if __name__ == "__main__" and sys.argv[1:] == ["--keep-detector"]:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import keep_setup
    sys.path.pop(0)
    keep_setup.verify_detector()
    # Import only the checked extension, not a system OpenCV installation
    # or any of the restoration package and its GPU dependencies.
    import importlib.util
    spec = importlib.util.spec_from_file_location("cv2", keep_setup.SITE / "cv2.pyd")
    cv2 = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cv2)
    MODEL = keep_setup.YUNET
else:
    import cv2
    MODEL = Path(__file__).resolve().parents[1] / ".local/musetalk/models/face_detection_yunet_2023mar.onnx"

import numpy as np
SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"


def decode(encoded):
    raw = base64.b64decode(encoded, validate=True)
    if not raw.startswith(b"\xff\xd8\xff"):
        raise ValueError("JPEG required")
    image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if image is None or min(image.shape[:2]) < 32:
        raise ValueError("Invalid JPEG")
    return image


def detect(detector, image):
    height, width = image.shape[:2]
    detector.setInputSize((width, height))
    _, rows = detector.detect(image)
    if rows is None:
        return []
    return [row for row in rows if min(row[2:4]) >= 36 and row[-1] >= .76]


def mouth(image, row):
    height, width = image.shape[:2]
    x, y = (row[10:12] + row[12:14]) * .5
    w, h = row[2:4]
    span = np.clip(np.linalg.norm(row[10:12] - row[12:14]), .17 * w, .53 * w)
    if not (.01 * width < x < .99 * width and 0 < y < height):
        return None
    # On animated profiles YuNet's far mouth corner can land inside the cheek.
    # Search only a small neighborhood for a dark horizontal lip line. Reject
    # background edges by requiring lighter pixels both above and below.
    if span <= .27 * w:
        rx, ry = round(w * .18), round(h * .09)
        cx, cy = round(float(x)), round(float(y))
        if rx < cx < width - rx and ry < cy < height - ry:
            patch = image[cy-ry:cy+ry+1, cx-rx:cx+rx+1]
            gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY).astype(np.float32)
            k = max(2, round(h * .03))
            edge = np.minimum(gray[:-2*k], gray[2*k:]) - gray[k:-k]
            line = cv2.blur(np.clip(edge, 0, 75), (max(3, round(span * .55)), 1),
                            borderType=cv2.BORDER_CONSTANT)
            yy, xx = np.indices(line.shape)
            score = line - 5 * (((xx - rx) / rx) ** 2 + ((yy + k - ry) / ry) ** 2)
            j, i = np.unravel_index(score.argmax(), score.shape)
            if score[j, i] >= 15:
                x, y = cx + int(i) - rx, cy + int(j) - ry + k
    u, v = float(x / width), float(y / height)
    limit = min(.45, int(min(u, 1-u) * 2000) / 1000)
    if limit < .01:
        return None
    return {"x": u, "y": v, "width": min(limit, max(.01, float(span / width)))}


def appearance(lab, row):
    """Small patches anchored to the face, not to the background of a design sheet."""
    x, y, w, h = row[:4]
    height, width = lab.shape[:2]
    cx = x + w * .5
    # For profiles move torso sampling back towards the visible shoulder.
    body = cx - np.clip((row[8] - cx) * .65, -.28 * w, .28 * w)

    def patch(mx, my, dx, dy):
        x0, x1 = max(0, round(mx - dx*w)), min(width, round(mx + dx*w))
        y0, y1 = max(0, round(y + (my - dy)*h)), min(height, round(y + (my + dy)*h))
        if x1 <= x0 or y1 <= y0:
            return None
        return np.median(lab[y0:y1, x0:x1].reshape(-1, 3), axis=0)

    # Hair crown and sides, cheek, shoulders and chest. Compare both sides as
    # one region, allowing the pose or camera direction to change.
    def sides(mx, my):
        parts = [patch(mx + d*w, my, .17, .17) for d in (-.46, .46)]
        valid = [p for p in parts if p is not None]
        return np.mean(valid, axis=0) if valid else None

    return [patch(cx, -.07, .33, .14), sides(cx, .22), patch(cx, .62, .19, .1),
            sides(body, 1.47), patch(body, 1.79, .4, .24)]


def distance(a, b):
    # Referencing the local skin color partially cancels changes in illumination.
    weights = (.24, .12, .08, .30, .26)
    score = total = 0
    if a[2] is None or b[2] is None:
        return 1.
    for i, (p, q) in enumerate(zip(a, b)):
        if p is None or q is None:
            continue
        color = np.linalg.norm((p - q) / [175, 78, 78])
        relative = np.linalg.norm((p - a[2] - q + b[2]) / [175, 78, 78])
        score += weights[i] * (.45 * color + .55 * relative)
        total += weights[i]
    return float(score / total) if total >= .65 else 1.


def inspect_candidates(detector, image):
    """Find small distant faces too, but count each person once across scales."""
    height, width = image.shape[:2]
    rows, boxes, scores = [], [], []
    for scale in (1, 2):
        sample = image if scale == 1 else cv2.resize(image, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
        detector.setInputSize((width * scale, height * scale))
        _, found = detector.detect(sample)
        if found is None:
            continue
        for raw in found:
            if raw[-1] < .78 or not np.isfinite(raw).all():
                continue
            row = raw.astype(np.float64)
            row[:14] /= scale
            x, y, w, h = row[:4]
            left, top = max(0, x), max(0, y)
            fw, fh = min(width, x+w) - left, min(height, y+h) - top
            if min(fw, fh) < 18 or fw*fh < .7*w*h:
                continue
            rows.append(row)
            boxes.append([left, top, fw, fh])
            scores.append(float(row[-1]) + (.02 if scale == 2 and fw < 60 else 0))
    if not rows:
        return []
    keep = np.asarray(cv2.dnn.NMSBoxes(boxes, scores, .7, .35)).ravel()
    order = sorted(keep, key=lambda i: boxes[i][2] * boxes[i][3], reverse=True)[:12]
    return [(boxes[i], rows[i]) for i in order]


def face_pose(row):
    # Weak-perspective estimate using the nose tip relative to the eye and
    # lip lines. It is a framing cue, not a camera-calibrated head pose.
    left, right, nose, lip_l, lip_r = row[4:14].reshape(5, 2)
    eyes, lips = (left + right) / 2, (lip_l + lip_r) / 2
    span = np.linalg.norm(right - left)
    axis = (right - left) / max(span, 1e-6)
    down = np.array([-axis[1], axis[0]])
    offset = nose - (eyes * .46 + lips * .54)
    yaw = abs(math.degrees(math.atan2(offset @ axis, .34 * span)))
    # Profile detections can place the far eye on top of the near one.
    yaw = max(yaw, math.degrees(math.acos(min(1., span / (.32 * row[2])))))
    pitch = abs(math.degrees(math.atan2(offset @ down, .35 * max(1., (lips - eyes) @ down))))
    roll = abs(math.degrees(math.atan2(axis[1], axis[0])))
    return yaw, pitch, roll


def face_patch(gray, row, angles, contrast):
    # Compare only well resolved, near-frontal faces in this one frame.
    # Alignment removes changes in position and size. An inner oval excludes
    # uniforms, hats, hair and background, which often match throughout a crowd.
    if row[-1] < .80 or min(row[2:4]) < 20 or max(angles) > 32 or contrast < 12:
        return None
    left, right, _, lip_l, lip_r = row[4:14].reshape(5, 2)
    src = np.float32([left, right, (lip_l + lip_r) / 2])
    transform = cv2.getAffineTransform(src, np.float32([[9, 10], [23, 10], [16, 23]]))
    patch = cv2.warpAffine(gray, transform, (33, 33), borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
    patch = cv2.GaussianBlur(patch, (5, 5), .65)
    detail = patch - cv2.GaussianBlur(patch, (13, 13), 2.3)
    y, x = np.ogrid[-16:17, -16:17]
    oval = (x/13)**2 + (y/14)**2 < 1
    channels = []
    for plane in (patch, detail):
        interior = plane[oval]
        if interior.std() < 4:
            return None
        channels.append((interior - interior.mean()) / interior.std())
    return np.stack(channels)


def inspect_frame(detector, image):
    height, width = image.shape[:2]
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    faces, patches, similar = [], [], []
    for (x, y, w, h), row in inspect_candidates(detector, image):
        cx, cy = x + w / 2, y + h / 2
        # Measure in original pixels, not the upsampled image or a box of clothing.
        region = gray[int(y):int(y+h), int(x):int(x+w)]
        yy, xx = np.ogrid[:region.shape[0], :region.shape[1]]
        pixels = region[((xx/w - .5)/.39)**2 + ((yy/h - .52)/.4)**2 < 1]
        light, contrast = float(pixels.mean()), float(pixels.std())
        yaw, pitch, roll = angles = face_pose(row)
        face = dict(x=cx/width, y=cy/height, w=w/width, h=h/height, confidence=row[-1],
                    yaw=yaw, pitch=pitch, roll=roll, light=light, contrast=contrast)
        faces.append({key: round(float(value), 6) for key, value in face.items()})
        patch = face_patch(gray, row, angles, contrast)
        if patch is not None:
            for i, other in enumerate(patches):
                if other is None:
                    continue
                tone, detail = (patch * other).mean(axis=1)
                score = float(np.clip(.35*tone + .65*detail, 0, 1))
                similar.append(dict(a=i, b=len(patches), score=round(score, 5)))
        patches.append(patch)
    similar.sort(key=lambda pair: pair["score"], reverse=True)
    return dict(width=width, height=height, faces=faces, similar=similar)


def analyze(data):
    cv2.setNumThreads(2)
    cv2.ocl.setUseOpenCL(False)
    if MODEL.stat().st_size != 232589 or hashlib.sha256(MODEL.read_bytes()).hexdigest() != SHA256:
        raise ValueError("Check local YuNet installation")
    detector = cv2.FaceDetectorYN.create(str(MODEL), "", (320, 320), .70, .3, 5000,
                                        cv2.dnn.DNN_BACKEND_OPENCV, cv2.dnn.DNN_TARGET_CPU)
    image = decode(data["frame"])
    if data.get("inspectFrame") is True:
        return inspect_frame(detector, image)
    rows = sorted(detect(detector, image), key=lambda r: r[0] + .5*r[2])
    candidates = [(mouth(image, r), r) for r in rows]
    faces = [m for m, _ in candidates if m]
    lab = cv2.cvtColor(image, cv2.COLOR_BGR2Lab)
    looks = [appearance(lab, r) for m, r in candidates if m]
    distances = []
    for encoded in data["references"]:
        scores = []
        if faces:
            try:
                ref = decode(encoded)
                # Character sheets often include full-body views next to one large portrait.
                found = sorted(detect(detector, ref), key=lambda r: r[2]*r[3], reverse=True)
                if found:
                    design = appearance(cv2.cvtColor(ref, cv2.COLOR_BGR2Lab), found[0])
                    scores = [distance(look, design) for look in looks]
            except (cv2.error, ValueError):
                pass
        distances.append(scores)
    return {"faces": faces, "distances": distances}


if __name__ == "__main__":
    payload = json.loads(sys.stdin.buffer.read(28_000_000))
    print(json.dumps(analyze(payload), allow_nan=False))
