"""Asks the website for work, makes the videos, sends them back. Every connection goes out from this computer."""
import collections
import logging
import threading
import time
import traceback
from pathlib import Path

import httpx

from . import __doc__ as _about  # noqa: F401
from . import config, hardware, models, motion, pictures, pipeline, services

log = logging.getLogger('promptreel')
recent: collections.deque[str] = collections.deque(maxlen=200)
state = {'online': False, 'job': None, 'note': 'Starting', 'paused': False, 'made': 0, 'failed': 0}
stopping = threading.Event()


def say(text: str) -> None:
    recent.append(f'{time.strftime("%H:%M:%S")}  {text}')
    log.info(text)


def readiness() -> list[str]:
    """What is missing before this computer can make a video. Empty means ready."""
    out = [models.CATALOG[n]['title'] for n in ('voice', 'writer') if not models.installed(n)]
    if not pictures.available():
        out.append('a picture model')
    for name, find in (('ComfyUI', services.comfy_command), ('Ollama', services.ollama_command)):
        try:
            find()
        except services.NotInstalled:
            out.append(name)
    return out


class Site:
    def __init__(self) -> None:
        c = config.load()
        if not c.get('site') or not c.get('token'):
            raise SystemExit('This computer is not connected to a website yet. Please run the installer and paste the connection code from the Admin page.')
        self.worker, self.name = c.get('worker', 'pc'), c.get('name', 'My computer')
        self.http = httpx.Client(base_url=c['site'].rstrip('/') + '/api/agent', timeout=60, headers={'authorization': f"Bearer {c['token']}", 'x-worker': self.worker})

    def call(self, method: str, path: str, tries: int = 6, **kw) -> dict:
        """Rides out short breaks in the internet connection. A 410 means the job was cancelled or given away."""
        for attempt in range(tries):
            try:
                r = self.http.request(method, path, **kw)
                if r.status_code == 410:
                    raise pipeline.Cancelled
                if r.status_code < 500 and r.status_code != 429:
                    r.raise_for_status()
                    return r.json()
                error: Exception = httpx.HTTPStatusError(f'{r.status_code}', request=r.request, response=r)
            except httpx.TransportError as e:
                error = e
            if attempt < tries - 1 and not stopping.wait(min(20, 2 ** attempt)):
                continue
            raise error
        raise RuntimeError('unreachable')

    def poll(self, want: bool) -> dict:
        hw, missing = hardware.look(), readiness()
        # Rounded, so that small changes do not cause a database write on every call.
        info = {'ready': not missing, 'missing': missing, 'os': hw['os'], 'cpu': hw['cpu'], 'cores': hw['cores'], 'ramGb': hw['ramGb'], 'ramFreeGb': round(hw['ramFreeGb']), 'diskFreeGb': round(hw['diskFreeGb']),
                'gpu': hw['gpu'] and {**hw['gpu'], 'usedGb': round(hw['gpu']['usedGb'])}, 'pictures': pictures.available(), 'motion': motion.available(), 'busy': bool(state['job'])}
        return self.call('POST', '/poll', tries=1, json={'workerId': self.worker, 'name': self.name, 'info': info, 'wantJob': want and not missing})

    def send(self, job: str, video: Path, poster: Path, result: dict, report) -> None:
        size = video.stat().st_size
        chunk = self.call('POST', f'/jobs/{job}/upload', json={'size': size})['chunkSize']
        with video.open('rb') as f:
            n = 0
            while data := f.read(chunk):
                report('upload', 95 + min(4, round(4 * n * chunk / size)), 'Sending the video to the website')
                self.call('PUT', f'/jobs/{job}/file/{n}', content=data)
                n += 1
        self.call('PUT', f'/jobs/{job}/file/poster', content=poster.read_bytes())
        self.call('POST', f'/jobs/{job}/complete', json={'result': result})


