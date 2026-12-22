"""Writes the script with a language model that runs on this computer."""
import json
import re

import httpx

from . import config, models, services

MODEL = 'promptreel-writer'
MOODS = ['calm', 'happy', 'epic', 'sad', 'tense']
SOUNDS = ['none', 'rain', 'wind', 'sea', 'birds', 'fire', 'city']
WORDS_PER_SECOND = 2.45


def ensure_model() -> None:
    if not models.installed('writer'):
        raise services.NotInstalled('The script-writing model is not installed. Please run the installer again.')
    services.start('ollama')
    with httpx.Client(base_url=services.OLLAMA_URL, timeout=600) as c:
        if any(m['name'].startswith(MODEL) for m in c.get('/api/tags').json().get('models', [])):
            return
        f = models.CATALOG['writer']['files'][0]
        digest = 'sha256:' + _sha(f['to'])
        if c.head(f'/api/blobs/{digest}').status_code != 200:
            with open(f['to'], 'rb') as fh:
                c.post(f'/api/blobs/{digest}', content=iter(lambda: fh.read(1 << 22), b'')).raise_for_status()
        c.post('/api/create', json={'model': MODEL, 'files': {f['to'].name: digest}, 'stream': False, 'template': _TEMPLATE, 'parameters': {'stop': ['<|im_end|>', '<|im_start|>']}}).raise_for_status()


# Qwen3's chat format with its thinking step already closed, so it answers straight away.
_TEMPLATE = '''{{- if .System }}<|im_start|>system
{{ .System }}<|im_end|>
{{ end }}<|im_start|>user
{{ .Prompt }}<|im_end|>
<|im_start|>assistant
<think>

</think>

'''


def _sha(path) -> str:
    import hashlib
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        while b := f.read(1 << 22):
            h.update(b)
    return h.hexdigest()


def _ask(system: str, prompt: str, schema: dict, tokens: int) -> dict:
    r = httpx.post(f'{services.OLLAMA_URL}/api/generate', timeout=1200, json={
        'model': MODEL, 'system': system, 'prompt': prompt, 'format': schema, 'stream': False, 'keep_alive': 60, 'options': {'temperature': 0.7, 'top_p': 0.8, 'top_k': 20, 'num_predict': tokens, 'num_ctx': 6144}})
    r.raise_for_status()
    return json.loads(r.json()['response'])


def release() -> None:
    """Frees the memory for the picture model."""
    try:
        httpx.post(f'{services.OLLAMA_URL}/api/generate', json={'model': MODEL, 'keep_alive': 0}, timeout=30)
    except httpx.HTTPError:
        pass
    services.stop('ollama')


LOOK = {'type': 'object', 'properties': {'name': {'type': 'string'}, 'look': {'type': 'string'}}, 'required': ['name', 'look']}
SYSTEM = '''You write short narrated videos that people watch to the end. Write in plain, vivid spoken English.
For every scene give:
- narration: the exact words the narrator says. No stage directions, no headings, no emojis, no hashtags.
- picture: what the camera sees at that moment, in one sentence of 15 to 35 words: who or what is in frame, what they are doing, where, and the light. Show the main character large and clearly lit, from the knees up or closer, seen from the front or the side, in the middle of doing something. Describe only visible things. Never ask for written words, letters, logos or split screens in the picture. Always call a recurring character by the exact name you gave in characters, never only "a fox" or "the girl".
- motion: what moves during this scene, in one sentence of 12 to 30 words. Start with the main character and give one large, clear action with the whole body that begins from the picture: walks towards us, turns and looks up, reaches out, jumps, runs. Then what moves around them, such as hair, leaves, rain or light. The action must be big enough to notice on a phone, so never only a flick or a glance, and never write that something is slow, slight, steady or still.
- people: true if any human being is visible in the picture, false for scenes with only animals, things or places.
- sound: one background sound that fits, or none.
In characters, list the main character first, and anyone else who appears in more than one scene, each with a short name and a look of 10 to 20 words: what they are, age, build, hair or fur, clothes and colours. The look must not change during the video.'''


