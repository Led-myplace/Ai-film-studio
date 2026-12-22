"""One job from start to finish: script, voice, pictures, sound, film."""
import json
import logging
import re
import shutil
import time
import zlib
from collections.abc import Callable
from pathlib import Path

import numpy as np
from PIL import Image

from . import config, motion, pictures, render, services, sound, voice, writer

log = logging.getLogger('promptreel')
Report = Callable[..., None]  # report(stage, progress, message, title=None, log=None); raises Cancelled


class Cancelled(Exception):
    pass


def make_video(job: dict, report: Report) -> tuple[Path, Path, dict]:
    o, began = job['options'], time.monotonic()
    work = config.WORK / re.sub(r'\W', '_', job['id'])
    work.mkdir(parents=True, exist_ok=True)

    # 1. The script. Kept on disk, so a second try carries on where the first one stopped.
    plan_file = work / 'plan.json'
    if plan_file.exists():
        plan = json.loads(plan_file.read_text('utf-8'))
    else:
        report('script', 3, 'Writing the script' if job['mode'] == 'prompt' else 'Reading your script')
        with beating(report, 'script', 4, 'Writing the script'):
            services.stop('comfy')  # one model in memory at a time
            writer.ensure_model()
            plan = writer.write(job['prompt'], o['seconds']) if job['mode'] == 'prompt' else writer.illustrate(job['prompt'])
        writer.release()
        for s in plan['scenes']:
            s['narration'] = writer.clean(s['narration'])
        plan_file.write_text(json.dumps(plan, ensure_ascii=False, indent=1), 'utf-8')
    title = writer.clean(plan['title'])[:80] or 'My video'
    scenes = [s for s in plan['scenes'] if s['narration']]
    if not scenes:
        raise RuntimeError('There were no words to read aloud.')
    report('script', 12, f'Script ready: {len(scenes)} scenes', title=title, log='\n'.join(s['narration'] for s in scenes))

    # 2. The voice sets the timing of everything else.
    speed, spoken = 1.0, []
    for attempt in range(2):
        spoken = []
        for i, s in enumerate(scenes):
            report('voice', 12 + round(8 * i / len(scenes)), f'Recording the voice, line {i + 1} of {len(scenes)}')
            spoken.append(voice.speak(s['narration'], o['voice'], speed))
        length = sum(len(a) / voice.RATE for a, _ in spoken) + 0.3 * len(scenes) + 0.9
        ratio = length / o['seconds']
        if attempt or job['mode'] == 'script' or 0.93 <= ratio <= 1.07:
            break
        speed = min(1.18, max(0.88, ratio))
    gap, at, times = 0.3, 0.25, []
    for a, _ in spoken:
        d = len(a) / voice.RATE + gap
        times.append((at, at + d))
        at += d
    # Never shorter than asked: the last picture stays a little longer, or every pause does if much is missing.
    short = o['seconds'] + 0.1 - (at + 0.65) if job['mode'] == 'prompt' else 0
    if short > 1:
        each = short / len(times)
        times = [(a + i * each, b + (i + 1) * each) for i, (a, b) in enumerate(times)]
        at, short = at + short, 0
    total = at + 0.65 + max(0, short)
    starts = [t[0] for t in times]
    times[0] = (0.0, times[0][1])
    times[-1] = (times[-1][0], total)

    # 3. The pictures.
    moving = o.get('motion', 'characters') == 'characters' and motion.available()
    size = render.OUT[o['resolution']][o['aspect']]
    seed, shots = zlib.crc32(job['id'].encode()), []
    for i, s in enumerate(scenes):
        f, p, note = work / f'{i}.png', 20 + round((15 if moving else 55) * i / len(scenes)), f'Making picture {i + 1} of {len(scenes)}'
        report('pictures', p, note)
        if not f.exists():
            prompt = writer.picture_prompt(s, plan, o['style'], i)
            for attempt in range(2):
                try:
                    pictures.make(prompt, o['aspect'], seed + i * 101 + attempt * 7919, Ticker(lambda: report('pictures', p, note)), start=moving and motion.detail() == 'small').save(work / 'new.png')  # noqa: B023
                    break
                except (Cancelled, services.NotInstalled):
                    raise
                except Exception:
                    if attempt:
                        raise
                    services.stop('comfy')
            (work / 'new.png').replace(f)
        words = [(w, a + starts[i], b + starts[i]) for w, a, b in spoken[i][1]]
        shots.append(render.Shot(render.prepare(Image.open(f).convert('RGB'), size), *times[i], words, i))

    # 4. The movement. A scene that will not move after two tries keeps its picture and gets a camera move instead.
    if moving:
        for i, s in enumerate(scenes):
            p, note = 35 + round(41 * i / len(scenes)), f'Making the characters move, scene {i + 1} of {len(scenes)}'
            report('motion', p, note)
            seconds = times[i][1] - times[i][0] + (render.CROSS if i + 1 < len(scenes) else 0)
            for smaller in (None, 'small'):
                try:
                    shots[i].clips = tuple(motion.make(Image.open(work / f'{i}.png').convert('RGB'), writer.motion_prompt(s, plan, o['style']), o['aspect'], seconds, seed + i, work / f'move-{i}{smaller or ""}',
                                                       Ticker(lambda: report('motion', p, note)), size=smaller))  # noqa: B023
                    break
                except (Cancelled, services.NotInstalled):
                    raise
                except Exception as e:
                    log.warning('Scene %s did not move (%s): %s', i + 1, smaller or 'normal size', e)
                    services.stop('comfy')
    moved = sum(bool(s.clips) for s in shots)
    if moved:
        services.stop('comfy')  # frees the memory for the film

    # 5. The sound.
    report('sound', 76, 'Mixing the voice, music and sounds')
    n = int(total * sound.RATE)
    say = np.zeros(n, np.float32)
    for (a, _), t in zip(spoken, starts, strict=True):
        up = np.interp(np.arange(len(a) * 2) / 2, np.arange(len(a)), a).astype(np.float32)
        i = int(t * sound.RATE)
        say[i:i + len(up)] += up[:n - i]
    say *= 0.8 / (np.abs(say).max() + 1e-9)
    mix = np.repeat(say[:, None], 2, 1)
    mood = plan['mood'] if o['music'] == 'auto' else o['music']
    if mood in sound.MOODS:
        mix += sound.music(mood, total, seed)[:n] * 0.42 * sound.duck(say)[:, None]
    for i, s in enumerate(scenes):
        bed = sound.ambience(s.get('sound', 'none'), times[i][1] - times[i][0], seed + i)
        k = int(times[i][0] * sound.RATE)
        mix[k:k + len(bed)] += bed[:n - k] * 0.10
        if i and i % 2 == 0:
            w, k = sound.whoosh(seed + i), max(0, k - int(0.3 * sound.RATE))
            mix[k:k + len(w)] += w[:n - k] * 0.07
    mix /= max(1.0, float(np.abs(mix).max()) / 0.97)
    render.write_wav(work / 'sound.wav', mix, sound.RATE)

    # 6. The film.
    config.OUT.mkdir(parents=True, exist_ok=True)
    name = re.sub(r'[^\w -]+', '', title).strip()[:50] or 'video'
    out = config.OUT / f'{time.strftime("%Y-%m-%d")} {name} {re.sub(r"[^A-Za-z0-9]", "", job["id"])[:6]}.mp4'
    render.film(shots, work / 'sound.wav', out, size, o['captions'], Ticker1(lambda u: report('film', 78 + round(16 * u), 'Putting the film together')))
    facts = render.inspect(out)
    poster = work / 'poster.jpg'
    small = Image.fromarray(shots[0].image[:, :, ::-1])
    small.thumbnail((640, 640))
    small.save(poster, quality=82)
    return out, poster, {
        **facts, 'title': title, 'scenes': [{'narration': s['narration'], 'picture': s['picture']} for s in scenes], 'music': mood,
        'method': f'AI motion in {moved} of {len(scenes)} scenes' if 0 < moved < len(scenes) else 'AI motion in every scene' if moved else 'AI pictures with camera movement', 'models': {'pictures': 'Z-Image Turbo' if pictures.available() == 'quality' else 'DreamShaper 8 LCM', **({'motion': 'Wan 2.2 5B'} if moved else {}), 'voice': 'Kokoro', 'script': 'Qwen3 4B' if job['mode'] == 'prompt' else 'Your own script'},
        'madeIn': round(time.monotonic() - began),
    }


