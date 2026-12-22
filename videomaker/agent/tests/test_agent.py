"""Fast tests of the PC program. No models are needed: the real models are tried by `python -m promptreel check`."""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import cv2
import httpx
import numpy as np
import pytest

from promptreel import agent, cloud, config, hardware, models, motion, pictures, pipeline, render, services, sound, voice, writer


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    for name, sub in (('HOME', ''), ('APPS', 'apps'), ('MODELS', 'models'), ('WORK', 'work'), ('OUT', 'videos'), ('LOGS', 'logs')):
        monkeypatch.setattr(config, name, tmp_path / sub)
    monkeypatch.setattr(config, 'FILE', tmp_path / 'config.json')
    config.make_folders()
    return tmp_path


def test_a_script_keeps_every_word_in_order():
    text = 'Hello there! This is short. ' + 'This sentence goes on, and on, and on, because its writer never once stopped to breathe, or to think, or even to look up from the page. ' + 'The end.\nReally'
    parts = writer.split_script(text)
    assert ' '.join(parts).split() == text.split()
    assert all(3 <= writer.words(p) <= 26 for p in parts[:-1])


def test_a_character_looks_the_same_in_each_picture():
    plan = {'characters': [{'name': 'Mira', 'look': 'a girl of ten with short black hair and a yellow raincoat.'}]}
    p = writer.picture_prompt({'picture': 'Mira runs to the pier while Mira laughs'}, plan, 'anime')
    assert p.count('yellow raincoat') == 1 and p.startswith('Anime')
    assert len({writer.picture_prompt({'picture': 'Mira runs'}, plan, 'anime', i) for i in range(6)}) == 6
    assert 'naked' not in writer.picture_prompt({'picture': 'a naked statue'}, plan, 'photo')


def test_empty_scenes_stay_empty():
    lamp = {'picture': 'A lantern hangs from a tree in the rain.', 'people': False}
    p = writer.picture_prompt(lamp, {}, '3d')
    assert writer.NOBODY in p and 'eyes' not in p
    g = pictures.graph('light', p, (512, 512), 1)
    assert writer.NOBODY not in g['4']['inputs']['text'] and g['5']['inputs']['text'].startswith('person')
    assert writer.NOBODY not in writer.picture_prompt({**lamp, 'picture': 'A child holds a lantern', 'people': False}, {}, '3d')
    assert writer.NOBODY not in writer.picture_prompt({'picture': 'A lantern'}, {}, '3d')


def test_proofreading_keeps_scenes_the_same_length(monkeypatch):
    monkeypatch.setattr(writer, '_ask', lambda *a: {'lines': ['1. He saw a soft glow far away.', 'Short.']})
    plan = writer.polish({'scenes': [{'narration': 'He heard a soft glow far away.'}, {'narration': 'The fox walked all the way home before the morning came.'}]}, 'a fox')
    assert [s['narration'] for s in plan['scenes']] == ['He saw a soft glow far away.', 'The fox walked all the way home before the morning came.']


def test_word_times_cover_the_line():
    t = voice.word_times('One, two three.', 3.0)
    assert [w for w, *_ in t] == ['One,', 'two', 'three.']
    assert t[0][1] == 0 and abs(t[-1][2] - 3.0) < 1e-6 and all(a[2] <= b[1] + 1e-6 for a, b in zip(t, t[1:], strict=False))


def test_music_and_sounds_fit_and_do_not_clip():
    for m in sound.MOODS:
        x = sound.music(m, 6, 3)
        assert x.shape == (6 * sound.RATE, 2) and np.isfinite(x).all() and 0.5 < np.abs(x).max() <= 1.0001
    for k in writer.SOUNDS:
        assert np.abs(sound.ambience(k, 2, 1)).max() <= 1.0001
    talk = np.zeros(sound.RATE * 4, np.float32)
    talk[sound.RATE:sound.RATE * 2] = 0.3
    g = sound.duck(talk)
    assert g[int(1.8 * sound.RATE)] < 0.5 and g[-1] > 0.9


