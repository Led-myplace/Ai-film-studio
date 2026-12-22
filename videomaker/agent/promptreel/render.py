"""Turns pictures, narration and captions into the finished MP4."""
import functools
import math
import re
import subprocess
import wave
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import cv2
import imageio_ffmpeg
import numpy as np
from PIL import Image, ImageDraw, ImageFont

FPS, CLIP_FPS, CROSS = 30, 24, 0.35
FONTS = Path(__file__).parent / 'fonts'
OUT = {'720p': {'9:16': (720, 1280), '16:9': (1280, 720), '1:1': (720, 720)}, '1080p': {'9:16': (1080, 1920), '16:9': (1920, 1080), '1:1': (1080, 1080)}}
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()


@dataclass
class Shot:
    image: np.ndarray  # BGR
    start: float
    end: float
    words: list[tuple[str, float, float]]  # in film time
    index: int
    clips: tuple[Path, ...] = ()  # moving clips that replace the camera moves


# ---------- Camera ----------

# (zoom, x, y) at the start and the end; x and y run from -1 to 1 across the spare picture.
MOVES = [((1.02, 0, 0), (1.17, 0, -0.35)), ((1.16, -0.8, 0), (1.12, 0.8, 0)), ((1.2, 0, -0.3), (1.03, 0, 0)), ((1.14, 0.8, 0.2), (1.14, -0.8, -0.2)), ((1.05, 0, 0.5), (1.2, 0, -0.5)), ((1.12, 0, -0.9), (1.12, 0, 0.6))]


def camera(shot: Shot, t: float) -> tuple[float, float, float]:
    """A long shot is split in two framings, so the picture changes about every four seconds."""
    d, k = shot.end - shot.start, shot.index
    u = (t - shot.start) / d
    if d > 6.5:
        half = u >= 0.5
        u, k = (u - 0.5) * 2 if half else u * 2, k * 2 + half
        boost = 0.16 if half else 0
    else:
        boost, k = 0, k * 2
    a, b = MOVES[k % len(MOVES)]
    u = min(1, max(0, u))
    u = 0.75 * u + 0.25 * u * u * (3 - 2 * u)
    z, x, y = (p + (q - p) * u for p, q in zip(a, b, strict=True))
    return z + boost, x, y


@functools.lru_cache(maxsize=2)  # the shot on screen, and the one it fades from
def moving(clips: tuple[Path, ...]) -> list[np.ndarray]:
    from . import motion
    out: list[np.ndarray] = []
    for f in clips:
        out += motion.read(f)[1 if out else 0:]  # each clip starts with the last frame of the one before
    return out


