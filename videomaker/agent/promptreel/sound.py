"""Background music and sounds, played by a small synthesizer. Nothing is sampled, so there is nothing to license."""
import numpy as np

RATE = 48000
MOODS = {
    # beats a minute, chords as semitones from the root, root note, beat strength, brightness
    'calm': (72, [(0, 4, 7, 11), (-3, 0, 4, 7), (5, 9, 12, 16), (-5, 2, 7, 11)], 48, 0.0, 0.35),
    'happy': (108, [(0, 4, 7, 12), (7, 11, 14, 19), (9, 12, 16, 21), (5, 9, 12, 17)], 50, 0.6, 0.7),
    'epic': (92, [(0, 3, 7, 12), (-4, 0, 3, 8), (3, 7, 10, 15), (-2, 2, 5, 10)], 45, 1.0, 0.6),
    'sad': (62, [(0, 3, 7, 10), (-4, 0, 3, 7), (-7, 0, 5, 8), (-5, 2, 5, 11)], 45, 0.0, 0.25),
    'tense': (84, [(0, 3, 7, 8), (0, 3, 6, 8), (-1, 3, 6, 11), (0, 1, 7, 12)], 40, 0.45, 0.4),
}


def _hz(note: float) -> float:
    return 440 * 2 ** ((note - 69) / 12)


def _add(track: np.ndarray, at: float, s: np.ndarray, pan: float = 0.0, gain: float = 1.0) -> None:
    i = int(at * RATE)
    n = min(len(s), len(track) - i)
    if n > 0:
        track[i:i + n, 0] += s[:n] * gain * (1 - pan) ** 0.5
        track[i:i + n, 1] += s[:n] * gain * (1 + pan) ** 0.5


def _pad(f: float, d: float, bright: float) -> np.ndarray:
    t = np.arange(int(d * RATE)) / RATE
    s = sum(np.sin(2 * np.pi * f * k * (1 + dt) * t + k * dt * 900) * bright ** (k - 1) / k for k in range(1, 6) for dt in (-0.0018, 0.0021))
    return s * np.clip(t / (d * 0.35), 0, 1) * np.clip((d - t) / (d * 0.35), 0, 1)


def _pluck(f: float, d: float, bright: float) -> np.ndarray:
    t = np.arange(int(d * RATE)) / RATE
    return sum(np.sin(2 * np.pi * f * k * t) * np.exp(-t * (2.6 + 2.4 * k)) * bright ** (k - 1) for k in range(1, 7)) * np.clip(t / 0.004, 0, 1)


def _room(x: np.ndarray, rng: np.random.Generator, seconds: float = 1.8) -> np.ndarray:
    n = int(seconds * RATE)
    size = 1 << int(np.ceil(np.log2(len(x) + n)))
    out = np.empty_like(x)
    for ch in range(2):
        ir = rng.standard_normal(n) * np.exp(-np.arange(n) / RATE * 3.4)
        ir = np.convolve(ir, np.ones(12) / 12, 'same')
        ir /= np.sqrt((ir ** 2).sum())
        out[:, ch] = np.fft.irfft(np.fft.rfft(x[:, ch], size) * np.fft.rfft(ir, size), size)[:len(x)]
    return out


def music(mood: str, seconds: float, seed: int) -> np.ndarray:
    bpm, chords, root, beat, bright = MOODS[mood]
    rng, spb = np.random.default_rng(seed), 60 / bpm
    root += int(rng.integers(-2, 3))
    out, bar = np.zeros((int(seconds * RATE), 2)), spb * 4
    pattern = rng.permutation(8)
    kick_t = np.arange(int(0.35 * RATE)) / RATE
    kick = np.sin(2 * np.pi * (48 * kick_t + 9 * (1 - np.exp(-kick_t * 28)))) * np.exp(-kick_t * 11)
    hat = rng.standard_normal(int(0.05 * RATE)) * np.exp(-np.arange(int(0.05 * RATE)) / RATE * 90)
    hat = np.diff(hat, prepend=0)
    for b in range(int(np.ceil(seconds / bar))):
        chord, at = chords[b % 4], b * bar
        level = min(1, 0.45 + 0.2 * b) if at < seconds * 0.8 else 0.85
        for i, c in enumerate(chord):
            _add(out, at, _pad(_hz(root + 12 + c), bar * 1.3, bright * 0.7), (i - 1.5) * 0.35, 0.05 * level)
        _add(out, at, _pad(_hz(root + chord[0]), bar * 1.1, 0.4), 0, 0.09 * level)
        for k in range(8):
            if mood in ('calm', 'sad') and (k + b) % 2:
                continue
            note = root + 24 + chord[pattern[k] % 4] + (12 if pattern[k] > 5 else 0)
            _add(out, at + k * spb / 2 + rng.uniform(0, 0.008), _pluck(_hz(note), 1.6, bright), rng.uniform(-0.5, 0.5), 0.10 * level * rng.uniform(0.7, 1))
        if beat and b >= 1:
            for k in range(4):
                if k % 2 == 0 or mood == 'happy':
                    _add(out, at + k * spb, kick, 0, 0.42 * beat * level)
                _add(out, at + (k + 0.5) * spb, hat, 0.3, 0.10 * beat * level)
    out = out * 0.8 + _room(out, rng) * 0.35
    fade = min(2.5, seconds / 4)
    t = np.arange(len(out)) / RATE
    out *= (np.clip(t / 0.4, 0, 1) * np.clip((seconds - t) / fade, 0, 1))[:, None]
    return (out / (np.abs(out).max() + 1e-9)).astype(np.float32)


