"""Motion-sensitive flicker reduction for single shots, in native YUV.

First estimate the coherent exposure changes of matching pixels. Then filter the
remaining, local fluctuations only where adjacent frames agree. Never interpolate
through a scene cut. Both passes stream the source, including for longer shots.
"""
from collections import deque
from fractions import Fraction
from pathlib import Path

import av
import numpy as np
from scipy.ndimage import gaussian_filter1d

_FORMATS = {"format_whitelist": "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm"}


def _read(source, w, h, fps):
    for index, frame in enumerate(source.decode(video=0)):
        if index >= round(fps * 60.1) or (frame.width, frame.height) != (w, h):
            raise ValueError("只支持分辨率固定且不超过 60 秒的镜头。")
        if frame.format.is_rgb:
            frame = frame.reformat(format="yuv420p", dst_colorspace="ITU709")
        yield frame.to_ndarray(format="yuv420p")


def _transition(before, after):
    # Robust linear fit to corresponding screen locations. Moving edges and
    # independent flickering objects are outliers, not changes in camera gain.
    change = after - before
    if np.mean(np.abs(change)) > 27 or np.median(np.abs(change)) > 18:
        return None
    x = before - 112
    weight = 1 / (1 + (change / 20) ** 4)
    for scale in (6, 3, 2):
        mass = weight.sum() + 1e-6
        xm = (x * weight).sum() / mass
        ym = (change * weight).sum() / mass
        dx = x - xm
        gain = (weight * dx * (change - ym)).sum() / ((weight * dx ** 2).sum() + mass * 30)
        gain = np.clip(gain, -.19, .19)
        bias = np.clip(ym - gain * xm, -14, 14)
        err = change - (gain * x + bias)
        weight = 1 / (1 + (err / scale) ** 2)
    if weight.mean() < .20:
        return None
    return 1 + float(gain), float(bias)


def _curves(source, w, h, fps):
    # Integrate small pairwise corrections only within a shot. The difference
    # from a smoothed curve preserves gradual lighting changes and fades.
    previous = None
    cuts = []
    changes = []
    step = max(1, round((w * h / 45000) ** .5))
    for i, data in enumerate(_read(source, w, h, fps)):
        y = data[:h:step, ::step].astype(np.float32)
        trans = _transition(previous, y) if previous is not None else None
        previous = y
        if trans is None:
            cuts.append(i)
            changes.append((0., 0.))
        else:
            gain, bias = trans
            a, b = changes[-1]
            changes.append((a + np.log(gain), b * gain + bias))
    if not changes:
        raise ValueError("镜头没有可解码的画面。")
    cuts.append(len(changes))
    curves = np.empty((len(changes), 2))
    for start, end in zip(cuts, cuts[1:]):
        if end == start:
            continue
        path = np.asarray(changes[start:end])
        target = gaussian_filter1d(path, max(1.5, float(fps) * .45), axis=0, mode="reflect")
        scale = np.clip(np.exp(target[:, 0] - path[:, 0]), .83, 1.19)
        curves[start:end, 0] = scale
        curves[start:end, 1] = np.clip(target[:, 1] - scale * path[:, 1], -15, 15)
    return curves, set(cuts)


def _local(window, center):
    # Range weights act as motion gates. Require agreement along the temporal
    # path as well, so a detail disappearing and reappearing is not duplicated.
    current = window[center]
    total = current.copy()
    mass = np.ones_like(current)
    for direction in (-1, 1):
        last = current
        gate = np.ones_like(current)
        i = center + direction
        while 0 <= i < len(window):
            sample = window[i]
            step = np.square(sample - last)
            np.square(step, out=step)
            step *= -1 / 16 ** 4
            step += 1
            np.maximum(step, 0, out=step)
            np.minimum(gate, step, out=gate)
            delta = np.square(sample - current)
            np.square(delta, out=delta)
            delta *= 1 / 10 ** 4
            delta += 1
            weight = np.divide(gate, delta, out=delta)
            total += sample * weight
            mass += weight
            i += direction
            last = sample
    return np.clip(np.rint(total / mass), 0, 255).astype(np.uint8)


def _stabilized(source, w, h, fps, curves, cuts):
    radius = min(10, max(2, round(float(fps) * .55)))
    window = deque()
    center = 0
    count = 0

    def drain():
        nonlocal center
        while center < len(window):
            yield _local(window, center)
            center += 1
        window.clear()
        center = 0

    for i, data in enumerate(_read(source, w, h, fps)):
        if i in cuts:
            yield from drain()
        a, b = curves[i]
        plane = data.astype(np.float32)
        plane[:h] = (plane[:h] - 112) * np.float32(a) + np.float32(b + 112)
        window.append(plane)
        count += 1
        if len(window) - center > radius:
            yield _local(window, center)
            center += 1
            if center > radius:
                window.popleft()
                center -= 1
    yield from drain()
    if count != len(curves):
        raise ValueError("镜头帧数发生变化。")


def stabilize_video(input_path: Path, output_path: Path, *, lossless=False):
    """Produce a silent intermediate. The caller remuxes original audio."""
    if output_path.exists():
        raise FileExistsError(output_path)
    with av.open(str(input_path), options=_FORMATS) as source:
        src = source.streams.video[0]
        w, h = src.width, src.height
        rate = src.average_rate or src.guessed_rate
        fps = Fraction(rate.numerator, rate.denominator).limit_denominator(100000)
        space = src.codec_context.colorspace
        color_range = src.codec_context.color_range
        if src.codec_context.format and src.codec_context.format.is_rgb:
            space, color_range = 1, 1  # KEEP supplies full-range RGB. _read converts it to limited BT.709.
        curves, cuts = _curves(source, w, h, fps)
    with av.open(str(input_path), options=_FORMATS) as source, av.open(
        str(output_path), "w", options={} if lossless else {"movflags": "+faststart"}
    ) as target:
        stream = target.add_stream("ffv1" if lossless else "libx264", rate=fps)
        stream.width, stream.height = w, h
        stream.pix_fmt = "yuv420p"
        stream.codec_context.colorspace = space
        stream.codec_context.color_range = color_range
        if not lossless:
            stream.options = {"crf": "13", "preset": "fast", "threads": "4"}
        for i, pixels in enumerate(_stabilized(source, w, h, fps, curves, cuts)):
            frame = av.VideoFrame.from_ndarray(pixels, format="yuv420p")
            frame.pts = i
            for packet in stream.encode(frame):
                target.mux(packet)
        for packet in stream.encode():
            target.mux(packet)
