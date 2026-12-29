"""Invents the story and cast and writes the screenplay with a language model that runs on this computer."""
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


STYLES = {
    '3d': 'a cute 3D animated film, for children, animals, fantasy and funny stories', 'cinematic': 'a dramatic live-action film with real people or places', 'photo': 'natural realistic footage, for facts, travel, food and everyday life',
    'anime': 'Japanese animation', 'comic': 'a bold comic book, for superheroes and action', 'watercolor': 'a gentle painted storybook', 'clay': 'handmade clay stop-motion', 'product': 'a polished advert in which the product is the star',
}
VOICES = {
    'af_heart': 'warm woman', 'af_bella': 'lively woman, good for adverts', 'af_nicole': 'soft, whispering woman', 'am_michael': 'calm man, good for facts', 'am_fenrir': 'deep man, good for epic and tense stories', 'am_puck': 'playful man, good for jokes',
    'bf_emma': 'clear British woman, good for history', 'bm_george': 'British storyteller, an older man', 'bm_fable': 'bright British man, good for fairy tales',
}
DIRECTOR = f'''You are the director of a short narrated video. Somebody gives you one request and will not answer any questions, so you decide everything they left out, and you decide it well. Whatever the request does say about the story, people, look, voice, mood or brand, you follow exactly.
- wish: what the request asks for, in one plain English sentence. If it is in another language, or in Hindi typed with English letters, translate it carefully and miss nothing, because everything else follows from this sentence.
- title: short and catchy, 2 to 7 words.
- story: the wish as a whole story, in 3 or 4 sentences of plain English: who it is about, what they want or what goes wrong, what changes, and how it ends. For facts or an advert, write what is shown and said in order, and the thought it ends on. Be concrete. Surprise a little. Never invent prices, awards or promises for a real business.
- characters: the cast. The main character first, then anyone else who appears in more than one scene. Give each a short name; their kind; what they are in one or two words, such as baby elephant, robot, woman, boy; and a look of 10 to 20 words: age, build, hair, skin or fur, colours, clothes. An animal looks like a real animal of its kind, in its natural colour, without clothes unless the request asks for them; one small thing such as a red scarf is fine. A look has only things that never change, so no feelings, no expressions and nothing they do. If the request names or describes someone, keep that. No characters for a video that has none.
- style: {'; '.join(f'{k} = {v}' for k, v in STYLES.items())}.
- voice: the narrator. {'; '.join(f'{k} = {v}' for k, v in VOICES.items())}.
- mood: the mood of the music.'''
SYSTEM = '''You write the screenplay of a short narrated video that people watch to the end. Write in plain, vivid spoken English.
For every scene give:
- narration: the exact words the narrator says. No stage directions, no headings, no emojis, no hashtags, no web addresses.
- picture: what the camera sees at that moment, in one sentence of 15 to 35 words: who or what is in frame, what they are doing, where, and the light. Show the main character large and clearly lit, from the knees up or closer, seen from the front or the side, in the middle of doing something. Describe only visible things. It is one single moment, so never a transition or a before and after. Never ask for written words, letters, logos or split screens in the picture. Animals have trunks, paws, wings or beaks, never hands or fingers. Always call a character by the exact name from the cast, never only "a fox" or "the girl".
- motion: what moves during this scene, in one sentence of 12 to 30 words. Start with the main character and give one large, clear action with the whole body that begins from the picture: walks towards us, turns and looks up, reaches out, jumps, runs. Then what moves around them, such as hair, leaves, rain or light. The action must be big enough to notice on a phone, so never only a flick or a glance, and never write that something is slow, slight, steady or still.
- people: true if any human being is visible in the picture, false for scenes with only animals, things or places.
- sound: the sound of the place, only if its source is really there. Indoors it is nearly always none.'''


def _object(**properties: dict) -> dict:
    return {'type': 'object', 'properties': properties, 'required': list(properties)}


TEXT = {'type': 'string'}
CAST = _object(wish=TEXT, title=TEXT, story=TEXT, characters={'type': 'array', 'maxItems': 4, 'items': _object(name=TEXT, kind={'type': 'string', 'enum': ['person', 'animal', 'creature or thing']}, what=TEXT, look=TEXT)},
               style={'type': 'string', 'enum': list(STYLES)}, voice={'type': 'string', 'enum': list(VOICES)}, mood={'type': 'string', 'enum': MOODS})


def _screenplay(n: int, narration: bool) -> dict:
    scene = {'picture': TEXT, 'motion': TEXT, 'people': {'type': 'boolean'}, 'sound': {'type': 'string', 'enum': SOUNDS}}
    return _object(scenes={'type': 'array', 'minItems': n, 'maxItems': n, 'items': _object(**({'narration': TEXT} if narration else {}), **scene)})


