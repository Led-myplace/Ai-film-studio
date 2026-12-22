"""Brings a picture to life: Wan 2.2 makes a short clip in which the character really moves."""
import io
import math
from collections.abc import Callable
from pathlib import Path

import cv2
import httpx
import numpy as np
from PIL import Image

from . import config, models, pictures, services

FPS = 24
LONGEST = 121  # frames, about 5 seconds, which is what the model was trained on
SIZES = {
    'full': {'9:16': (704, 1280), '16:9': (1280, 704), '1:1': (960, 960)},
    'small': {'9:16': (480, 832), '16:9': (832, 480), '1:1': (640, 640)},
    'medium': {'9:16': (576, 1024), '16:9': (1024, 576), '1:1': (768, 768)},
}
AVOID = 'static, still picture, frozen, blurred details, subtitles, text, watermark, worst quality, low quality, deformed, disfigured, extra limbs, extra fingers, fused fingers, walking backwards'


def available() -> bool:
    return models.installed('motion')


def detail() -> str:
    """The clip size the installer chose for this graphics card."""
    return config.load().get('motion') or 'small'


def graph(picture: str, prompt: str, size: tuple[int, int], frames: int, seed: int, tile: int = 512) -> dict:
    n = lambda kind, **inputs: {'class_type': kind, 'inputs': inputs}  # noqa: E731
    return {
        '1': n('UNETLoader', unet_name='wan2.2_ti2v_5b_fp8.safetensors', weight_dtype='default'),
        '2': n('LoraLoaderModelOnly', model=['1', 0], lora_name='fastwan_5b.safetensors', strength_model=1.0),
        '3': n('ModelSamplingSD3', model=['2', 0], shift=5.0),
        '4': n('CLIPLoader', clip_name='umt5_xxl_int8.safetensors', type='wan'),
        '5': n('VAELoader', vae_name='wan2.2_vae.safetensors'),
        '6': n('CLIPTextEncode', clip=['4', 0], text=prompt),
        '7': n('CLIPTextEncode', clip=['4', 0], text=AVOID),
        '8': n('LoadImage', image=picture),
        '9': n('Wan22ImageToVideoLatent', vae=['5', 0], width=size[0], height=size[1], length=frames, batch_size=1, start_image=['8', 0]),
        '10': n('KSampler', model=['3', 0], positive=['6', 0], negative=['7', 0], latent_image=['9', 0], seed=seed, steps=4, cfg=1.0, sampler_name='uni_pc', scheduler='simple', denoise=1.0),
        '11': n('VAEDecodeTiled', samples=['10', 0], vae=['5', 0], tile_size=tile, overlap=64, temporal_size=4096, temporal_overlap=8),
        '12': n('CreateVideo', images=['11', 0], fps=float(FPS)),
        '13': {'class_type': 'SaveVideo', 'inputs': {'video': ['12', 0], 'filename_prefix': 'clip', 'format': 'mp4', 'format.codec': 'h264'}},
    }


def pieces(seconds: float) -> list[int]:
    """How many frames each clip needs. A long scene is made as several clips, each starting where the last one ended."""
    need = math.ceil(seconds * FPS) + 1
    n = max(1, math.ceil(need / LONGEST))
    return [min(LONGEST, 4 * math.ceil((need / n - 1) / 4) + 1)] * n


def upload(picture: Image.Image, name: str) -> str:
    services.start('comfy')
    b = io.BytesIO()
    picture.save(b, 'PNG')
    r = httpx.post(f'{services.COMFY_URL}/upload/image', files={'image': (name, b.getvalue(), 'image/png')}, data={'overwrite': 'true'}, timeout=60)
    r.raise_for_status()
    return r.json()['name']


def make(picture: Image.Image, prompt: str, aspect: str, seconds: float, seed: int, out: Path, tick: Callable[[], None] = lambda: None, limit: float = 7200, size: str | None = None) -> list[Path]:
    """Clips that together cover `seconds`. Finished clips are kept, so a second try does not repeat them."""
    if not available():
        raise services.NotInstalled('The motion model is not installed. Please run the installer again.')
    box, made = SIZES[size or detail()][aspect], []
    for i, frames in enumerate(pieces(seconds)):
        f = out.with_name(f'{out.name}-{i}.mp4')
        if not f.exists():
            if i:
                picture = Image.fromarray(read(made[-1])[-1][:, :, ::-1])
            start = upload(picture, 'promptreel-start.png')
            try:
                data = pictures.run(graph(start, prompt, box, frames, seed + i), tick, limit)
            except RuntimeError as e:
                if 'memory' not in str(e).lower() and 'allocat' not in str(e).lower():
                    raise
                # Turning the result into frames needs the most memory. ComfyUI still has the result, so only that part is repeated, in smaller tiles.
                data = pictures.run(graph(start, prompt, box, frames, seed + i, tile=256), tick, limit)
            f.with_suffix('.part').write_bytes(data)
            f.with_suffix('.part').replace(f)
            if len(read(f)) < frames - 4:
                f.unlink()
                raise RuntimeError('The moving clip came out too short.')
        made.append(f)
    return made


def read(f: Path) -> list[np.ndarray]:
    """All frames, BGR, with the colours of the picture the clip started from. The model makes everything after the first frame a little too strong."""
    v, out = cv2.VideoCapture(str(f)), []
    while True:
        ok, frame = v.read()
        if not ok:
            v.release()
            break
        out.append(frame)
    if len(out) < 8:
        return out
    # Frames 0 and 2 show the same moment, so any difference in brightness, contrast or tint between them is the model's.
    a, b = (cv2.GaussianBlur(x, (0, 0), 3).reshape(-1, 3).astype(np.float32) for x in (out[0], out[2]))
    gain = np.clip(a.std(0) / (b.std(0) + 1e-3), 0.7, 1.15)
    shift = np.clip(a.mean(0) - b.mean(0) * gain, -30, 30)
    table = np.clip(np.arange(256)[:, None] * gain + shift, 0, 255).astype(np.uint8)[:, None, :]
    return out[:1] + [cv2.LUT(x, table) for x in out[1:]]