def _schema(n: int, narration: bool) -> dict:
    scene = {'picture': {'type': 'string'}, 'motion': {'type': 'string'}, 'people': {'type': 'boolean'}, 'sound': {'type': 'string', 'enum': SOUNDS}}
    if narration:
        scene = {'narration': {'type': 'string'}, **scene}
    return {'type': 'object', 'properties': {
        'title': {'type': 'string'}, 'mood': {'type': 'string', 'enum': MOODS}, 'characters': {'type': 'array', 'items': LOOK, 'maxItems': 4},
        'scenes': {'type': 'array', 'minItems': n, 'maxItems': n, 'items': {'type': 'object', 'properties': scene, 'required': list(scene)}}},
        'required': ['title', 'mood', 'characters', 'scenes']}


def words(text: str) -> int:
    return len(text.split())


def scene_count(seconds: int) -> int:
    return max(3, min(18, round(seconds / 4)))  # short enough for one moving clip each


def clean(text: str) -> str:
    text = re.sub(r'[*_#`~]+|\[[^\]]*\]|https?://\S+', ' ', text)
    text = re.sub(r'[\U0001F000-\U0001FFFF\u2600-\u27BF\uFE0F\u200d]', '', text)
    return re.sub(r'\s+', ' ', text).strip()


def write(prompt: str, seconds: int) -> dict:
    """A plan for a prompt. The length is checked, and rewritten once if the narration is far off."""
    n, target = scene_count(seconds), round(seconds * WORDS_PER_SECOND)
    ask = (f'Video idea: """{prompt}"""\n\nWrite a {seconds}-second video with exactly {n} scenes. The whole narration must be about {target} words, so {round(target / n)} to {round(target / n) + 3} words in each scene. '
           'Open with a line that makes people stop scrolling. Then something happens because of it, and the last scene completes exactly what the idea promises, with a line people remember. '
           'Keep to the characters in the idea and add another only if the story needs one. Every line is a full, flowing sentence that follows from the line before.')
    best = None
    for attempt in range(3):
        plan = _ask(SYSTEM, ask if not best else ask + f'\nYour last draft had {best[1]} words of narration. It must have about {target}.', _schema(n, True), 400 + 170 * n)
        total = sum(words(s['narration']) for s in plan['scenes'])
        if all(s['narration'].strip() and s['picture'].strip() for s in plan['scenes']) and (not best or abs(total - target) < abs(best[1] - target)):
            best = (plan, total)
        if best and -0.1 * target <= best[1] - target <= target * 0.2:
            break
    if not best:
        raise RuntimeError('The script writer did not produce a usable script.')
    return polish(best[0], prompt)


EDITOR = '''You are a strict script editor. You get the numbered lines of a short narration that will be read aloud.
Correct every line that a careful reader would stumble on: things that make no sense (a glow is seen, not heard), wrong word choice, a line that contradicts another, a repeated phrase, clumsy grammar.
Make the first line a strong hook and the last line a satisfying end. Keep the story, the names, the order, the number of lines, and about the same length for each line. Leave good lines as they are.'''


def polish(plan: dict, idea: str) -> dict:
    """A second reading. A corrected line is used only if its length still fits its scene."""
    lines = [s['narration'] for s in plan['scenes']]
    schema = {'type': 'object', 'properties': {'lines': {'type': 'array', 'minItems': len(lines), 'maxItems': len(lines), 'items': {'type': 'string'}}}, 'required': ['lines']}
    listed = '\n'.join(f'{i + 1}. {t}' for i, t in enumerate(lines))
    fixed = _ask(EDITOR, f'The idea: {idea}\n\nThe lines:\n{listed}', schema, 200 + 60 * len(lines))['lines']
    for s, new in zip(plan['scenes'], fixed, strict=True):
        new = re.sub(r'^\d+[.)]\s*', '', clean(new))
        if 0.85 <= words(new) / max(1, words(s['narration'])) <= 1.4:
            s['narration'] = new
    return plan