@pytest.mark.parametrize('aspect,style', [('9:16', 'bold'), ('16:9', 'plain'), ('1:1', 'none')])
def test_a_film_is_the_right_size_and_length(home, aspect, style):
    from PIL import Image
    size = render.OUT['720p'][aspect]
    pics = [render.prepare(Image.effect_noise((300, 300), 60).convert('RGB'), size) for _ in range(2)]
    words = [('Hello', 0.1, 0.5), ('brave', 0.5, 0.9), ('world.', 0.9, 1.3)]
    shots = [render.Shot(pics[0], 0, 1.5, words, 0), render.Shot(pics[1], 1.5, 3, [(w, a + 1.5, b + 1.5) for w, a, b in words], 1)]
    render.write_wav(home / 'a.wav', sound.music('calm', 3, 1) * 0.3, sound.RATE)
    render.film(shots, home / 'a.wav', home / 'a.mp4', size, style)
    facts = render.inspect(home / 'a.mp4')
    assert (facts['width'], facts['height']) == size and abs(facts['seconds'] - 3) < 0.15 and facts['codec'] == 'h264'


def test_long_scenes_are_made_of_several_clips():
    for seconds in (1.3, 4.9, 5.4, 12):
        n = motion.pieces(seconds)
        assert all(x % 4 == 1 and x <= motion.LONGEST for x in n) and sum(n) - len(n) + 1 >= seconds * motion.FPS


def test_a_full_graphics_card_gets_smaller_tiles(home, monkeypatch):
    tiles = []

    def run(work, *_):
        tiles.append(work['11']['inputs']['tile_size'])
        if len(tiles) == 1:
            raise RuntimeError('ComfyUI could not finish: Allocation on device')
        return b'clip'
    monkeypatch.setattr(motion, 'available', lambda: True)
    monkeypatch.setattr(motion, 'upload', lambda *_: 'x.png')
    monkeypatch.setattr(motion, 'read', lambda _: [0] * 200)
    monkeypatch.setattr(pictures, 'run', run)
    assert motion.make(None, 'walks', '9:16', 2, 1, home / 'c')[0].read_bytes() == b'clip'
    assert tiles == [512, 256]


def test_a_moving_clip_plays_in_the_film(home):
    frames = [np.full((160, 96, 3), 20 + 4 * i, np.uint8) for i in range(49)]
    v = cv2.VideoWriter(str(home / 'c.mp4'), cv2.VideoWriter_fourcc(*'mp4v'), 24, (96, 160))
    for f in frames:
        v.write(f)
    v.release()
    shot = render.Shot(frames[0], 0, 2, [('Go', 0.2, 0.6)], 0, (home / 'c.mp4',))
    early, late = (render.frame_of(shot, t, (720, 1280)).mean() for t in (0.1, 1.9))
    assert late > early + 100
    render.write_wav(home / 'a.wav', np.zeros((96000, 2)) + 0.01, 48000)
    render.film([shot], home / 'a.wav', home / 'm.mp4', (720, 1280), 'bold')
    assert abs(render.inspect(home / 'm.mp4')['seconds'] - 2) < 0.1


@pytest.mark.parametrize(('name', 'vram', 'ram', 'size'), [('NVIDIA GeForce RTX 2060', 6.0, 31.9, 'small'), ('NVIDIA GeForce RTX 3060', 12, 32, 'full'), ('NVIDIA GeForce GTX 1650', 4, 16, None)])
def test_motion_suits_the_graphics_card(name, vram, ram, size):
    assert hardware.motion({'gpu': {'maker': 'nvidia', 'name': name, 'vramGb': vram}, 'ramGb': ram}) == size


def test_captions_highlight_the_spoken_word():
    blank = np.zeros((1280, 720, 3), np.uint8)
    draw = blank.copy()
    render.draw_caption(draw, render.phrases([('Brave', 0, .5), ('little', .5, 1), ('fox', 1, 1.5)], 3, 18), 0.7, 'bold', (720, 1280))
    yellow = (draw[:, :, 0] < 60) & (draw[:, :, 1] > 180) & (draw[:, :, 2] > 220)
    white = draw.min(axis=2) > 230
    assert yellow.any() and white.sum() > yellow.sum()


