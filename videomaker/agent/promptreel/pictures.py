"""Makes the pictures with ComfyUI on this computer."""
import io
import time
import uuid
from collections.abc import Callable

import httpx
from PIL import Image

from . import config, models, services
from .writer import NOBODY

SIZES = {
    'quality': {'9:16': (864, 1536), '16:9': (1536, 864), '1:1': (1152, 1152)},
    'start': {'9:16': (576, 1024), '16:9': (1024, 576), '1:1': (768, 768)},  # quality model, first frame of a small moving clip
    'light': {'9:16': (512, 896), '16:9': (896, 512), '1:1': (640, 640)},
}
NEGATIVE = 'text, letters, watermark, logo, signature, frame, border, blurry, low quality, deformed, extra limbs, extra fingers, nude, nsfw'


def available() -> str | None:
    first = config.load().get('tier', 'quality')
    return next((t for t in (first, 'quality', 'light') if models.installed(f'pictures-{t}')), None)


def graph(tier: str, prompt: str, size: tuple[int, int], seed: int) -> dict:
    w, h = size
    n = lambda kind, **inputs: {'class_type': kind, 'inputs': inputs}  # noqa: E731
    if tier == 'quality':
        return {
            '1': n('UNETLoader', unet_name='z_image_turbo_int8_convrot.safetensors', weight_dtype='default'),
            '2': n('CLIPLoader', clip_name='qwen_3_4b_fp8_mixed.safetensors', type='lumina2'),
            '3': n('VAELoader', vae_name='ae.safetensors'),
            '4': n('ModelSamplingAuraFlow', model=['1', 0], shift=3.0),
            '5': n('CLIPTextEncode', clip=['2', 0], text=prompt),
            '6': n('ConditioningZeroOut', conditioning=['5', 0]),
            '7': n('EmptySD3LatentImage', width=w, height=h, batch_size=1),
            '8': n('KSampler', model=['4', 0], positive=['5', 0], negative=['6', 0], latent_image=['7', 0], seed=seed, steps=8, cfg=1.0, sampler_name='res_multistep', scheduler='simple', denoise=1.0),
            '9': n('VAEDecode', samples=['8', 0], vae=['3', 0]),
            '10': n('PreviewImage', images=['9', 0]),
        }
    # This older model reads "no people" as "people", so the wish goes into the list of unwanted things.
    unwanted = 'person, people, woman, man, girl, boy, face, ' + NEGATIVE if NOBODY in prompt else NEGATIVE
    return {
        '1': n('UNETLoader', unet_name='dreamshaper8.safetensors', weight_dtype='default'),
        '0': n('CLIPLoader', clip_name='dreamshaper8.safetensors', type='stable_diffusion'),
        '10': n('VAELoader', vae_name='dreamshaper8.safetensors'),
        '2': n('LoraLoaderModelOnly', model=['1', 0], lora_name='lcm-lora-sdv1-5.safetensors', strength_model=1.0),
        '3': n('ModelSamplingDiscrete', model=['2', 0], sampling='lcm', zsnr=False),
        '4': n('CLIPTextEncode', clip=['0', 0], text=prompt.replace(NOBODY, '')),
        '5': n('CLIPTextEncode', clip=['0', 0], text=unwanted),
        '6': n('EmptyLatentImage', width=w, height=h, batch_size=1),
        '7': n('KSampler', model=['3', 0], positive=['4', 0], negative=['5', 0], latent_image=['6', 0], seed=seed, steps=7, cfg=1.8 if NOBODY in prompt else 1.6, sampler_name='lcm', scheduler='sgm_uniform', denoise=1.0),
        '8': n('VAEDecode', samples=['7', 0], vae=['10', 0]),
        '9': n('PreviewImage', images=['8', 0]),
    }


def run(work: dict, tick: Callable[[], None], limit: float) -> bytes:
    """Has ComfyUI do one piece of work and returns the file it made. `tick` runs while waiting, so the website keeps hearing from us and a cancel is noticed."""
    services.start('comfy')
    with httpx.Client(base_url=services.COMFY_URL, timeout=60) as c:
        r = c.post('/prompt', json={'prompt': work, 'client_id': uuid.uuid4().hex})
        if r.status_code != 200:
            raise RuntimeError(f'ComfyUI refused the job: {r.text[:400]}')
        pid, end = r.json()['prompt_id'], time.monotonic() + limit
        try:
            while True:
                job = c.get(f'/history/{pid}').json().get(pid)
                if job:
                    break
                if time.monotonic() > end:
                    raise RuntimeError('One step took too long.')
                tick()
                time.sleep(0.5)
        except BaseException:
            c.post('/queue', json={'delete': [pid]})
            c.post('/interrupt')
            raise
        if job['status']['status_str'] != 'success':
            why = next((m[1].get('exception_message', '') for m in job['status']['messages'] if m[0] == 'execution_error'), 'unknown error')
            raise RuntimeError(f'ComfyUI could not finish: {why[:300]}')
        made = next(i for o in job['outputs'].values() for i in o.get('images', []))
        data = c.get('/view', params={'filename': made['filename'], 'subfolder': made['subfolder'], 'type': made['type']}).content
        c.post('/history', json={'delete': [pid]})
    return data


def make(prompt: str, aspect: str, seed: int, tick: Callable[[], None] = lambda: None, limit: float = 1200, start: bool = False) -> Image.Image:
    tier = available()
    if not tier:
        raise services.NotInstalled('No picture model is installed. Please run the installer again.')
    picture = Image.open(io.BytesIO(run(graph(tier, prompt, SIZES['start' if start and tier == 'quality' else tier][aspect], seed), tick, limit))).convert('RGB')
    lo, hi = zip(*picture.getextrema(), strict=True)
    if max(hi) - min(lo) < 12:
        raise RuntimeError('The picture came out blank.')
    return picture