def plain(e: Exception) -> tuple[str, bool]:
    """A message for the person who asked for the video, and whether trying again could help."""
    text = str(e).lower()
    if isinstance(e, services.NotInstalled):
        return 'The AI computer is missing a part. The owner needs to run the installer again.', False
    if 'out of memory' in text or 'allocat' in text:
        return 'The AI computer ran out of memory for this video. Try 720p or fewer seconds.', True
    if isinstance(e, OSError) and e.errno == 28:
        return 'The AI computer has no disk space left.', False
    if isinstance(e, httpx.HTTPStatusError) and e.response.status_code == 413:
        return 'The finished video is too large for the website. Try 720p or fewer seconds.', False
    return 'Something went wrong while making this video.', True


def work(site: Site, job: dict) -> None:
    jid = job['id']
    state['job'] = {'id': jid, 'title': job['prompt'][:70], 'progress': 1, 'message': 'Starting'}
    say(f"Job {jid}: {job['prompt'][:80]!r}")

    def report(stage: str, progress: int, message: str, title: str | None = None, log: str | None = None, plan: dict | None = None) -> None:
        if state['job'].get('message') != message:
            say(f'  {message}')
        state['job'] = {**state['job'], 'progress': progress, 'message': message, **({'title': title} if title else {})}
        site.call('POST', f'/jobs/{jid}/progress', json={'stage': stage, 'progress': progress, 'message': message, 'title': title, 'log': log, 'plan': plan})

    try:
        video, poster, result = pipeline.make_video(job, report)
        site.send(jid, video, poster, result, report)
        pipeline.clear(jid)
        state['made'] += 1
        say(f"Finished in {result['madeIn']} s: {video}")
    except pipeline.Cancelled:
        pipeline.clear(jid)
        say('  Cancelled')
    except Exception as e:
        state['failed'] += 1
        say(f'  Failed: {e}')
        log.error(traceback.format_exc())
        services.stop_all()
        message, retry = plain(e)
        try:
            if not site.call('POST', f'/jobs/{jid}/fail', json={'error': message, 'detail': f'{type(e).__name__}: {e}', 'retry': retry})['requeued']:
                pipeline.clear(jid)
        except (httpx.HTTPError, pipeline.Cancelled):
            pass  # the website hands the job out again when our lease runs out
    finally:
        state['job'] = None


def run() -> None:
    config.make_folders()
    site, idle, wait = Site(), time.monotonic(), 0.0
    say(f'Connecting to {site.http.base_url.host}')
    while not stopping.wait(wait):
        try:
            answer = site.poll(not state['paused'])
            if not state['online']:
                say('Connected. Waiting for videos to make.')
            state.update(online=True, note='Paused here' if state['paused'] else 'Paused on the website' if answer['paused'] else 'Ready')
            missing = readiness()
            if missing:
                state['note'] = 'Missing: ' + ', '.join(missing)
            if answer['job']:
                work(site, answer['job'])
                idle, wait = time.monotonic(), 0
                continue
            if time.monotonic() - idle > 300:
                services.stop_all()  # give the memory back while nobody needs it
            # About 10,000 calls a day, a tenth of Cloudflare's free allowance.
            wait = 4 if time.monotonic() - idle < 300 else 10
        except httpx.HTTPStatusError as e:
            state['online'] = False
            state['note'] = 'The website refused this computer: its connection code was replaced. Please run the installer again with a new code.' if e.response.status_code == 401 else f'The website answered with error {e.response.status_code}'
            say(state['note'])
            wait = 60 if e.response.status_code in (401, 429) else 15
        except httpx.HTTPError as e:
            if state['online'] or state['note'] == 'Starting':
                say(f'No connection to the website, trying again ({type(e).__name__})')
            state.update(online=False, note='No internet connection, or the website is down. Trying again.')
            wait = 10
        except Exception as e:
            say(f'Unexpected problem: {e}')
            log.error(traceback.format_exc())
            wait = 15
    services.stop_all()