@pytest.mark.parametrize('gpu,ram,tier', [
    ({'maker': 'nvidia', 'name': 'NVIDIA GeForce RTX 3060', 'vramGb': 12}, 32, 'quality'), ({'maker': 'nvidia', 'name': 'NVIDIA GeForce RTX 3060', 'vramGb': 12}, 8, 'light'),
    ({'maker': 'nvidia', 'name': 'NVIDIA GeForce GTX 1650', 'vramGb': 4}, 16, 'light'), ({'maker': 'intel', 'name': 'Intel UHD', 'vramGb': 1}, 16, 'light'), (None, 16, 'light'),
    ({'maker': 'nvidia', 'name': 'NVIDIA GeForce RTX 2060', 'vramGb': 6}, 31.9, 'quality'), ({'maker': 'nvidia', 'name': 'NVIDIA GeForce RTX 2060', 'vramGb': 6}, 16, 'light')])
def test_models_suit_the_computer(gpu, ram, tier):
    assert hardware.tier({'gpu': gpu, 'ramGb': ram}) == tier


def test_old_cards_get_the_older_build():
    assert hardware.old_nvidia({'maker': 'nvidia', 'name': 'NVIDIA GeForce GTX 1060 6GB'})
    assert not hardware.old_nvidia({'maker': 'nvidia', 'name': 'NVIDIA GeForce GTX 1650'})
    assert not hardware.old_nvidia({'maker': 'nvidia', 'name': 'NVIDIA GeForce RTX 4060'})


# ---------- A small web server that misbehaves in the ways the internet does ----------

