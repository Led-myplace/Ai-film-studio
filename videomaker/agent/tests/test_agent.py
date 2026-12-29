"""Fast tests of the PC program. No models are needed: the real models are tried by `python -m promptreel check`."""
import json
from pathlib import Path
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import cv2
import httpx
import numpy as np
import pytest

from promptreel import agent, config, hardware, models, motion, pictures, pipeline, render, services, setup, sound, voice, writer


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    for name, sub in (('HOME', ''), ('APPS', 'apps'), ('MODELS', 'models'), ('WORK', 'work'), ('OUT', 'videos'), ('LOGS', 'logs')):
        monkeypatch.setattr(config, name, tmp_path / sub)
    monkeypatch.setattr(config, 'FILE', tmp_path / 'config.json')
    config.make_folders()
    return tmp_path


KITCHEN = """Video Title: Your Dream Kitchen! Duration: 15 Seconds
Scene 1 (0-4 sec): The Search. Scene 2 (4-8 sec): The Discovery. Scene 3 (8-12 sec): The Transformation. Scene 4 (12-15 sec): The Happy Ending.
Voiceover: "Dreaming of a beautiful new kitchen? Find your perfect cabinets, stay within budget, and transform your space!" Music: upbeat"""


def test_words_and_scenes_in_the_prompt_are_used_as_given():
    said = writer.given_words(KITCHEN)
    assert said.startswith('Dreaming of') and said.endswith('your space!') and not writer.given_words('a story with a warm voiceover about "tea"')
    assert writer.scene_count(KITCHEN, 15) == 4 and writer.scene_count('a fox in scene 7', 30) == 8
    assert writer.share_out(said, 4) == ['Dreaming of a beautiful new kitchen?', 'Find your perfect cabinets,', 'stay within budget,', 'and transform your space!']
    for n in (1, 3, 9):
        assert ' '.join(writer.share_out(said, n)) == said and len(writer.share_out(said, n)) <= n


def test_one_prompt_becomes_story_cast_and_screenplay(monkeypatch):
    asked = []

    def model(system, prompt, schema, tokens):
        asked.append(prompt)
        if 'story' in schema['properties']:
            return {'wish': 'An advert.', 'title': 'New Kitchen', 'story': 'Ana wants a new kitchen.', 'characters': [{'name': 'Ana', 'kind': 'person', 'what': 'woman', 'look': 'a woman in a green jumper'}], 'style': 'cinematic', 'voice': 'af_bella', 'mood': 'happy'}
        n = schema['properties']['scenes']['minItems']
        assert 'narration' not in schema['properties']['scenes']['items']['properties']
        return {'scenes': [{'picture': f'Ana {i}', 'motion': 'Ana walks', 'people': True, 'sound': 'rain'} for i in range(n)]}
    monkeypatch.setattr(writer, '_ask', model)
    plan = writer.write(KITCHEN, 15)
    assert len(asked) == 2 and 'green jumper' in asked[1] and 'Ana wants' in asked[1]
    assert (plan['style'], plan['voice'], len(plan['scenes'])) == ('cinematic', 'af_bella', 4)
    assert {s['sound'] for s in plan['scenes']} == {'none'}  # no rain in a kitchen
    assert plan['scenes'][0]['narration'] == 'Dreaming of a beautiful new kitchen?'


def test_a_change_starts_from_the_earlier_video(monkeypatch):
    asked = []
    before = {'title': 'New Kitchen', 'story': 'Ana wants a new kitchen.', 'characters': [], 'style': 'clay', 'voice': 'af_bella', 'mood': 'happy', 'scenes': [{'narration': 'Ana is tired.'}]}

    def model(system, prompt, schema, tokens):
        asked.append(prompt)
        if 'story' in schema['properties']:
            return {**before, 'wish': 'Happier.'}
        n = next(iter(schema['properties'].values()))['minItems']
        return {'scenes': [{'narration': 'one two three four five six seven eight nine', 'picture': 'x', 'motion': 'x', 'people': True, 'sound': 'none'}] * n, 'lines': ['x'] * n}
    monkeypatch.setattr(writer, '_ask', model)
    assert writer.write('a kitchen advert\n\nChange: happier', 15, before)['style'] == 'clay'
    assert 'Ana wants a new kitchen.' in asked[0] and 'Ana is tired.' in asked[1]


def test_every_look_and_voice_the_writer_may_choose_exists():
    import re
    web = (Path(__file__).parents[2] / 'web/server/shared.ts').read_text('utf-8')
    assert set(writer.STYLES) == set(writer.STYLE)
    assert all(re.search(rf"['\s]{k}'?: '", web) for k in (*writer.STYLES, *writer.VOICES))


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


def test_an_elephant_is_not_painted_as_a_girl():
    plan = {'characters': [{'name': 'Lila', 'kind': 'animal', 'what': 'baby elephant', 'look': 'small female with grey skin and her red scarf'}, {'name': 'Tim', 'kind': 'person', 'what': 'boy', 'look': 'a boy in a blue shirt'}]}
    p = writer.picture_prompt({'picture': 'Lila reaches out her hand while Lila smiles', 'people': True}, plan, '3d')
    assert 'the baby elephant (small with grey skin and its red scarf) reaches out its foot while the baby elephant smiles' in p and writer.NOBODY in p
    assert 'grey skin' in writer.picture_prompt({'picture': 'A young elephant stands in a forest'}, plan, '3d')
    p = writer.picture_prompt({'picture': 'Tim pats Lila with his hand', 'people': False}, plan, '3d')
    assert 'his hand' in p and 'blue shirt' in p and 'the baby elephant' in p and writer.NOBODY not in p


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


JOB = {'id': 'ab-c', 'prompt': 'a story', 'options': {}}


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


def test_the_installer_connects_with_the_code_from_the_website(home, monkeypatch):
    good, said = 'A' * 27 + '-_' + 'b' * 25, []
    answers = iter(['hello', f'https://site.example.workers.dev/#{"x" * 54}', f' https://site.example.workers.dev/#{good[:30]}\n{good[30:]} '])
    monkeypatch.setattr('builtins.input', lambda _='': next(answers))
    monkeypatch.setattr(setup, 'line', lambda t='': said.append(t))
    monkeypatch.setattr(setup.httpx, 'post', lambda url, headers, **_: httpx.Response(410 if headers['authorization'] == f'Bearer {good}' and url.startswith('https://site.example.workers.dev/api/agent/') else 401))
    assert setup.connect()
    assert (config.load()['site'], config.load()['token']) == ('https://site.example.workers.dev', good)
    assert 'whole connection code' in said[1] and 'did not accept' in said[2] and good not in ''.join(said)
    monkeypatch.setattr('builtins.input', lambda _='': '')
    assert setup.connect() and config.load()['token'] == good  # Enter keeps the connection
    config.save(site='', token='')
    assert not setup.connect()  # and it can be left for later
    assert setup.read_code('http://evil.example/#' + good) is None
