// Audio production: dialogue (TTS engines from the model register), generated score, ambience,
// foley and effects (procedural synthesis: licence-clean), stems, mixing with ducking, loudness
// normalization/mastering, and measurement.
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { SR, ffmpeg, readPcm, run, writeWav, has } from './util.mjs';

// ---------------- Text to speech ----------------

const ESPEAK_LANG = { en: 'en', hi: 'hi', ta: 'ta', te: 'te', bn: 'bn', mr: 'mr', gu: 'gu', kn: 'kn', ml: 'ml', pa: 'pa', ur: 'ur', es: 'es', fr: 'fr', de: 'de' };

/**
 * Synthesizes one line. engine comes from the model register entry the server selected
 * (licence-verified and enabled). Returns { file, engine, voice } or throws with the reason.
 */
export async function speak({ engineModel, voice, text, language, vocal, outFile, tmpDir, gender }) {
  const engine = engineModel?.config?.engine;
  if (!engine) throw new Error('No text-to-speech model is enabled with a verified licence (Admin > Models).');
  const rate = Math.max(0.6, Math.min(1.5, (vocal?.pace ?? 1) * (voice?.rate ?? 1)));
  const pitch = (vocal?.pitch ?? 0) + (voice?.pitch ?? 0);
  const textFile = join(tmpDir, `line-${Math.random().toString(36).slice(2)}.txt`);
  await writeFile(textFile, text, 'utf8');
  if (engine === 'espeak') {
    const bin = (await has('espeak-ng', ['--version'])) ? 'espeak-ng' : 'espeak';
    const lang = ESPEAK_LANG[language] ?? 'en';
    const variant = String(voice?.voice ?? '').includes('+') ? String(voice.voice).split('+')[1] : gender === 'female' ? 'f3' : 'm3';
    const amp = Math.round(100 * Math.max(0.5, Math.min(1.6, vocal?.volume ?? 1)));
    await run(bin, ['-v', `${lang}+${variant}`, '-s', String(Math.round(160 * rate)), '-p', String(Math.round(50 + pitch * 40)), '-a', String(amp), '-f', textFile, '-w', outFile]);
    return { engine: 'espeak', voice: `${lang}+${variant}` };
  }
  if (engine === 'kokoro') {
    const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    const script = new URL('./engines/kokoro_tts.py', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
    await run(python, [script, '--voice', String(voice?.voice ?? 'af_heart'), '--speed', String(rate), '--lang', language, '--in', textFile, '--out', outFile], { timeoutMs: 10 * 60_000 });
    return { engine: 'kokoro', voice: String(voice?.voice ?? 'af_heart') };
  }
  if (engine === 'piper') {
    const model = process.env.PIPER_VOICE_DIR ? join(process.env.PIPER_VOICE_DIR, `${voice?.voice ?? 'en_US-lessac-medium'}.onnx`) : null;
    if (!model) throw new Error('Piper needs PIPER_VOICE_DIR pointing at installed voice files.');
    await run('piper', ['--model', model, '--output_file', outFile, '--length_scale', String(1 / rate)], { input: text });
    return { engine: 'piper', voice: String(voice?.voice) };
  }
  throw new Error(`TTS engine "${engine}" is not supported by this worker.`);
}

// ---------------- Procedural synthesis (generated, licence-clean) ----------------

function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1; }
const midi = (n) => 440 * 2 ** ((n - 69) / 12);

export function synthPad(ms, { mode = 'major', root = 60, bpm = 68, intensity = 0.4, filtered = 0 }) {
  const n = Math.round((ms / 1000) * SR);
  const out = new Float32Array(n);
  const prog = mode === 'minor' ? [[0, 3, 7], [-4, 0, 3], [-2, 2, 5], [-5, -1, 2]] : [[0, 4, 7], [-3, 0, 4], [-7, -3, 0], [-5, -1, 2]];
  const barLen = Math.round(((60 / bpm) * 4) * SR);
  const amp = 0.08 + intensity * 0.06;
  for (let i = 0; i < n; i++) {
    const bar = Math.floor(i / barLen) % prog.length;
    const pos = (i % barLen) / barLen;
    const env = Math.min(1, pos * 8) * (1 - Math.max(0, pos - 0.85) * 3);
    let s = 0;
    for (const iv of prog[bar]) {
      const f = midi(root + iv);
      s += Math.sin((2 * Math.PI * f * i) / SR) * 0.6 + Math.sin((2 * Math.PI * f * 2.003 * i) / SR) * (filtered ? 0.05 : 0.18);
    }
    out[i] = (s / 3) * amp * env * Math.min(1, i / (SR * 2)) * Math.min(1, (n - i) / (SR * 2));
  }
  return out;
}