def frame_of(shot: Shot, t: float, size: tuple[int, int]) -> np.ndarray:
    w, h = size
    if shot.clips:
        frames = moving(shot.clips)
        img = frames[min(len(frames) - 1, max(0, round((t - shot.start) * CLIP_FPS)))]
        s = max(w / img.shape[1], h / img.shape[0])
        m = np.array([[s, 0, (w - img.shape[1] * s) / 2], [0, s, (h - img.shape[0] * s) / 2]], np.float64)
        img = cv2.warpAffine(img, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        return cv2.addWeighted(img, 1.3, cv2.GaussianBlur(img, (0, 0), 1.4), -0.3, 0)
    ih, iw = shot.image.shape[:2]
    z, x, y = camera(shot, t)
    s = max(w / iw, h / ih) * z
    cx, cy = iw / 2 + x * (iw - w / s) / 2, ih / 2 + y * (ih - h / s) / 2
    m = np.array([[s, 0, w / 2 - cx * s], [0, s, h / 2 - cy * s]], np.float64)
    return cv2.warpAffine(shot.image, m, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def prepare(picture: Image.Image, size: tuple[int, int]) -> np.ndarray:
    """Enlarges once, sharply, so that the camera only ever scales by a little."""
    w, h = size
    s = max(w / picture.width, h / picture.height) * 1.2
    if s > 1:
        picture = picture.resize((round(picture.width * s), round(picture.height * s)), Image.Resampling.LANCZOS)
    img = np.asarray(picture)[:, :, ::-1]
    soft = cv2.GaussianBlur(img, (0, 0), 1.6)
    return cv2.addWeighted(img, 1.35, soft, -0.35, 0)


# ---------- Captions ----------

@functools.cache
def font(name: str, px: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONTS / f'Inter-{name}.otf'), px)


def phrases(words: list[tuple[str, float, float]], most: int, chars: int) -> list[list[tuple[str, float, float]]]:
    out, cur = [], []
    for w in words:
        if cur and (len(cur) >= most or sum(len(x[0]) + 1 for x in cur) + len(w[0]) > chars or w[1] - cur[-1][2] > 0.6):
            out.append(cur)
            cur = []
        cur.append(w)
        if re.search(r'[.!?…]["”’)]*$', w[0]) or (w[0][-1] in ',;:—' and len(cur) >= 2):
            out.append(cur)
            cur = []
    return out + ([cur] if cur else [])


@functools.lru_cache(maxsize=64)
def caption(texts: tuple[str, ...], lit: int, style: str, size: tuple[int, int]) -> tuple[np.ndarray, np.ndarray, int, int]:
    """A drawn caption (premultiplied BGR, and 1 minus alpha), and where it goes."""
    w, h = size
    bold = style == 'bold'
    px = round(min(w, h) * (0.088 if bold else 0.046))
    f = font('ExtraBold' if bold else 'SemiBold', px)
    show = [re.sub(r'^["“‘(]+|[.,;:!?…"”’)—]+$', '', t).upper() or t for t in texts] if bold else list(texts)
    space, limit = f.getlength(' ') * (1.15 if bold else 1), w * 0.86
    while bold and max(f.getlength(t) for t in show) > limit:
        px = round(px * 0.9)
        f = font('ExtraBold', px)
    lines, x = [[]], 0.0
    for i, t in enumerate(show):
        n = f.getlength(t)
        if x and x + n > limit:
            lines.append([])
            x = 0
        lines[-1].append((i, t, n))
        x += n + space
    lh, stroke, pad = round(px * 1.18), round(px * (0.13 if bold else 0.09)), round(px * 0.5)
    img = Image.new('RGBA', (w, lh * len(lines) + pad * 2))
    d = ImageDraw.Draw(img)
    for pas in (0, 1):  # every outline first, so no outline covers a letter
        for r, line in enumerate(lines):
            x = (w - sum(n for *_, n in line) - space * (len(line) - 1)) / 2
            for i, t, n in line:
                fill = (0, 0, 0, 255) if pas == 0 else (255, 214, 10, 255) if bold and i == lit else (255, 255, 255, 255)
                d.text((x, pad + r * lh), t, font=f, fill=fill, stroke_width=stroke if pas == 0 else 0, stroke_fill=(0, 0, 0, 255))
                x += n + space
    a = np.asarray(img).astype(np.float32)
    alpha = a[:, :, 3:] / 255
    y = round(h * (0.70 if h > w else 0.80 if bold else 0.84)) - img.height // 2
    return a[:, :, 2::-1] * alpha, 1 - alpha, max(0, min(h - img.height, y)), img.height


def draw_caption(img: np.ndarray, groups: list, t: float, style: str, size: tuple[int, int]) -> None:
    for n, g in enumerate(groups):
        until = groups[n + 1][0][1] if n + 1 < len(groups) and groups[n + 1][0][1] - g[-1][2] < 0.5 else g[-1][2] + 0.25
        if g[0][1] - 0.05 <= t < until - 0.05:
            lit = max((i for i, x in enumerate(g) if x[1] - 0.04 <= t), default=0) if style == 'bold' else 0
            rgb, keep, y, h = caption(tuple(x[0] for x in g), lit, style, size)
            part = img[y:y + h]
            part[:] = (part * keep + rgb).astype(np.uint8)
            return


# ---------- Film ----------

def write_wav(path: Path, audio: np.ndarray, rate: int) -> None:
    with wave.open(str(path), 'wb') as f:
        f.setnchannels(audio.shape[1])
        f.setsampwidth(2)
        f.setframerate(rate)
        f.writeframes((np.clip(audio, -1, 1) * 32767).astype('<i2').tobytes())


def film(shots: list[Shot], audio: Path, out: Path, size: tuple[int, int], style: str, tick: Callable[[float], None] = lambda _: None) -> None:
    w, h = size
    fps = CLIP_FPS if any(s.clips for s in shots) else FPS  # moving clips are shown frame for frame
    total = math.ceil(shots[-1].end * fps)
    groups = [phrases(s.words, 3 if style == 'bold' else 9, 18 if h > w else 26 if style == 'bold' else 44) for s in shots]
    tmp = out.with_suffix('.part.mp4')
    p = subprocess.Popen([
        FFMPEG, '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{w}x{h}', '-r', str(fps), '-i', '-', '-i', str(audio),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-maxrate', '6M' if min(w, h) <= 720 else '10M', '-bufsize', '12M', '-pix_fmt', 'yuv420p', '-g', str(fps * 2),
        '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-vf', 'scale=out_color_matrix=bt709:out_range=tv',
        '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-t', f'{total / fps:.3f}', str(tmp),
    ], stdin=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=0x08000000 if __import__('sys').platform == 'win32' else 0)
    try:
        k = 0
        for i in range(total):
            t = i / fps
            while k + 1 < len(shots) and t >= shots[k + 1].start:
                k += 1
            img = frame_of(shots[k], t, size)
            into = t - shots[k].start
            if k and into < CROSS:
                u = into / CROSS
                img = cv2.addWeighted(img, u, frame_of(shots[k - 1], t, size), 1 - u, 0)
            edge = min(1.0, (t + 1 / fps) / 0.25, max(0.0, (shots[-1].end - t) / 0.5))
            if edge < 1:
                img = cv2.convertScaleAbs(img, alpha=edge)
            if style != 'none':
                for g in (k, k - 1):  # the last words of the shot before may still be on screen
                    if g >= 0:
                        draw_caption(img, groups[g], t, style, size)
            p.stdin.write(img.tobytes())
            if i % 15 == 0:
                tick(i / total)
        p.stdin.close()
        err = p.stderr.read().decode('utf-8', 'replace')
        if p.wait():
            raise RuntimeError(f'FFmpeg could not finish the video: {err[-400:]}')
    except BrokenPipeError:
        raise RuntimeError(f'FFmpeg stopped: {p.stderr.read().decode("utf-8", "replace")[-400:]}') from None
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
    tmp.replace(out)


def inspect(path: Path) -> dict:
    """Measures the finished file, and decodes all of it, so that a broken video is never delivered."""
    r = subprocess.run([FFMPEG, '-hide_banner', '-i', str(path), '-f', 'null', '-'], capture_output=True, text=True, encoding='utf-8', errors='replace')
    d, v = re.search(r'Duration: (\d+):(\d+):([\d.]+)', r.stderr), re.search(r'Video: (\w+).*?, (\d{3,4})x(\d{3,4})', r.stderr)
    if r.returncode or not d or not v or 'Audio:' not in r.stderr:
        raise RuntimeError('The finished video did not pass its check.')
    return {'seconds': round(int(d[1]) * 3600 + int(d[2]) * 60 + float(d[3]), 1), 'codec': v[1], 'width': int(v[2]), 'height': int(v[3])}