@pytest.fixture
def server():
    calls, plan = [], {}

    class H(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            calls.append((self.command, self.path, dict(self.headers)))
            n = int(self.headers.get('content-length') or 0)
            body = self.rfile.read(n) if n else b''
            status, headers, data = plan['do'](self, body)
            self.send_response(status)
            for k, v in {'content-length': str(len(data)), **headers}.items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)
        do_POST = do_PUT = do_HEAD = do_GET  # noqa: N815

        def log_message(self, *_):
            pass
    s = ThreadingHTTPServer(('127.0.0.1', 0), H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield SimpleNamespace(url=f'http://127.0.0.1:{s.server_port}', calls=calls, plan=plan)
    s.shutdown()


def test_downloads_resume_wait_when_limited_and_are_verified(home, server, monkeypatch):
    import hashlib
    monkeypatch.setattr(models.time, 'sleep', lambda s: None)
    data, n = bytes(range(256)) * 9000, [0]

    def do(h, _):
        n[0] += 1
        if n[0] == 1:
            return 429, {'retry-after': '1'}, b''
        if n[0] == 2:
            return 200, {'content-length': str(len(data))}, data[:70000]  # the line drops
        start = int(h.headers['range'][6:-1])
        return 206, {}, data[start:]
    server.plan['do'] = lambda h, b: do(h, b)
    f = models.download(server.url + '/m', home / 'm.bin', hashlib.sha256(data).hexdigest())
    assert f.read_bytes() == data and n[0] == 3
    server.plan['do'] = lambda h, b: (200, {}, b'something else')
    with pytest.raises(RuntimeError, match='fingerprint'):
        models.download(server.url + '/m', home / 'x.bin', '0' * 64)
    assert not list(home.glob('x.bin*'))


JOB = {'id': 'ab-c', 'mode': 'prompt', 'prompt': 'a story', 'options': {}}


def connect(server, monkeypatch):
    config.save(site=server.url, token='t' * 40)
    monkeypatch.setattr(agent.stopping, 'wait', lambda s: False)
    return agent.Site()


def test_a_finished_video_is_sent_in_pieces_through_a_bad_connection(home, server, monkeypatch):
    video, poster, parts, bad = home / 'v.mp4', home / 'p.jpg', {}, [2]
    video.write_bytes(b'abcdefghij')
    poster.write_bytes(b'jpg')

    def do(h, body):
        if '/upload' in h.path:
            return 200, {}, b'{"chunkSize": 4}'
        if '/file/1' in h.path and bad[0]:
            bad[0] -= 1
            return 503, {}, b'{}'
        if '/file/' in h.path:
            parts[h.path.rsplit('/', 1)[1]] = body
        return 200, {}, b'{"ok": true}'
    server.plan['do'] = do
    monkeypatch.setattr(pipeline, 'make_video', lambda job, report: (video, poster, {'madeIn': 1}))
    agent.work(connect(server, monkeypatch), JOB)
    assert parts == {'0': b'abcd', '1': b'efgh', '2': b'ij', 'poster': b'jpg'}
    assert server.calls[-1][1].endswith('/complete') and server.calls[-1][2]['authorization'] == 'Bearer ' + 't' * 40


@pytest.mark.parametrize('error,retry,words', [(RuntimeError('CUDA out of memory'), True, 'ran out of memory'), (services.NotInstalled('x'), False, 'missing a part'), (ValueError('secret path C:\\Users'), True, 'Something went wrong')])
def test_failures_are_reported_in_plain_words(server, monkeypatch, error, retry, words):
    said = []
    server.plan['do'] = lambda h, b: (said.append(json.loads(b)), (200, {}, b'{"requeued": false}'))[1]

    def broken(job, report):
        raise error
    monkeypatch.setattr(pipeline, 'make_video', broken)
    agent.work(connect(server, monkeypatch), JOB)
    assert said[-1]['retry'] is retry and words in said[-1]['error'] and 'Users' not in said[-1]['error']


def test_a_cancelled_job_stops(server, monkeypatch):
    server.plan['do'] = lambda h, b: (410, {}, b'{}')
    reached = []

    def slow(job, report):
        report('script', 5, 'Writing')
        reached.append(1)
    monkeypatch.setattr(pipeline, 'make_video', slow)
    agent.work(connect(server, monkeypatch), JOB)
    assert not reached and len(server.calls) == 1


def test_the_panel_refuses_other_names_and_other_sites():
    from fastapi.testclient import TestClient

    from promptreel import panel
    assert TestClient(panel.app, base_url='http://127.0.0.1:7870').get('/state').status_code == 200
    assert TestClient(panel.app, base_url='http://evil.example').get('/state').status_code == 403
    assert TestClient(panel.app, base_url='http://127.0.0.1:7870').post('/pause').status_code == 403


def test_the_website_is_set_up_once_and_updated_after(home, monkeypatch):
    """Stands in for Cloudflare's own tool, with its real output shapes."""
    web = home / 'web'
    web.mkdir()
    original = (cloud.WEB / 'wrangler.toml').read_text()
    (web / 'wrangler.toml').write_text(original)
    have, ran, toml = {'db': [], 'kv': [], 'pages': []}, [], []
    ids = ('11111111-2222-3333-4444-555555555555', 'abcdefabcdefabcdefabcdefabcdefab')

    def fake(self, *a, **kw):
        ran.append(a)
        if a[:2] == ('d1', 'create'):
            have['db'].append({'uuid': ids[0], 'name': a[2]})
        elif a[:3] == ('kv', 'namespace', 'create'):
            have['kv'].append({'id': ids[1], 'title': a[3], 'supports_url_encoding': True})
        elif a[:3] == ('pages', 'project', 'create'):
            have['pages'].append({'Project Name': a[3], 'Project Domains': f'{a[3]}-9zz.pages.dev', 'Git Provider': 'No'})
        elif a[:2] == ('pages', 'deploy'):
            toml.append((web / 'wrangler.toml').read_text())
        key = {'d1': 'db', 'kv': 'kv', 'pages': 'pages'}.get(a[0])
        return 'A notice first\n' + json.dumps(have[key], indent=2) if 'list' in a else 'You are logged in'
    monkeypatch.setattr(cloud, 'WEB', web)
    monkeypatch.setattr(cloud, 'node', lambda: home)
    monkeypatch.setattr(cloud.Tools, 'run', lambda self, cmd, **kw: '')
    monkeypatch.setattr(cloud.Tools, 'wrangler', fake)
    monkeypatch.setattr(cloud.httpx, 'get', lambda *a, **k: httpx.Response(200))
    cloud.deploy(lambda _: None)
    c = config.load()
    assert c['site'] == f"https://{c['project']}-9zz.pages.dev" and len(c['token']) >= 32
    assert ids[0] in toml[0] and ids[1] in toml[0] and '0000000' not in toml[0] and (web / 'wrangler.toml').read_text() == original
    ran.clear()
    cloud.deploy(lambda _: None)
    assert not any('create' in a for a in ran) and config.load()['token'] == c['token'] and any('deploy' in a for a in ran)
