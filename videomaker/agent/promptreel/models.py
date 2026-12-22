"""The model list, with licences checked for business use, and a downloader that resumes and verifies."""
import hashlib
import shutil
import time
from collections.abc import Callable
from pathlib import Path

import httpx

from . import config

HF = 'https://huggingface.co'
KOKORO = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0'
COMFY = config.MODELS / 'comfy'

# size is in bytes when known, for the disk check. Files from Hugging Face are checked against the SHA-256 it publishes.
CATALOG: dict[str, dict] = {
    'voice': {
        'title': 'Kokoro 82M voices', 'licence': 'Apache 2.0', 'job': 'Narration', 'tiers': ['light', 'quality'], 'files': [
            {'url': f'{KOKORO}/kokoro-v1.0.onnx', 'to': config.MODELS / 'voice/kokoro-v1.0.onnx', 'size': 325532387, 'sha256': '7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5'},
            {'url': f'{KOKORO}/voices-v1.0.bin', 'to': config.MODELS / 'voice/voices-v1.0.bin', 'size': 28214398, 'sha256': 'bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d'}]},
    'writer': {
        'title': 'Qwen3 4B', 'licence': 'Apache 2.0', 'job': 'Scripts and scene descriptions', 'tiers': ['light', 'quality'], 'files': [
            {'url': f'{HF}/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf', 'to': config.MODELS / 'writer/Qwen3-4B-Q4_K_M.gguf', 'size': 2_500_000_000}]},
    'pictures-quality': {
        'title': 'Z-Image Turbo', 'licence': 'Apache 2.0', 'job': 'Pictures (graphics card with 8 GB or more)', 'tiers': ['quality'], 'files': [
            {'url': f'{HF}/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/diffusion_models/z_image_turbo_int8_convrot.safetensors', 'to': COMFY / 'diffusion_models/z_image_turbo_int8_convrot.safetensors', 'size': 6_201_001_296},
            {'url': f'{HF}/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/text_encoders/qwen_3_4b_fp8_mixed.safetensors', 'to': COMFY / 'text_encoders/qwen_3_4b_fp8_mixed.safetensors', 'size': 5_631_994_051},
            {'url': f'{HF}/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/vae/ae.safetensors', 'to': COMFY / 'vae/ae.safetensors', 'size': 335_000_000}]},
    'pictures-light': {
        'title': 'DreamShaper 8 with LCM', 'licence': 'CreativeML OpenRAIL-M (business use allowed, harmful uses forbidden)', 'job': 'Pictures (small graphics card, or none)', 'tiers': ['light'], 'files': [
            {'url': f'{HF}/Lykon/dreamshaper-8/resolve/main/unet/diffusion_pytorch_model.fp16.safetensors', 'to': COMFY / 'diffusion_models/dreamshaper8.safetensors', 'size': 1_719_000_000},
            {'url': f'{HF}/Lykon/dreamshaper-8/resolve/main/text_encoder/model.fp16.safetensors', 'to': COMFY / 'text_encoders/dreamshaper8.safetensors', 'size': 247_000_000},
            {'url': f'{HF}/Lykon/dreamshaper-8/resolve/main/vae/diffusion_pytorch_model.fp16.safetensors', 'to': COMFY / 'vae/dreamshaper8.safetensors', 'size': 168_000_000},
            {'url': f'{HF}/latent-consistency/lcm-lora-sdv1-5/resolve/main/pytorch_lora_weights.safetensors', 'to': COMFY / 'loras/lcm-lora-sdv1-5.safetensors', 'size': 135_000_000}]},
    'motion': {
        'title': 'Wan 2.2 5B with FastWan', 'licence': 'Apache 2.0', 'job': 'Moving characters (graphics card with 6 GB or more)', 'tiers': ['motion'], 'files': [
            {'url': f'{HF}/Kijai/WanVideo_comfy_fp8_scaled/resolve/main/TI2V/Wan2_2-TI2V-5B_fp8_e4m3fn_scaled_KJ.safetensors', 'to': COMFY / 'diffusion_models/wan2.2_ti2v_5b_fp8.safetensors', 'size': 5_280_000_000},
            {'url': f'{HF}/Kijai/WanVideo_comfy/resolve/main/FastWan/Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors', 'to': COMFY / 'loras/fastwan_5b.safetensors', 'size': 660_000_000},
            {'url': f'{HF}/Comfy-Org/Wan-2.2/resolve/main/split_files/text_encoders/umt5_xxl_int8_convrot.safetensors', 'to': COMFY / 'text_encoders/umt5_xxl_int8.safetensors', 'size': 5_690_000_000},
            {'url': f'{HF}/Comfy-Org/Wan-2.2/resolve/main/split_files/vae/wan2.2_vae.safetensors', 'to': COMFY / 'vae/wan2.2_vae.safetensors', 'size': 1_409_400_960}]},
}

