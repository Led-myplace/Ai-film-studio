// Real measurements of a rendered file. Quality control on the server uses only these numbers;
// anything not measured here is reported as "not run", never as passed.
import { FFMPEG, probe, run } from './util.mjs';
import { measureAudio } from './audio.mjs';

function segments(text, startRe, endRe) {
  const starts = [...text.matchAll(startRe)].map((m) => Number(m[1]) * 1000);
  const ends = [...text.matchAll(endRe)].map((m) => Number(m[1]) * 1000);
  return starts.map((s, i) => ({ startMs: Math.round(s), endMs: Math.round(ends[i] ?? s) }));
}

export async function measureFile(file) {
  const info = await probe(file);
  const v = info.streams.filter((s) => s.codec_type === 'video');
  const a = info.streams.filter((s) => s.codec_type === 'audio');
  const sub = info.streams.filter((s) => s.codec_type === 'subtitle');
  const [num, den] = String(v[0]?.r_frame_rate ?? '0/1').split('/').map(Number);
  const m = {
    durationMs: Math.round(Number(info.format?.duration ?? 0) * 1000),
    width: v[0]?.width ?? 0,
    height: v[0]?.height ?? 0,
    fps: den ? Math.round((num / den) * 100) / 100 : 0,
    videoStreams: v.length,
    audioStreams: a.length,
    subtitleStreams: sub.length,
    blackSegments: [],
    frozenSegments: [],
    silenceSegments: [],
  };
  if (v.length) {
    const { err } = await run(FFMPEG, ['-hide_banner', '-nostats', '-i', file, '-map', '0:v:0', '-vf', 'blackdetect=d=0.5:pix_th=0.08,freezedetect=n=0.001:d=4', '-f', 'null', '-']);
    m.blackSegments = segments(err, /black_start:([\d.]+)/g, /black_end:([\d.]+)/g);
    m.frozenSegments = segments(err, /freeze_start: ([\d.]+)/g, /freeze_end: ([\d.]+)/g);
  }
  if (a.length) {
    Object.assign(m, await measureAudio(file));
    const { err } = await run(FFMPEG, ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af', 'silencedetect=n=-60dB:d=3', '-f', 'null', '-']);
    m.silenceSegments = segments(err, /silence_start: ([\d.]+)/g, /silence_end: ([\d.]+)/g);
  }
  return m;
}