HEARD = {'rain': r'rain|storm|drizzl', 'wind': r'wind|storm|hill|mountain|desert|savann|field|cliff|snow|sky|breeze', 'sea': r'\bsea|ocean|beach|waves?\b|shore|coast|harbou?r|ship|\bboat', 'birds': r'bird|forest|garden|\bpark|meadow|trees?\b|savann|jungle|grass|farm', 'fire': r'fire|flame|torch|candle', 'city': r'city|street|traffic|town|market|crowd'}


def fitting_sounds(scenes: list[dict]) -> list[dict]:
    """The model likes to add rain to a kitchen, so a sound stays only where its source is seen or mentioned."""
    for s in scenes:
        if not re.search(HEARD.get(s.get('sound'), '$^'), f"{s['picture']} {s['narration']}", re.I):
            s['sound'] = 'none'
    return scenes


def words(text: str) -> int:
    return len(text.split())


def scene_count(prompt: str, seconds: int) -> int:
    """As many scenes as the prompt lists, or enough to keep each one short enough for one moving clip."""
    listed = [int(n) for n in re.findall(r'\bscene\s*#?\s*(\d{1,2})\b', prompt, re.I)]
    if len(set(listed)) > 1 and set(listed) == set(range(1, max(listed) + 1)) and 2 <= seconds / max(listed) <= 12:
        return max(listed)
    return max(3, min(18, round(seconds / 4)))


def given_words(prompt: str) -> str:
    """The narration, when the prompt spells it out, as in: Voiceover: "..." """
    found = re.finditer(r'\b(?:voice[\s-]?over|narration|narrator(?: says)?|script)\b[^\S\n]*[:=-]?\s*(?:"([^"]+)"|“([^”]+)”)', prompt, re.I)
    text = next((clean(m[1] or m[2]) for m in reversed(list(found))), '')  # the last one, in case a change replaced it
    return text if words(text) >= 5 else ''


def clean(text: str) -> str:
    text = re.sub(r'[*_#`~]+|\[[^\]]*\]|https?://\S+', ' ', text)
    text = re.sub(r'[\U0001F000-\U0001FFFF\u2600-\u27BF\uFE0F\u200d]', '', text)
    return re.sub(r'\s+', ' ', text).strip()


def write(prompt: str, seconds: int, before: dict | None = None) -> dict:
    """Everything the video needs, from one prompt: first the story and the cast, then the screenplay. `before` is the plan of the video that the prompt changes."""
    old = ''
    if before:
        old = ('\n\nThis video was made before, and the person now asks for a change. Keep its title, story, names, looks, style and voice word for word, except where the change needs something else:\n'
               + json.dumps({k: before[k] for k in ('title', 'story', 'characters', 'style', 'voice', 'mood')}, ensure_ascii=False))
    plan = _ask(DIRECTOR, f'The request:\n"""{prompt}"""{old}\n\nThe video lasts {seconds} seconds.', CAST, 900)
    said = given_words(prompt)
    lines = share_out(said, scene_count(prompt, seconds)) if said else []
    n, target = len(lines) or scene_count(prompt, seconds), round(seconds * WORDS_PER_SECOND)
    cast = '\n'.join(f"- {c['name']}, {c['what']}: {c['look']}" for c in plan['characters']) or 'Nobody'
    ask = (f'The request:\n"""{prompt}"""\n\nIn short: {plan["wish"]}\nTitle: {plan["title"]}\nStory: {plan["story"]}\nCast:\n{cast}\n\nWrite the screenplay of this {seconds}-second video with exactly {n} scenes that tell the whole story. '
           'If the request describes its scenes, follow them in the same order. Use only the cast, and other people only in the background. ')
    if before:
        ask += '\nThe narration of the earlier video was:\n' + '\n'.join(s['narration'] for s in before['scenes']) + '\nKeep what still fits, and make the change that was asked for easy to notice.\n'
    if lines:
        # The words are fixed, so only the pictures are written.
        plan['scenes'] = _ask(SYSTEM, ask + 'The narration is fixed:\n' + '\n'.join(f'{i + 1}. {t}' for i, t in enumerate(lines)), _screenplay(n, False), 400 + 140 * n)['scenes']
        for s, t in zip(plan['scenes'], lines, strict=True):
            s['narration'] = t
        fitting_sounds(plan['scenes'])
        return plan
    ask += (f'The whole narration must be about {target} words, so {round(target / n)} to {round(target / n) + 3} words in each scene. '
            'Open with a line that makes people stop scrolling. Then something happens because of it, and the last scene completes exactly what the request promises, with a line people remember. '
            'Every line is a full, flowing sentence that follows from the line before.')
    best = None
    for _ in range(3):
        scenes = _ask(SYSTEM, ask if not best else ask + f'\nYour last draft had {best[1]} words of narration. It must have about {target}.', _screenplay(n, True), 400 + 170 * n)['scenes']
        total = sum(words(s['narration']) for s in scenes)
        if all(s['narration'].strip() and s['picture'].strip() for s in scenes) and (not best or abs(total - target) < abs(best[1] - target)):
            best = (scenes, total)
        if best and -0.1 * target <= best[1] - target <= target * 0.2:
            break
    if not best:
        raise RuntimeError('The script writer did not produce a usable script.')
    return polish({**plan, 'scenes': fitting_sounds(best[0])}, prompt)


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


