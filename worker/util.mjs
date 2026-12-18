// Shared helpers for the render worker: process execution, ffmpeg/ffprobe, WAV I/O.
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

/** Runs a command without a shell (no injection), returns stdout/stderr. Rejects on non-zero exit. */
export function run(cmd, args, { input, timeoutMs = 30 * 60_000, env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], env: env ?? safeEnv(), cwd, windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`${cmd} timed out`)); }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; if (out.length > 20e6) out = out.slice(-10e6); });
    p.stderr.on('data', (d) => { err += d; if (err.length > 20e6) err = err.slice(-10e6); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ out, err });
      else reject(new Error(`${cmd} exited with ${code}: ${err.slice(-1500)}`));
    });
    if (input !== undefined) p.stdin.end(input); else p.stdin.end();
  });
}

/** Child processes never receive the worker token or other secrets. */
export function safeEnv() {
  const keep = ['PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'APPDATA', 'LOCALAPPDATA', 'HF_HOME', 'XDG_CACHE_HOME', 'CUDA_VISIBLE_DEVICES', 'PYTHONIOENCODING', 'ESPEAK_DATA_PATH'];
  const env = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  env.PYTHONIOENCODING = 'utf-8';
  return env;
}

export async function has(cmd, args = ['--version']) {
  try { await run(cmd, args, { timeoutMs: 15000 }); return true; } catch { return false; }
}

export const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
export const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

export function ffmpeg(args, opts) { return run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], opts); }

export async function probe(file) {
  const { out } = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]);
  return JSON.parse(out);
}

// ---------- WAV (16-bit PCM mono) ----------
export const SR = 48000;

export function wavBuffer(samples, sr = SR) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return buf;
}

export async function writeWav(file, samples, sr = SR) { await writeFile(file, wavBuffer(samples, sr)); }

/** Reads any audio file as mono float PCM at SR (via ffmpeg). */
export async function readPcm(file, sr = SR) {
  const tmp = file + '.f32';
  await ffmpeg(['-i', file, '-ac', '1', '-ar', String(sr), '-f', 'f32le', tmp]);
  const b = await readFile(tmp);
  return new Float32Array(b.buffer, b.byteOffset, Math.floor(b.byteLength / 4));
}

/** RMS envelope (0..1) at a given frame rate: drives mouth shapes in the CPU animatic. */
export function envelope(pcm, fps, sr = SR) {
  const hop = Math.round(sr / fps);
  const out = [];
  let peak = 1e-6;
  for (let i = 0; i < pcm.length; i += hop) {
    let s = 0;
    const end = Math.min(pcm.length, i + hop);
    for (let j = i; j < end; j++) s += pcm[j] * pcm[j];
    const r = Math.sqrt(s / Math.max(1, end - i));
    out.push(r);
    if (r > peak) peak = r;
  }
  return out.map((r) => Math.min(1, r / (peak * 0.7)));
}

// ---------- Minimal ZIP writer (store, no compression) for audio stems ----------
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

export function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const crc = crc32(f.data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(0, 8); h.writeUInt32LE(0, 10);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(f.data.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    parts.push(h, name, f.data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0, 8); c.writeUInt16LE(0, 10); c.writeUInt32LE(0, 12);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(f.data.length, 20); c.writeUInt32LE(f.data.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt16LE(0, 30); c.writeUInt16LE(0, 32); c.writeUInt16LE(0, 34); c.writeUInt16LE(0, 36); c.writeUInt32LE(0, 38); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + f.data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

export function srtTime(ms) {
  const h = Math.floor(ms / 3600000); const m = Math.floor((ms % 3600000) / 60000); const s = Math.floor((ms % 60000) / 1000); const r = Math.floor(ms % 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
}

export function toSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.startMs)} --> ${srtTime(c.endMs)}\n${c.text}\n`).join('\n');
}

export function toVtt(cues) {
  return 'WEBVTT\n\n' + cues.map((c) => `${srtTime(c.startMs).replace(',', '.')} --> ${srtTime(c.endMs).replace(',', '.')}\n${c.text}\n`).join('\n');
}