export function synthPulse(ms, { root = 57, bpm = 96, intensity = 0.6 }) {
  const n = Math.round((ms / 1000) * SR);
  const out = synthPad(ms, { mode: 'minor', root, bpm: bpm / 2, intensity: intensity * 0.6 });
  const beat = Math.round((60 / bpm) * SR);
  for (let i = 0; i < n; i++) {
    const p = (i % beat) / SR;
    out[i] += Math.sin(2 * Math.PI * midi(root - 24) * p) * Math.exp(-p * 9) * 0.25 * intensity;
  }
  return out;
}

export function synthNoise(ms, kind, params = {}, seed = 7) {
  const n = Math.round((ms / 1000) * SR);
  const out = new Float32Array(n);
  const r = rng(seed);
  let b0 = 0; let b1 = 0; let lp = 0;
  const intensity = Number(params.intensity ?? 0.5);
  for (let i = 0; i < n; i++) {
    const w = r();
    b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; // pink-ish
    const pink = (b0 + b1 + w * 0.18) * 0.25;
    lp += (w - lp) * 0.02;
    const t = i / SR;
    let s = 0;
    switch (kind) {
      case 'rain': s = pink * 0.5 + (r() > 0.9985 ? r() * 0.4 : 0); break;
      case 'wind': s = lp * (0.6 + 0.4 * Math.sin(t * 0.4)) * 3; break;
      case 'traffic': s = lp * 2 + Math.sin(2 * Math.PI * 55 * t) * 0.02 * (0.5 + 0.5 * Math.sin(t * 0.2)); break;
      case 'water': s = lp * 2.2 * (0.6 + 0.4 * Math.sin(t * 1.3)); break;
      case 'birds': s = pink * 0.08 + ((Math.floor(t * 1.7) % 4 === 0) ? Math.sin(2 * Math.PI * (3200 + 600 * Math.sin(t * 40)) * t) * 0.05 * Math.max(0, Math.sin(t * 12)) : 0); break;
      case 'crowd': s = lp * 1.5 * (0.7 + 0.3 * Math.sin(t * 3.1)) + pink * 0.1; break;
      case 'roomtone_busy': s = pink * 0.12 + lp * 0.6; break;
      case 'thunder': s = 0; break;
      default: s = pink * 0.05;
    }
    out[i] = s * intensity;
  }
  if (kind === 'thunder') {
    const count = Number(params.count ?? 2);
    for (let k = 0; k < count; k++) {
      const at = Math.floor(((k + 0.5) / count) * n);
      for (let i = 0; i < SR * 3 && at + i < n; i++) out[at + i] += r() * Math.exp(-i / (SR * 0.8)) * 0.5;
    }
  }
  return out;
}