def share_out(text: str, n: int) -> list[str]:
    """Cuts fixed words into at most n lines of similar length, at the ends of sentences and phrases where possible. Every word is kept."""
    w = text.split()
    n = max(1, min(n, len(w) // 3))
    ideal = len(w) / n
    stop = [0 if x[-1] in '.!?…' or x[-2:-1] in ('.', '!', '?') else 0.15 if x[-1] in ',;:—' else 1.5 for x in w]
    # best[i] is the cheapest way to cut the first i words into k lines.
    best: list[tuple[float, list[int]]] = [(0.0, [])] + [(float('inf'), [])] * len(w)
    for k in range(1, n + 1):
        new: list[tuple[float, list[int]]] = [(float('inf'), [])] * (len(w) + 1)
        for i in range(k, len(w) + 1):
            for j in range(k - 1, i):
                cost = best[j][0] + ((i - j - ideal) / ideal) ** 2 + (stop[i - 1] if i < len(w) else 0)
                if cost < new[i][0]:
                    new[i] = (cost, [*best[j][1], i])
        best = new
    cuts = [0, *best[-1][1]]
    return [' '.join(w[a:b]) for a, b in zip(cuts, cuts[1:], strict=False)]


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


def named(plan: dict, text: str) -> list[dict]:
    return [c for c in plan.get('characters', []) if clean(c['name']) and re.search(rf"\b{re.escape(clean(c['name']))}\b", text, re.I)]


def as_animals(text: str) -> str:
    """A "she", a "face" or a "hand" is enough for the picture models to paint a girl in place of an elephant."""
    for a, b in ((r'\b(?:fe)?male\s+', ''), (r'\b(?:her|his)\b', 'its'), (r'\b(?:she|he)\b', 'it'), (r'\b(?:hand|finger)(s?)\b', r'foot\1'), (r'\bfoots\b', 'feet'), (r'\bface\b', 'head')):
        text = re.sub(a, b, text, flags=re.I)
    return text


def picture_prompt(scene: dict, plan: dict, style: str, index: int | None = None) -> str:
    """What the camera sees, between the two halves of the style. Each named character's look is written out so it stays the same."""
    text = clean(scene['picture']).rstrip('.')
    # "A young elephant" is the elephant of the story, also when the writer forgot to use its name.
    for ch in plan.get('characters', []):
        noun = clean(ch.get('what') or '').lower().split()[-1:]
        if noun and ch.get('kind', 'person') != 'person' and ch not in named(plan, text):
            text = re.sub(rf'\b(?:an?|the)\s+(?:\w+\s+)?{re.escape(noun[0])}\b', lambda _: clean(ch['name']), text, count=1, flags=re.I)  # noqa: B023
    cast = named(plan, text)
    animals = bool(cast) and all(c.get('kind', 'person') != 'person' for c in cast) and not HUMAN.search(as_animals(text))
    if animals:
        text = as_animals(text)
    for ch in cast:
        name, look, what = re.escape(clean(ch['name'])), clean(ch['look']).rstrip('.'), clean(ch.get('what') or '').lower()
        if ch.get('kind', 'person') != 'person' and what:
            # The name goes too: "Lila" is a girl to a picture model.
            text = re.sub(rf'\b{name}\b', f'the {what}', text, flags=re.I).replace(f'the {what}', f'the {what} ({as_animals(look)})', 1)
        elif look:
            text = re.sub(rf'\b{name}\b', lambda m: f'{m[0]} ({look})', text, count=1, flags=re.I)  # noqa: B023
    known = bool(cast)
    if UNSAFE.search(text):
        text = UNSAFE.sub('', text) + ', modest, family friendly'
    kind, how, faces = STYLE[style]
    # Picture models love to add a stranger to an empty scene unless they are told not to.
    empty = animals or not known and not scene.get('people', True) and not HUMAN.search(text)
    shot = f' {SHOTS[index % len(SHOTS)]}.' if index is not None else ''
    return f"{kind}.{shot} {text}. {how}{f', {faces}' if faces and known else ''}.{f' {NOBODY}' if empty else ''}"


def motion_prompt(scene: dict, plan: dict, style: str) -> str:
    """The action comes first, because it is what the motion model has to add to the picture."""
    act = clean(scene.get('motion') or '').rstrip('.') or 'The character moves naturally with the whole body, and the surroundings move gently'
    whole = picture_prompt({**scene, 'picture': f"{act}. {clean(scene['picture']).rstrip('.')}"}, plan, style).replace(NOBODY, '')
    return f'{whole.strip()} Expressive, energetic movement of the whole body, the character clearly changes position and pose, smooth and natural.'