def clear(job_id: str) -> None:
    shutil.rmtree(config.WORK / re.sub(r'\W', '_', job_id), ignore_errors=True)


class Ticker:
    """Calls through at most every few seconds."""
    def __init__(self, call: Callable[[], None], every: float = 5):
        self.call, self.every, self.last = call, every, time.monotonic()

    def __call__(self) -> None:
        if time.monotonic() - self.last > self.every:
            self.last = time.monotonic()
            self.call()


class Ticker1:
    def __init__(self, call: Callable[[float], None], every: float = 3):
        self.call, self.every, self.last = call, every, 0.0

    def __call__(self, u: float) -> None:
        if time.monotonic() - self.last > self.every:
            self.last = time.monotonic()
            self.call(u)


class beating:  # noqa: N801
    """Keeps telling the website that the job is alive while one long step runs."""
    def __init__(self, report: Report, stage: str, progress: int, message: str, every: float = 20):
        import threading
        self.args, self.report, self.every, self.done = (stage, progress, message), report, every, threading.Event()
        self.thread = threading.Thread(target=self.run, daemon=True)

    def run(self) -> None:
        while not self.done.wait(self.every):
            try:
                self.report(*self.args)
            except Exception:  # a cancel is picked up by the next report from the main thread
                return

    def __enter__(self) -> None:
        self.thread.start()

    def __exit__(self, *_) -> None:
        self.done.set()
        self.thread.join(30)