Say = Callable[[str, float], None]


def wanted(tier: str) -> list[str]:
    return [k for k, m in CATALOG.items() if tier in m['tiers']]


def installed(name: str) -> bool:
    return all(Path(f['to']).is_file() for f in CATALOG[name]['files'])


def missing_bytes(names: list[str]) -> int:
    return sum(f['size'] for n in names for f in CATALOG[n]['files'] if not Path(f['to']).is_file())


def _pause(r: httpx.Response, attempt: int) -> float:
    said = r.headers.get('retry-after', '')
    return min(320.0, float(said) if said.isdigit() else 15 * 2 ** attempt)


def _patient_head(url: str) -> httpx.Response:
    for attempt in range(6):
        r = httpx.head(url, timeout=30)
        if r.status_code not in (429, 500, 502, 503, 504):
            break
        time.sleep(_pause(r, attempt))
    return r


def download(url: str, to: Path, sha256: str | None = None, say: Say = lambda *_: None, label: str = '') -> Path:
    """Downloads to a .part file, resuming after a break, and moves it into place only when it checks out."""
    to = Path(to)
    if to.is_file():
        return to
    to.parent.mkdir(parents=True, exist_ok=True)
    part, label = to.with_name(to.name + '.part'), label or to.name
    if sha256 is None and url.startswith(HF):
        r = _patient_head(url)
        while r.is_redirect and r.headers['location'].startswith('/'):  # a renamed model
            r = _patient_head(HF + r.headers['location'])
        # The answer that points to the file store carries the file's hash.
        tag = r.headers.get('x-linked-etag', '').strip('"')
        sha256 = tag if len(tag) == 64 else None
    for attempt in range(8):
        have = part.stat().st_size if part.exists() else 0
        try:
            with httpx.stream('GET', url, follow_redirects=True, timeout=60, headers={'range': f'bytes={have}-'} if have else {}) as r:
                if r.status_code == 416:
                    break  # already complete
                r.raise_for_status()
                if have and r.status_code != 206:
                    have = 0
                total, last = have + int(r.headers.get('content-length', 0)), 0.0
                with part.open('ab' if have else 'wb') as f:
                    for block in r.iter_raw():
                        f.write(block)
                        have += len(block)
                        if time.monotonic() - last > 0.5:
                            last = time.monotonic()
                            say(label, have / total if total else 0)
            if total and have < total:
                raise httpx.ReadError('the download stopped early')
            break
        except httpx.HTTPStatusError as e:
            if attempt == 7 or e.response.status_code not in (408, 429, 500, 502, 503, 504):
                raise
            time.sleep(_pause(e.response, attempt))  # downloads without an account are rate limited
        except (httpx.HTTPError, OSError) as e:
            if attempt == 7 or (isinstance(e, OSError) and e.errno == 28):
                raise
            time.sleep(2 ** attempt)
    if sha256:
        h = hashlib.sha256()
        with part.open('rb') as f:
            while b := f.read(1 << 22):
                h.update(b)
        if h.hexdigest() != sha256:
            part.unlink()
            raise RuntimeError(f'{label} did not match its published fingerprint and was deleted. Please run the installer again.')
    part.replace(to)
    say(label, 1.0)
    return to


def install(name: str, say: Say = lambda *_: None) -> None:
    for f in CATALOG[name]['files']:
        need = f['size'] - (Path(str(f['to']) + '.part').stat().st_size if Path(str(f['to']) + '.part').exists() else 0)
        config.MODELS.mkdir(parents=True, exist_ok=True)
        if not Path(f['to']).is_file() and shutil.disk_usage(config.MODELS).free < need + 2 * 1024 ** 3:
            raise RuntimeError(f"Not enough disk space for {CATALOG[name]['title']}: it needs {need / 1e9:.1f} GB plus 2 GB spare.")
        download(f['url'], f['to'], f.get('sha256'), say, CATALOG[name]['title'])


def remove(name: str) -> None:
    for f in CATALOG[name]['files']:
        Path(f['to']).unlink(missing_ok=True)
