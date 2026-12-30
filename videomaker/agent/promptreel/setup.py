"""The installer. Safe to run again: it keeps what is already done and carries on from where it stopped."""
import platform
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

import httpx

from . import config, hardware, models, services

GH = 'https://github.com'
COMFY = f'{GH}/Comfy-Org/ComfyUI/releases/latest/download'
OLLAMA = f'{GH}/ollama/ollama/releases/latest/download'


def line(text: str = '') -> None:
    print(text, flush=True)


def progress(name: str, u: float) -> None:
    if sys.stdout.isatty():
        n = int(u * 30)
        print(f"\r  {name[:44]:44} [{'#' * n}{'.' * (30 - n)}] {u * 100:3.0f}%", end='\n' if u >= 1 else '', flush=True)
    elif u >= 1:
        line(f'  {name}: done')


def yes(question: str, default: bool = True) -> bool:
    answer = input(f"{question} [{'Y/n' if default else 'y/N'}] ").strip().lower()
    return answer in ('y', 'yes') or (default and not answer)


def app_files(hw: dict) -> list[tuple[str, str, int]]:
    """(what, url, bytes on disk) for the two programs that run the models. Windows only."""
    gpu, out = hw['gpu'], []
    kind = 'amd' if hardware.usable_gpu(gpu) and gpu['maker'] == 'amd' else 'nvidia_cu126' if hardware.old_nvidia(gpu) else 'nvidia'
    if not (config.APPS / 'ComfyUI_windows_portable').exists():
        out.append(('ComfyUI', f'{COMFY}/ComfyUI_windows_portable_{kind}.7z', 9_000_000_000))
    if not (config.APPS / 'ollama').exists():
        out.append(('Ollama', f'{OLLAMA}/ollama-windows-amd64.zip', 7_000_000_000))
        if kind == 'amd':
            out.append(('Ollama for AMD', f'{OLLAMA}/ollama-windows-amd64-rocm.zip', 2_000_000_000))
    return out


def install_apps(todo: list[tuple[str, str, int]]) -> None:
    down = config.HOME / 'downloads'
    for what, url, _ in todo:
        f = models.download(url, down / url.rsplit('/', 1)[1], say=progress, label=what)
        line(f'  Unpacking {what}. This takes a few minutes.')
        # Unpack beside the target and rename, so that a stopped installer never leaves half a program behind.
        fresh = config.APPS / f'new-{f.stem}'
        shutil.rmtree(fresh, ignore_errors=True)
        fresh.mkdir(parents=True)
        if f.suffix == '.7z':
            seven = models.download(f'{GH}/ip7z/7zip/releases/latest/download/7zr.exe', config.APPS / '7zr.exe', label='7-Zip', say=progress)
            r = subprocess.run([str(seven), 'x', '-y', '-bso0', '-bsp0', f'-o{fresh}', str(f)], check=False)
            if r.returncode:
                f.unlink()
                raise RuntimeError(f'{what} could not be unpacked. Please run the installer again.')
            (fresh / 'ComfyUI_windows_portable').replace(config.APPS / 'ComfyUI_windows_portable')
            shutil.rmtree(fresh)
        else:
            try:
                with zipfile.ZipFile(f) as z:
                    z.extractall(fresh)  # zipfile keeps every member inside the folder
            except zipfile.BadZipFile:
                f.unlink()
                raise RuntimeError(f'{what} arrived damaged. Please run the installer again.') from None
            shutil.copytree(fresh, config.APPS / 'ollama', dirs_exist_ok=True)
            shutil.rmtree(fresh)
        f.unlink()


def describe(hw: dict) -> None:
    g = hw['gpu']
    line(f"  System:         {hw['os']}, {hw['cores']} cores")
    line(f"  Graphics card:  {g['name'] + ', ' + str(g['vramGb']) + ' GB' if g else 'none found'}")
    line(f"  Memory:         {hw['ramGb']} GB")
    line(f"  Free disk:      {hw['diskFreeGb']} GB")


