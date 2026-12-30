"""Starts the two model servers (ComfyUI for pictures, Ollama for writing) on this computer only, and stops them."""
import os
import subprocess
import time
from pathlib import Path

import httpx
import psutil

from . import config, hardware

COMFY_URL, OLLAMA_URL = 'http://127.0.0.1:18188', 'http://127.0.0.1:18134'
_running: dict[str, subprocess.Popen] = {}
_adopted: set[str] = set()


class NotInstalled(RuntimeError):
    pass


def comfy_command() -> list[str]:
    """The portable Windows build carries its own Python; elsewhere config.json names both."""
    c = config.load()
    root = config.APPS / 'ComfyUI_windows_portable'
    python = Path(c.get('comfyPython') or root / 'python_embeded' / 'python.exe')
    main = Path(c.get('comfyMain') or root / 'ComfyUI' / 'main.py')
    if not python.exists() or not main.exists():
        raise NotInstalled('The picture maker (ComfyUI) is not installed. Please run the installer again.')
    gpu = hardware.look()['gpu']
    args = [str(python), '-s', str(main), '--listen', '127.0.0.1', '--port', '18188', '--disable-auto-launch', '--disable-api-nodes', '--disable-all-custom-nodes',
            '--extra-model-paths-config', str(write_model_paths()), '--output-directory', str(config.WORK / 'comfy'), '--temp-directory', str(config.WORK)]
    if config.WINDOWS and not c.get('comfyMain'):
        args.append('--windows-standalone-build')
    if not hardware.usable_gpu(gpu):
        args.append('--cpu')
    elif gpu['vramGb'] < 6:
        args.append('--lowvram')
    return args


def write_model_paths() -> Path:
    base, f = (config.MODELS / 'comfy').as_posix(), config.HOME / 'model_paths.yaml'
    f.write_text(f'promptreel:\n    base_path: "{base}"\n' + ''.join(f'    {d}: {d}\n' for d in ('checkpoints', 'loras', 'vae', 'text_encoders', 'diffusion_models')), 'utf-8')
    return f


def ollama_command() -> list[str]:
    exe = Path(config.load().get('ollama') or config.APPS / 'ollama' / ('ollama.exe' if config.WINDOWS else 'bin/ollama'))
    if not exe.exists():
        raise NotInstalled('The script writer (Ollama) is not installed. Please run the installer again.')
    return [str(exe), 'serve']


def up(url: str) -> bool:
    try:
        return httpx.get(url, timeout=3).status_code < 500
    except httpx.HTTPError:
        return False


def start(name: str, wait: float = 240) -> None:
    probe = f'{COMFY_URL}/system_stats' if name == 'comfy' else f'{OLLAMA_URL}/api/version'
    if up(probe):
        if name == 'comfy' and name not in _running and not _adopted:
            # Left over from a run that was closed in the middle: it may still be working for nobody.
            _adopted.add(name)
            httpx.post(f'{COMFY_URL}/queue', json={'clear': True}, timeout=30)
            httpx.post(f'{COMFY_URL}/interrupt', timeout=30)
        return
    command = comfy_command() if name == 'comfy' else ollama_command()
    env = {**os.environ, 'OLLAMA_HOST': '127.0.0.1:18134', 'OLLAMA_MODELS': str(config.MODELS / 'ollama'), 'OLLAMA_NO_CLOUD': '1', 'HF_HUB_OFFLINE': '1', 'PYTHONIOENCODING': 'utf-8'}
    config.make_folders()
    log = (config.LOGS / f'{name}.log').open('ab')
    _running[name] = p = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=env, creationflags=0x08000000 if config.WINDOWS else 0)
    end = time.monotonic() + wait
    while time.monotonic() < end:
        if up(probe):
            return
        if p.poll() is not None:
            tail = (config.LOGS / f'{name}.log').read_text('utf-8', 'replace')[-600:]
            raise RuntimeError(f'{name} stopped while starting. Its last lines were:\n{tail}')
        time.sleep(1)
    stop(name)
    raise RuntimeError(f'{name} did not start within {int(wait)} seconds.')


def stop(name: str) -> None:
    p = _running.pop(name, None)
    if p and p.poll() is None:
        children = psutil.Process(p.pid).children(recursive=True)
        p.terminate()
        for c in children:  # Windows leaves a program's helpers running, and they would keep the memory
            try:
                c.terminate()
            except psutil.NoSuchProcess:
                pass
        try:
            p.wait(15)
        except subprocess.TimeoutExpired:
            p.kill()


def stop_all() -> None:
    for n in list(_running):
        stop(n)
