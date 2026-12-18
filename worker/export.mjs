// export: joins rendered scenes into a finished film (or a trailer, poster, thumbnail, title card or
// credits) at the requested format, aspect ratio, resolution and frame rate, with every audio
// language as its own track, soft (or burned-in) subtitles, opening/closing credits, stems and an
// attribution / AI-disclosure manifest.
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { ffmpeg, probe, toSrt, toVtt, zip } from './util.mjs';
import { lang3 } from './render.mjs';

const CODECS = { mp4: { v: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p'], a: ['-c:a', 'aac', '-b:a', '192k'], s: 'mov_text', mime: 'video/mp4', extra: ['-movflags', '+faststart'] }, mkv: { v: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p'], a: ['-c:a', 'aac', '-b:a', '192k'], s: 'srt', mime: 'video/x-matroska', extra: [] }, webm: { v: ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '32', '-row-mt', '1', '-pix_fmt', 'yuv420p'], a: ['-c:a', 'libopus', '-b:a', '160k'], s: 'webvtt', mime: 'video/webm', extra: [] } };

const FONT_CANDIDATES = [process.env.FONT_FILE, 'C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/Nirmala.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/TTF/DejaVuSans.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf', '/Library/Fonts/Arial.ttf'].filter(Boolean);
const FONT = FONT_CANDIDATES.find((f) => existsSync(f));

/** Escapes a path for use inside an ffmpeg filter option value. */
export function fpath(p) { return `'${String(p).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")}'`; }

function drawtext(textFile, { size, y, color = 'white', x = '(w-text_w)/2', extra = '' }) {
  return `drawtext=${FONT ? `fontfile=${fpath(FONT)}:` : ''}textfile=${fpath(textFile)}:fontsize=${size}:fontcolor=${color}:x=${x}:y=${y}:line_spacing=${Math.round(size * 0.35)}${extra}`;
}

/** Fit any picture into W x H: blurred fill behind, full frame on top (no cropping of performers). */
function fitFilter(W, H, fps, label = 'v') {
  return `[0:v]split=2[bg0][fg0];[bg0]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=20:2,eq=brightness=-0.08[bg];` +
    `[fg0]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=${fps},format=yuv420p[${label}]`;
}

function parseSrt(text) {
  const t = (s) => { const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(s); return m ? ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4] : 0; };
  return text.replace(/\r/g, '').split(/\n\n+/).map((blk) => blk.trim().split('\n')).filter((l) => l.length >= 2).map((l) => {
    const i = l.findIndex((x) => x.includes('-->'));
    const [a, b] = l[i].split('-->');
    return { startMs: t(a), endMs: t(b), text: l.slice(i + 1).join('\n') };
  }).filter((c) => c.text);
}

async function durationMs(file) { const p = await probe(file); return Math.round(Number(p.format?.duration ?? 0) * 1000); }