def main(local: bool = False) -> None:
    """local: install and check everything except the website, without asking anything."""
    if not config.WINDOWS and not config.load().get('comfyMain'):
        raise SystemExit('The installer supports Windows. On Linux, install ComfyUI and Ollama yourself and name them in config.json (see README).')
    if config.WINDOWS and platform.machine().lower() not in ('amd64', 'x86_64'):
        raise SystemExit('This installer needs a normal 64-bit Intel or AMD computer.')
    config.make_folders()
    line('\nStep 1 of 4: looking at this computer')
    hw = hardware.look()
    describe(hw)
    if hw['ramGb'] < 7.5:
        raise SystemExit('\nThis computer has less than 8 GB of memory, which is not enough to run the AI models.')
    tier = hardware.tier(hw)
    moves = hardware.motion(hw)
    apps = app_files(hw) if config.WINDOWS else []
    names = lambda: models.wanted(tier) + (['motion'] if moves else [])  # noqa: E731
    size = lambda: models.missing_bytes(names()) + sum(a[2] for a in apps)  # noqa: E731
    room = hw['diskFreeGb'] * 1024 ** 3 - 8e9
    if tier == 'quality' and moves and size() > room:
        tier = 'light'  # moving characters are worth more than finer pictures
        line('  There is not enough free disk space for the high-quality picture model as well, so the smaller one is used.')
    config.save(tier=tier, motion=moves)
    line('\n  Picture quality: ' + ('high, with Z-Image Turbo.' if tier == 'quality' else 'basic, with DreamShaper 8. The high-quality model needs a graphics card with 8 GB (or 6 GB and 32 GB of memory).'))
    if not hardware.usable_gpu(hw['gpu']):
        line('  Without a suitable graphics card the pictures are made by the processor. It works, but one video can take 10 to 40 minutes.')

    line('  Movement:        ' + ('characters really move, with Wan 2.2. This needs patience: count on several minutes for each scene.' if moves else 'camera movement over still pictures. Moving characters need a graphics card with 6 GB and 16 GB of memory.'))

    line('\nStep 2 of 4: AI programs and models (all free, no accounts)')
    need = size()
    if need:
        for n in names():
            if not models.installed(n):
                m = models.CATALOG[n]
                line(f"  {m['title']:26} {sum(f['size'] for f in m['files']) / 1e9:5.1f} GB   {m['job']}. Licence: {m['licence']}")
        for a in apps:
            line(f'  {a[0]:26} {a[2] / 1e9:5.1f} GB   Program')
        if hw['diskFreeGb'] * 1024 ** 3 < need + 8e9:
            raise SystemExit(f"\nThis needs about {need / 1e9 + 8:.0f} GB of free disk space and you have {hw['diskFreeGb']:.0f} GB. Please free some space and run the installer again.\n"
                             'To use another drive, set PROMPTREEL_HOME first, for example: setx PROMPTREEL_HOME D:\\Promptreel')
        if not local and not yes(f'\n  Download and install about {need / 1e9:.0f} GB into {config.HOME}?'):
            raise SystemExit('Nothing was installed.')
        install_apps(apps)
        for n in names():
            models.install(n, progress)
    line('  Everything is in place.')
    if local:
        line('\nChecking that everything works')
        if not check(website=False):
            raise SystemExit('Installed, but some checks failed. The messages above say which.')
        return

    line('\nStep 3 of 4: connecting to your website')
    config.save(worker=config.load().get('worker') or 'pc-' + secrets.token_hex(3), name=config.load().get('name') or platform.node()[:40] or 'My computer')
    connected = connect()

    line('\nStep 4 of 4: checking that everything works')
    ok = check(website=connected)
    if config.WINDOWS:
        startup(yes('\n  Start Promptreel by itself when you sign in to Windows?'))
    c = config.load()
    line('\n' + ('All done.' if ok else 'Installed, but some checks failed. The messages above say which.'))
    if not connected:
        raise SystemExit('  This computer is not connected to a website yet. Get a connection code on the Admin page and run the installer again.')
    line(f"  Your website:      {c['site']}")
    line('  This computer:     http://127.0.0.1:7870')


def read_code(text: str) -> tuple[str, str] | None:
    """The website's address and the private token in a connection code, however it was pasted."""
    m = re.search(r'(https://[\w.-]+|http://(?:localhost|127\.0\.0\.1):\d+)/?#([\w-]{40,100})(?![\w-])', re.sub(r'\s', '', text))
    return (m[1], m[2]) if m else None


