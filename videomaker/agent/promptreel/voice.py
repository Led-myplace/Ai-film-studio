"""Narration with Kokoro, and when each word is spoken."""
import functools
import re

import numpy as np

from . import models, services

RATE = 24000


@functools.cache
def engine():
    if not models.installed('voice'):
        raise services.NotInstalled('The voice model is not installed. Please run the installer again.')
    from kokoro_onnx import Kokoro
    f = models.CATALOG['voice']['files']
    return Kokoro(str(f[0]['to']), str(f[1]['to']))


def speak(text: str, voice: str, speed: float = 1.0) -> tuple[np.ndarray, list[tuple[str, float, float]]]:
    """Audio at 24 kHz, and (word, start, end) in seconds."""
    lang = 'en-gb' if voice[0] == 'b' else 'en-us'
    audio, rate, timing = engine().create_timed(text, voice=voice, speed=speed, lang=lang)
    assert rate == RATE
    return audio.astype(np.float32), word_times(text, len(audio) / rate, timing, lang)


def word_times(text: str, seconds: float, timing=(), lang: str | None = None) -> list[tuple[str, float, float]]:
    words = text.split()
    groups: list[tuple[float, float]] = []
    if timing:  # one group of phonemes between spaces for each spoken word
        start = end = None
        for t in timing:
            if t.phoneme.isspace():
                if start is not None:
                    groups.append((start, end))
                start = None
            elif re.match(r'\w|[ˈˌ]', t.phoneme):
                start, end = t.start if start is None else start, t.end
        if start is not None:
            groups.append((start, end))
    if len(groups) == len(words):
        return [(w, a, b) for w, (a, b) in zip(words, groups, strict=True)]
    # Numbers and joined words break the match, so share the time out by how long each word sounds, with room for punctuation.
    sounds = (lambda w: re.sub(r'\W', '', engine().tokenizer.phonemize(w, lang))) if lang else (lambda w: re.sub(r'\W', '', w))
    weight = [max(2, len(sounds(w))) + 1.5 for w in words]
    pause = [5 if re.search(r'[.!?…]["”’)]*$', w) else 2.5 if w[-1] in ',;:—' else 0 for w in words]
    unit, t, out = seconds / max(1, sum(weight) + sum(pause[:-1])), 0.0, []
    for w, a, p in zip(words, weight, pause, strict=True):
        out.append((w, t, t + a * unit))
        t += (a + p) * unit
    return out