/** Normalizes one scene into an intermediate segment: W x H at fps, one stereo PCM track per language. */
async function normalizeScene({ file, out, W, H, fps, langs, warnings, label, trim }) {
  const info = await probe(file);
  const audio = info.streams.filter((s) => s.codec_type === 'audio');
  const args = [];
  if (trim) args.push('-ss', String(trim.startMs / 1000), '-t', String(trim.durationMs / 1000));
  args.push('-i', file);
  let fc = fitFilter(W, H, fps);
  const maps = ['-map', '[v]'];
  langs.forEach((lang, i) => {
    let idx = audio.findIndex((s) => s.tags?.language === lang3(lang));
    if (idx < 0) { idx = 0; if (audio.length) warnings.add(`${label}: no ${lang} dialogue track, used the main mix for that language.`); }
    if (audio.length) { fc += `;[0:a:${idx}]aresample=48000,aformat=channel_layouts=stereo[a${i}]`; } else { fc += `;anullsrc=r=48000:cl=stereo[a${i}]`; }
    maps.push('-map', `[a${i}]`);
  });
  await ffmpeg([...args, '-filter_complex', fc, ...maps, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-c:a', 'pcm_s16le', '-shortest', out]);
  return out;
}

/** A card (title, credits) rendered with drawtext over a dark background, with silent audio tracks. */
async function card({ dir, name, W, H, fps, langs, lines, ms, scroll = false }) {
  const tf = join(dir, `${name}.txt`);
  await writeFile(tf, lines.join('\n'), 'utf8');
  const size = Math.round(H / (scroll ? 26 : 16));
  const sec = ms / 1000;
  const y = scroll ? `h-(t/${sec})*(h+text_h)` : '(h-text_h)/2';
  const fade = `,fade=t=in:st=0:d=0.6,fade=t=out:st=${Math.max(0, sec - 0.8)}:d=0.8`;
  const out = join(dir, `${name}.mkv`);
  const args = ['-f', 'lavfi', '-i', `color=c=0x0b0d12:s=${W}x${H}:r=${fps}:d=${sec}`];
  for (let i = 0; i < langs.length; i++) args.push('-f', 'lavfi', '-t', String(sec), '-i', 'anullsrc=r=48000:cl=stereo');
  args.push('-vf', `${drawtext(tf, { size, y })}${fade},setsar=1,format=yuv420p`, '-map', '0:v');
  for (let i = 0; i < langs.length; i++) args.push('-map', `${i + 1}:a`);
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-c:a', 'pcm_s16le', '-t', String(sec), out);
  await ffmpeg(args);
  return out;
}

async function sceneFile(sc, dir, ctx) {
  if (sc.workerPath && existsSync(sc.workerPath)) return sc.workerPath;
  if (sc.assetKey) { const dest = join(dir, `src-${sc.number}-${sc.renderId}.mp4`); if (!existsSync(dest)) await ctx.download(sc.assetKey, dest); return dest; }
  const err = new Error(sc.onOtherWorker ? `Scene ${sc.number} is stored on another render worker and the server has no copy (configure R2 storage, or export from that worker).` : `Scene ${sc.number} has no stored render.`);
  err.retryable = false;
  throw err;
}

async function stemData(ref, dir, ctx) {
  if (ref.startsWith('worker:')) { const p = ref.slice(7); return existsSync(p) ? readFile(p) : null; }
  const dest = join(dir, `stem-${Math.random().toString(36).slice(2)}`);
  await ctx.download(ref, dest);
  return readFile(dest);
}

function creditLines(data, settings) {
  const c = data.credits ?? {};
  const lines = [data.project.title.toUpperCase(), '', `Directed by ${c.director || 'the filmmaker'}`, ''];
  if (c.cast?.length) { lines.push('CAST', ''); for (const m of c.cast) lines.push(`${m.character}${m.voice ? `  (voice: ${m.voice.engine} ${m.voice.voice})` : ''}`); lines.push(''); }
  if (c.crew?.length) { lines.push('PRODUCTION TEAM', ''); for (const m of c.crew) lines.push(`${m.display_name}  -  ${m.role}`); lines.push(''); }
  for (const e of settings.credits?.extra ?? []) lines.push(`${e.role}: ${e.name}`);
  lines.push('', 'AI production departments: casting, direction, performance,', 'cinematography, design, costume, sound and editing', '');
  const models = Object.values(data.models ?? {}).filter(Boolean);
  if (models.length) { lines.push('MODELS AND TOOLS', ''); for (const m of models) lines.push(`${m.name}  (${m.licence})`); lines.push(''); }
  lines.push('Music, ambience and sound effects: generated by the', 'built-in synthesizer (no third-party recordings)', '', 'This film contains AI-generated content.');
  return lines;
}

export async function runExport(job, data, ctx) {
  const started = Date.now();
  const settings = data.payload.settings;
  const dir = join(ctx.dataDir, 'exports', job.id);
  await mkdir(dir, { recursive: true });
  const { width: W, height: H } = settings.frame;
  const fps = settings.fps ?? 24;
  const fmt = CODECS[settings.format] ?? CODECS.mp4;
  const ext = settings.format === 'mkv' ? 'mkv' : settings.format === 'webm' ? 'webm' : 'mp4';
  const langs = settings.audioTracks?.length ? settings.audioTracks : [data.project.filmLanguage || 'en'];
  const subLangs = settings.subtitles ?? [];
  const warnings = new Set();
  const outputs = [];
  const safeTitle = data.project.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 40) || 'film';
  const scenes = [...data.scenes].sort((a, b) => a.episode - b.episode || a.number - b.number);
  const scope = settings.scope;

  // Shared helper: final encode of a list of normalized segments (+ subtitles) into the target format.
  async function finalize(segments, name, subsByLang) {
    const list = join(dir, `${name}.txt`);
    await writeFile(list, segments.map((s) => `file '${s.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
    const out = join(dir, `${name}.${ext}`);
    const args = ['-f', 'concat', '-safe', '0', '-i', list];
    const subFiles = [];
    for (const [lang, cues] of Object.entries(subsByLang ?? {})) {
      if (!cues.length) continue;
      const f = join(dir, `${name}-${lang}.srt`);
      await writeFile(f, toSrt(cues), 'utf8');
      await writeFile(join(dir, `${name}-${lang}.vtt`), toVtt(cues), 'utf8');
      subFiles.push({ lang, file: f });
    }
    const burn = settings.burnSubtitles && subFiles[0];
    for (const s of subFiles) args.push('-i', s.file);
    args.push('-map', '0:v:0');
    langs.forEach((_, i) => args.push('-map', `0:a:${i}`));
    if (!burn) subFiles.forEach((_, i) => args.push('-map', `${i + 1}:s:0`));
    if (burn) args.push('-vf', `subtitles=${fpath(burn.file)}:force_style='FontSize=20,Outline=2'`);
    args.push(...fmt.v, '-r', String(fps), ...fmt.a);
    if (!burn && subFiles.length) args.push('-c:s', fmt.s);
    langs.forEach((l, i) => args.push(`-metadata:s:a:${i}`, `language=${lang3(l)}`, `-metadata:s:a:${i}`, `title=${l}`));
    if (!burn) subFiles.forEach((s, i) => args.push(`-metadata:s:s:${i}`, `language=${lang3(s.lang)}`));
    args.push('-metadata', `title=${data.project.title}`, '-metadata', 'comment=Contains AI-generated content (AI Film Studio)', ...fmt.extra, out);
    await ffmpeg(args, { timeoutMs: 4 * 3600_000 });
    return { out, subFiles };
  }

  async function still(kind, name, w, h) {
    const src = scenes.length ? await sceneFile(scenes[Math.floor(scenes.length / 2)], dir, ctx) : null;
    const tf = join(dir, `${name}-title.txt`);
    await writeFile(tf, data.project.title, 'utf8');
    const out = join(dir, `${name}.jpg`);
    const text = drawtext(tf, { size: Math.round(h / 12), y: `h-text_h-${Math.round(h / 10)}`, extra: ':shadowx=3:shadowy=3:shadowcolor=black@0.7' });
    if (src) {
      const at = Math.max(0, (await durationMs(src)) / 2000);
      await ffmpeg(['-ss', String(at), '-i', src, '-frames:v', '1', '-filter_complex', `${fitFilter(w, h, 1, 'f')};[f]${text}[o]`, '-map', '[o]', '-q:v', '3', out]);
    } else {
      await ffmpeg(['-f', 'lavfi', '-i', `color=c=0x0b0d12:s=${w}x${h}:d=1`, '-frames:v', '1', '-vf', text, '-q:v', '3', out]);
    }
    const ref = await ctx.store(job.id, `${name}.jpg`, out, 'image/jpeg');
    outputs.push({ kind, ...ref, meta: { width: w, height: h } });
  }

  if (scope === 'poster') { await still('poster', `${safeTitle}-poster`, 1080, 1600); await still('thumbnail', `${safeTitle}-thumbnail`, 1280, 720); }
  else if (scope === 'thumbnail') await still('thumbnail', `${safeTitle}-thumbnail`, 1280, 720);
  else if (scope === 'title_card' || scope === 'credits') {
    const seg = scope === 'title_card'
      ? await card({ dir, name: 'title', W, H, fps, langs, lines: [data.project.title, '', data.project.logline ?? ''], ms: 5000 })
      : await card({ dir, name: 'credits', W, H, fps, langs, lines: creditLines(data, settings), ms: Math.max(12000, creditLines(data, settings).length * 900), scroll: true });
    const { out } = await finalize([seg], `${safeTitle}-${scope}`, {});
    outputs.push({ kind: scope, ...(await ctx.store(job.id, `${safeTitle}-${scope}.${ext}`, out, fmt.mime)), meta: { width: W, height: H, fps } });
  } else if (scope === 'trailer') {
    const segs = [await card({ dir, name: 'tr-open', W, H, fps, langs, lines: [data.project.title], ms: 3000 })];
    const moments = (data.trailerMoments ?? []).slice(0, 6);
    let i = 0;
    for (const m of moments) {
      const sc = scenes.find((s) => s.sceneId === m.sceneId);
      if (!sc) continue;
      const file = await sceneFile(sc, dir, ctx);
      const total = await durationMs(file);
      const start = Math.max(0, Math.min(total - 3000, m.startMs - 400));
      segs.push(await normalizeScene({ file, out: join(dir, `tr-${i++}.mkv`), W, H, fps, langs, warnings, label: `Scene ${sc.number}`, trim: { startMs: start, durationMs: Math.min(4000, total - start) } }));
      await ctx.progress(0.1 + 0.6 * (i / moments.length), `Cutting trailer moment ${i}`);
    }
    segs.push(await card({ dir, name: 'tr-close', W, H, fps, langs, lines: [data.project.title, '', 'An AI Film Studio production', 'Contains AI-generated content'], ms: 4000 }));
    const { out } = await finalize(segs, `${safeTitle}-trailer`, {});
    outputs.push({ kind: 'trailer', ...(await ctx.store(job.id, `${safeTitle}-trailer.${ext}`, out, fmt.mime)), meta: { width: W, height: H, fps, moments: moments.length } });
  } else {
    // Full export: scene, episode or whole film.
    const segs = [];
    const subs = Object.fromEntries(subLangs.map((l) => [l, []]));
    let offset = 0;
    if (settings.credits?.opening) {
      const s = await card({ dir, name: 'opening', W, H, fps, langs, lines: [data.project.title, '', `Directed by ${data.credits?.director || 'the filmmaker'}`], ms: 5000 });
      segs.push(s); offset += await durationMs(s);
    }
    let n = 0;
    let lastEpisode = null;
    for (const sc of scenes) {
      if (scope === 'film' && sc.episode !== lastEpisode && new Set(scenes.map((s) => s.episode)).size > 1) {
        const s = await card({ dir, name: `ep-${sc.episode}`, W, H, fps, langs, lines: [`Episode ${sc.episode}`], ms: 3000 });
        segs.push(s); offset += await durationMs(s);
      }
      lastEpisode = sc.episode;
      const file = await sceneFile(sc, dir, ctx);
      const seg = await normalizeScene({ file, out: join(dir, `seg-${sc.episode}-${sc.number}.mkv`), W, H, fps, langs, warnings, label: `Scene ${sc.number}` });
      // Subtitles for each language from the scene's own subtitle streams, shifted to film time.
      const info = await probe(file);
      const sstreams = info.streams.filter((s) => s.codec_type === 'subtitle');
      for (const l of subLangs) {
        const idx = sstreams.findIndex((s) => s.tags?.language === lang3(l));
        if (idx < 0) { warnings.add(`Scene ${sc.number}: no ${l} subtitles.`); continue; }
        const srt = join(dir, `s-${sc.number}-${l}.srt`);
        await ffmpeg(['-i', file, '-map', `0:s:${idx}`, srt]);
        for (const c of parseSrt(await readFile(srt, 'utf8'))) subs[l].push({ ...c, startMs: c.startMs + offset, endMs: c.endMs + offset });
      }
      segs.push(seg);
      offset += await durationMs(seg);
      n++;
      await ctx.progress(0.05 + 0.6 * (n / scenes.length), `Conforming scene ${n}/${scenes.length}`);
    }
    if (settings.credits?.closing) { const lines = creditLines(data, settings); segs.push(await card({ dir, name: 'closing', W, H, fps, langs, lines, ms: Math.max(12000, lines.length * 900), scroll: true })); }
    await ctx.progress(0.7, 'Encoding final film');
    const name = `${safeTitle}-${scope}-${settings.aspect.replace(':', 'x')}-${settings.resolution}`;
    const { out, subFiles } = await finalize(segs, name, subs);
    const meas = await probe(out);
    outputs.push({ kind: 'export', ...(await ctx.store(job.id, `${name}.${ext}`, out, fmt.mime)), meta: { width: W, height: H, fps, format: ext, audioLanguages: langs, subtitleLanguages: subFiles.map((s) => s.lang), burnedSubtitles: Boolean(settings.burnSubtitles), durationMs: Math.round(Number(meas.format?.duration ?? 0) * 1000), warnings: [...warnings] } });
    for (const s of subFiles) outputs.push({ kind: 'subtitle', ...(await ctx.store(job.id, `${name}-${s.lang}.vtt`, s.file.replace(/\.srt$/, '.vtt'), 'text/vtt')), meta: { language: s.lang } });
    await ctx.progress(0.85, 'Poster, thumbnail and stems');
    await still('poster', `${safeTitle}-poster`, 1080, 1600);
    await still('thumbnail', `${safeTitle}-thumbnail`, 1280, 720);
    if (settings.stems) {
      const files = [];
      for (const sc of scenes) for (const [stemName, ref] of Object.entries(sc.stems ?? {})) {
        const buf = await stemData(String(ref), dir, ctx).catch(() => null);
        if (buf) files.push({ name: `scene-${String(sc.number).padStart(3, '0')}/${stemName}.m4a`, data: buf }); else warnings.add(`Scene ${sc.number}: stem ${stemName} unavailable.`);
      }
      files.push({ name: 'README.txt', data: Buffer.from('Audio stems per scene: dialogue_<language>, music, ambience, sfx (AAC). All music, ambience and effects were generated by the built-in synthesizer.\n') });
      const zf = join(dir, `${safeTitle}-stems.zip`);
      await writeFile(zf, zip(files));
      outputs.push({ kind: 'stems_zip', ...(await ctx.store(job.id, `${safeTitle}-stems.zip`, zf, 'application/zip')), meta: { files: files.length } });
    }
  }

  // Attribution and AI-disclosure manifest travels with every export.
  const manifest = { title: data.project.title, generatedAt: new Date().toISOString(), aiDisclosure: 'This work contains AI-generated video, voices and music.', ownership: 'The creator(s) listed own this film. AI Film Studio claims no ownership.', credits: data.credits, models: Object.values(data.models ?? {}).filter(Boolean).map((m) => ({ id: m.id, name: m.name, licence: m.licence })), audio: 'Music, ambience and effects are procedurally generated (no third-party recordings).', settings: { scope, format: ext, aspect: settings.aspect, resolution: settings.resolution, fps, audioTracks: langs, subtitles: subLangs }, warnings: [...warnings] };
  const mf = join(dir, 'manifest.json');
  await writeFile(mf, JSON.stringify(manifest, null, 2), 'utf8');
  const mref = await ctx.store(job.id, 'manifest.json', mf, 'application/json');
  if (outputs[0]) outputs[0].meta = { ...outputs[0].meta, manifest: mref.key ?? `worker:${mref.workerPath}` };
  return { outputs, processingMs: Date.now() - started };
}