def connect() -> bool:
    """Joins this computer to the website with the code from its Admin page."""
    c = config.load()
    if c.get('site') and c.get('token') and not yes(f"  This computer belongs to {c['site']}. Connect it with a new code?", False):
        return True
    line('  Sign in to your website as the owner, open Admin and press "Make a connection code".')
    while True:
        text = input('  Paste the code here and press Enter (or only press Enter to do this later): ')
        if not text.strip():
            return bool(c.get('site') and c.get('token'))
        code = read_code(text)
        if not code:
            line('  That is not a whole connection code. It starts with https:// and has a # in it.')
            continue
        try:
            r = httpx.post(f'{code[0]}/api/agent/jobs/none/progress', json={}, headers={'authorization': f'Bearer {code[1]}'}, timeout=30)
        except httpx.HTTPError as e:
            line(f'  The website did not answer ({type(e).__name__}). Check the internet connection and try again.')
            continue
        if r.status_code == 410:  # let in, and told that there is no such job
            config.save(site=code[0], token=code[1])
            line(f'  Connected to {code[0]}')
            return True
        line('  The website did not accept this code. Make a new one on the Admin page.' if r.status_code == 401 else f'  The website answered with error {r.status_code}. Please try again.')


def startup(on: bool) -> None:
    import os
    f = Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs/Startup/Promptreel.vbs'
    if not on:
        f.unlink(missing_ok=True)
        return
    python = Path(sys.executable).with_name('pythonw.exe')
    f.write_text(f'Set s = CreateObject("WScript.Shell")\ns.CurrentDirectory = "{Path(__file__).parents[1]}"\ns.Run """{python}"" -m promptreel run", 0, False\n', 'utf-16')


def motion_ready() -> bool:
    from . import motion
    return motion.available()


def check(website: bool = True) -> bool:
    """Tries every part for real, with one small job each."""
    ok, still = True, []

    def step(name: str, call) -> None:
        nonlocal ok
        try:
            line(f'  OK      {name}: {call()}')
        except Exception as e:
            ok = False
            line(f'  FAILED  {name}: {e}')

    def speaking() -> str:
        from . import voice
        a, w = voice.speak('Hello, I am ready to tell your story.', 'af_heart')
        return f'{len(a) / voice.RATE:.1f} seconds of speech'

    def writing() -> str:
        from . import writer
        writer.ensure_model()
        plan = writer.write('a small cat who discovers snow', 15)
        writer.release()
        return f"wrote \"{plan['title']}\""

    def painting() -> str:
        import time

        from . import pictures
        t = time.monotonic()
        try:
            p = pictures.make('a small cat looking at falling snow', '1:1', 1)
        except Exception as e:
            if pictures.available() != 'quality':
                raise
            line(f'  The high-quality picture model did not run here ({e}). Changing to the smaller one.')
            services.stop('comfy')
            models.install('pictures-light', progress)
            config.save(tier='light')
            p = pictures.make('a small cat looking at falling snow', '1:1', 1)
        still.append(p)
        services.stop('comfy')
        return f'{p.width} x {p.height} in {time.monotonic() - t:.0f} s, including loading'

    def moving() -> str:
        import time

        from PIL import Image

        from . import motion
        t = time.monotonic()
        with tempfile.TemporaryDirectory() as d:
            clip = motion.make(still[0] if still else Image.new('RGB', (576, 576), '#7a9'), 'The cat walks towards us and looks up at the falling snow.', '9:16', 2, 1, Path(d) / 'clip')
            n = len(motion.read(clip[0]))
        services.stop('comfy')
        return f'{n} frames in {time.monotonic() - t:.0f} s, including loading'

    def filming() -> str:
        import numpy as np

        from . import render
        with tempfile.TemporaryDirectory() as d:
            img = np.random.default_rng(1).integers(0, 255, (400, 300, 3), np.uint8)
            render.write_wav(Path(d) / 'a.wav', np.zeros((48000, 2)) + 0.01, 48000)
            render.film([render.Shot(img, 0, 1, [('Hello', 0, 1)], 0)], Path(d) / 'a.wav', Path(d) / 'a.mp4', (720, 1280), 'bold')
            return f"{render.inspect(Path(d) / 'a.mp4')['codec']} video"

    def connecting() -> str:
        from . import agent
        site = agent.Site()
        site.poll(False)
        return f'connected to {site.http.base_url.host}'

    for name, call in (('Voice', speaking), ('Script writer', writing), ('Pictures', painting), *([('Moving characters', moving)] if motion_ready() else []), ('Video', filming), *([('Website', connecting)] if website else [])):
        step(name, call)
    services.stop_all()
    return ok