def _noise(n: int, rng: np.random.Generator, low: float, high: float) -> np.ndarray:
    """Noise between two frequencies."""
    spec = np.fft.rfft(rng.standard_normal(n))
    f = np.fft.rfftfreq(n, 1 / RATE)
    spec *= 1 / (1 + (low / np.maximum(f, 1)) ** 4) / (1 + (f / high) ** 4)
    s = np.fft.irfft(spec, n)
    return s / (s.std() + 1e-9)


def ambience(kind: str, seconds: float, seed: int) -> np.ndarray:
    n, rng = int(seconds * RATE), np.random.default_rng(seed)
    t, out = np.arange(n) / RATE, np.zeros((n, 2), np.float32)
    if kind == 'none' or n < RATE // 2:
        return out
    slow = lambda rate, lo: lo + (1 - lo) * (0.5 + 0.5 * np.sin(2 * np.pi * rate * t + rng.uniform(0, 6)))  # noqa: E731
    for ch in range(2):
        if kind == 'rain':
            s = _noise(n, rng, 900, 9000) * 0.5 + _noise(n, rng, 200, 1200) * 0.2
        elif kind == 'wind':
            s = _noise(n, rng, 150, 650) * slow(0.13, 0.25)
        elif kind == 'sea':
            s = _noise(n, rng, 180, 2600) * slow(0.11, 0.12) ** 2
        elif kind == 'city':
            s = _noise(n, rng, 60, 420) * 0.6 + _noise(n, rng, 300, 1800) * 0.12
        elif kind == 'fire':
            s = _noise(n, rng, 90, 500) * 0.25
            for at in rng.uniform(0, seconds, int(seconds * 9)):
                i, m = int(at * RATE), min(500, n - int(at * RATE))
                s[i:i + m] += rng.standard_normal(m) * np.exp(-np.arange(m) / 60) * rng.uniform(0.5, 3)
        else:  # birds
            s = _noise(n, rng, 300, 2500) * 0.06
        out[:, ch] = s
    if kind == 'birds':
        for at in np.arange(0.3, seconds, 0.9) + rng.uniform(-0.25, 0.25, len(np.arange(0.3, seconds, 0.9))):
            f, pan = rng.uniform(2600, 4600), rng.uniform(-0.8, 0.8)
            for k in range(int(rng.integers(2, 6))):
                u = np.arange(int(0.09 * RATE)) / RATE
                chirp = np.sin(2 * np.pi * (f * u + rng.uniform(-9000, 9000) * u ** 2)) * np.sin(np.pi * u / 0.09) ** 2
                tmp = out.astype(np.float64)
                _add(tmp, max(0, at) + k * 0.13, chirp, pan, 0.8)
                out = tmp.astype(np.float32)
    edge = np.clip(np.minimum(t, seconds - t) / 0.5, 0, 1)
    return (out * edge[:, None] / (np.abs(out).max() + 1e-9)).astype(np.float32)


def whoosh(seed: int) -> np.ndarray:
    n = int(0.7 * RATE)
    u = np.arange(n) / n
    s = _noise(n, np.random.default_rng(seed), 300, 3200) * np.sin(np.pi * u ** 0.8) ** 3
    return (np.stack([s * (1 - u) ** 0.5, s * u ** 0.5], 1) / np.abs(s).max()).astype(np.float32)


def duck(voice: np.ndarray, floor: float = 0.32) -> np.ndarray:
    """How loud the music may be: lower while someone speaks, with a soft return."""
    hop = RATE // 100
    env = np.sqrt(np.add.reduceat(voice ** 2, np.arange(0, len(voice), hop)) / hop)
    on, g, out = env > 0.012, 1.0, np.empty(len(env))
    hold = 0
    for i, v in enumerate(on):
        hold = 35 if v else hold - 1
        target = floor if hold > 0 else 1.0
        g += (target - g) * (0.18 if target < g else 0.035)
        out[i] = g
    return np.interp(np.arange(len(voice)), np.arange(len(env)) * hop, out).astype(np.float32)
