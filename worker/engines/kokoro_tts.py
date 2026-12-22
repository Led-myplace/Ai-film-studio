"""Kokoro-82M text-to-speech (Apache-2.0) for the AI Film Studio render worker.

Install on the worker:  pip install "torch==2.8.0" "kokoro>=0.9" soundfile
(newer torch releases removed torch.jit.script, which spaCy needs for Kokoro English)
Kokoro downloads its ~330 MB weights from Hugging Face on first use; the worker only runs
this script after an administrator approved the model download in the Model Centre.
Usage: kokoro_tts.py --voice af_heart --speed 1.0 --lang en --in line.txt --out line.wav
"""
import argparse
import sys

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--voice", default="af_heart")
    ap.add_argument("--speed", type=float, default=1.0)
    ap.add_argument("--lang", default="en")
    ap.add_argument("--in", dest="inp", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    try:
        from kokoro import KPipeline
        import numpy as np
        import soundfile as sf
    except ImportError as e:  # reported to the user as a clear failure, never silently skipped
        print(f"Kokoro is not installed: {e}. Run: pip install kokoro soundfile", file=sys.stderr)
        return 2
    with open(a.inp, encoding="utf-8") as f:
        text = f.read().strip()
    if not text:
        print("empty text", file=sys.stderr)
        return 3
    # Kokoro voice ids start with the language code: a=US English, b=UK English, h=Hindi,
    # e=Spanish, f=French, i=Italian, j=Japanese, p=Portuguese, z=Mandarin.
    lang_code = a.voice[0] if a.voice[:1] in "abhefijpz" else ("h" if a.lang == "hi" else "a")
    pipe = KPipeline(lang_code=lang_code)
    chunks = [audio for _, _, audio in pipe(text, voice=a.voice, speed=max(0.5, min(2.0, a.speed)))]
    if not chunks:
        print("Kokoro produced no audio", file=sys.stderr)
        return 4
    audio = np.concatenate([np.asarray(c, dtype=np.float32) for c in chunks])
    sf.write(a.out, audio, 24000, subtype="PCM_16")
    return 0

if __name__ == "__main__":
    sys.exit(main())