def split_script(text: str, target: int = 13) -> list[str]:
    """Cuts a user's own script into scenes at sentence ends, and at commas in very long sentences. Every word is kept."""
    parts: list[str] = []
    for s in re.split(r'(?<=[.!?…])["”’\')]*\s+|\n+', clean_lines(text)):
        s = clean(s)
        while words(s) > 26:
            w = s.split()
            cut = next((i + 1 for i in sorted(range(8, len(w) - 6), key=lambda i: abs(i - len(w) // 2)) if w[i][-1] in ',;:—'), len(w) // 2)
            parts.append(' '.join(w[:cut]))
            s = ' '.join(w[cut:])
        if s:
            parts.append(s)
    out: list[str] = []
    for p in parts:
        if out and words(out[-1]) + words(p) <= target:
            out[-1] += ' ' + p
        else:
            out.append(p)
    return out


def clean_lines(text: str) -> str:
    return re.sub(r'[*_#`~]+', ' ', text)


def illustrate(script: str) -> dict:
    """Pictures for a script the user wrote. Their words are read exactly as written."""
    lines = split_script(script)
    listed = '\n'.join(f'{i + 1}. {t}' for i, t in enumerate(lines))
    plan = _ask(SYSTEM, f'The narration is fixed. Do not change it. It has {len(lines)} scenes:\n{listed}\n\nGive a title, and for each scene in order its picture, motion, people and sound.', _schema(len(lines), False), 400 + 140 * len(lines))
    for s, t in zip(plan['scenes'], lines, strict=True):
        s['narration'] = t
    return plan


# For each look: what the picture is, how it is made, and what is added only when somebody is in it.
STYLE = {
    '3d': ('3D animated cartoon film still', 'cute stylised 3D render, soft rounded shapes, detailed materials, warm global illumination, depth of field', 'big expressive eyes'),
    'cinematic': ('Cinematic film still', 'dramatic lighting, shallow depth of field, rich colour grade, 35mm lens, highly detailed', ''),
    'photo': ('Realistic photograph', 'natural light, sharp focus, fine detail, 50mm lens', ''),
    'anime': ('Anime film scene', 'clean line art, cel shading, luminous sky, detailed scenery', ''),
    'comic': ('Bold comic book illustration', 'thick ink outlines, halftone shading, dynamic composition, vivid flat colours', ''),
    'watercolor': ("Children's storybook watercolour painting", 'soft washes, visible paper texture, gentle colours', ''),
    'clay': ('Handmade clay stop-motion scene', 'plasticine texture with fingerprints, miniature set, soft studio light', ''),
    'product': ('Premium advertising photograph', 'studio lighting, clean elegant background, crisp reflections, commercial product photography', ''),
}
NOBODY = 'There are no people in the picture.'
HUMAN = re.compile(r'\b(person|people|man|men|woman|women|girls?|boys?|child(ren)?|kids?|crowd|family|human|portrait|face|hands?)\b', re.I)
UNSAFE = re.compile(r'\b(nude|naked|nsfw|topless|lingerie|sexual\w*|erotic\w*|gore|dismember\w*)\b', re.I)


# The picture models like to repeat one framing, so each scene is given its own.
SHOTS = ['Eye-level medium shot', 'Low-angle full-body shot from the front', 'Side view full-body shot', 'Close-up shot', 'Three-quarter view from slightly above', 'Full-body shot with a deep background']


def picture_prompt(scene: dict, plan: dict, style: str, index: int | None = None) -> str:
    """What the camera sees, between the two halves of the style. Each named character's look is written out so it stays the same."""
    text, known = clean(scene['picture']).rstrip('.'), False
    for ch in plan.get('characters', []):
        name, look = clean(ch['name']), clean(ch['look']).rstrip('.')
        if name and look and re.search(rf'\b{re.escape(name)}\b', text, re.I):
            text, known = re.sub(rf'\b{re.escape(name)}\b', lambda m: f'{m[0]} ({look})', text, count=1, flags=re.I), True  # noqa: B023
    if UNSAFE.search(text):
        text = UNSAFE.sub('', text) + ', modest, family friendly'
    kind, how, faces = STYLE[style]
    # Picture models love to add a stranger to an empty scene unless they are told not to.
    empty = not known and not scene.get('people', True) and not HUMAN.search(text)
    shot = f' {SHOTS[index % len(SHOTS)]}.' if index is not None else ''
    return f"{kind}.{shot} {text}. {how}{f', {faces}' if faces and known else ''}.{f' {NOBODY}' if empty else ''}"


def motion_prompt(scene: dict, plan: dict, style: str) -> str:
    """The action comes first, because it is what the motion model has to add to the picture."""
    act = clean(scene.get('motion') or '').rstrip('.') or 'The character moves naturally with the whole body, and the surroundings move gently'
    whole = picture_prompt({**scene, 'picture': f"{act}. {clean(scene['picture']).rstrip('.')}"}, plan, style).replace(NOBODY, '')
    return f'{whole.strip()} Expressive, energetic movement of the whole body, the character clearly changes position and pose, smooth and natural.'