export function synthFoley(ms, gen, params = {}, seed = 3) {
  const n = Math.round((ms / 1000) * SR);
  const out = new Float32Array(n);
  const r = rng(seed);
  const hit = (at, dur, amp, tone = 0) => { for (let i = 0; i < dur * SR && at + i < n; i++) { const p = i / SR; out[at + i] += (r() * 0.7 + (tone ? Math.sin(2 * Math.PI * tone * p) * 0.6 : 0)) * Math.exp(-p * (12 / dur)) * amp; } };
  if (gen === 'footsteps') { const step = Math.round(SR / Number(params.rate ?? 1.8)); for (let a = 0; a < n; a += step) hit(a, 0.12, 0.5, params.surface === 'street' ? 0 : 90); }
  else if (gen === 'door') { hit(0, 0.25, 0.6, 70); hit(Math.round(SR * 0.4), 0.3, 0.7, 55); }
  else if (gen === 'impact') hit(0, 0.6, 0.9, 60);
  else if (gen === 'gunshot') hit(0, 0.9, 1, 0);
  else if (gen === 'phone') { for (let k = 0; k < 2; k++) for (let i = 0; i < SR * 0.4; i++) { const at = Math.round(k * SR * 0.6) + i; if (at < n) out[at] += Math.sin(2 * Math.PI * 440 * (i / SR)) * Math.sin(2 * Math.PI * 480 * (i / SR)) * 0.3; } }
  else if (gen === 'clock') { for (let a = 0; a < n; a += SR) hit(a, 0.03, 0.3, 2000); }
  else hit(0, 0.2, 0.3, 0);
  return out;
}

/** Places clips (Float32Array at SR) on a stem of the given length. */
export function stem(ms, clips) {
  const out = new Float32Array(Math.round((ms / 1000) * SR));
  for (const c of clips) {
    const at = Math.round((c.startMs / 1000) * SR);
    const g = 10 ** ((c.gainDb ?? 0) / 20);
    for (let i = 0; i < c.pcm.length && at + i < out.length; i++) if (at + i >= 0) out[at + i] += c.pcm[i] * g;
  }
  return out;
}

/**
 * Mixes stems: music + ambience are ducked under dialogue (sidechain), then the mix is
 * loudness-normalized (EBU R128) and true-peak limited. Returns the master WAV path.
 */
export async function mixMaster({ dir, dialogue, music, ambience, sfx, masterLufs = -16, truePeak = -1.5, duckingDb = -10, name = 'mix' }) {
  const out = join(dir, `${name}.wav`);
  const ratio = Math.max(2, Math.min(20, Math.abs(duckingDb) / 2));
  await ffmpeg([
    '-i', dialogue, '-i', music, '-i', ambience, '-i', sfx,
    '-filter_complex',
    `[0:a]asplit=2[d1][dsc];[1:a][2:a]amix=inputs=2:normalize=0[bed];[bed][dsc]sidechaincompress=threshold=0.02:ratio=${ratio}:attack=20:release=400[ducked];` +
    `[d1][ducked][3:a]amix=inputs=3:normalize=0,highpass=f=40,loudnorm=I=${masterLufs}:TP=${truePeak}:LRA=11,alimiter=limit=${10 ** (truePeak / 20)}:level=false[m]`,
    '-map', '[m]', '-ar', String(SR), '-ac', '2', out,
  ]);
  return out;
}

/** Dialogue clean-up: gentle high-pass + FFT denoise. */
export async function cleanDialogue(inFile, outFile) {
  await ffmpeg(['-i', inFile, '-af', 'highpass=f=80,afftdn=nf=-30', '-ar', String(SR), '-ac', '1', outFile]);
  return outFile;
}

export async function loadPcm(file) { return readPcm(file); }
export { writeWav };

// ---------------- Measurement ----------------

export async function measureAudio(file) {
  const res = {};
  try {
    const { err } = await run(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-']);
    const I = /I:\s+(-?[\d.]+) LUFS/.exec(err.split('Summary:').pop() ?? '');
    const P = /Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(err.split('Summary:').pop() ?? '');
    if (I) res.integratedLufs = Number(I[1]);
    if (P) res.truePeakDb = P[1] === '-inf' ? -120 : Number(P[1]);
  } catch { /* leave undefined: QC reports not measured */ }
  try {
    const { err } = await run(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'astats=metadata=0:reset=0', '-f', 'null', '-']);
    const clips = [...err.matchAll(/Number of (?:clipped|Peak count) samples?:\s*(\d+)/gi)].map((m) => Number(m[1]));
    const peakLevel = /Peak level dB:\s*(-?[\d.]+)/.exec(err.split('Overall').pop() ?? '');
    res.clippedSamples = peakLevel && Number(peakLevel[1]) >= -0.01 ? (clips[clips.length - 1] ?? 1) : 0;
  } catch { /* ignore */ }
  return res;
}
