// render_scene: dialogue (TTS) -> stems (dialogue, music, ambience, effects) -> mix and master ->
// animated picture synced to the cut -> muxed MP4 with every audio language and subtitle track ->
// real measurements for quality control. Runs on any computer with ffmpeg (CPU "animatic" tier).
import { join } from 'node:path';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { ffmpeg, readPcm, envelope, SR, toSrt, toVtt, run } from './util.mjs';
import { speak, synthPad, synthPulse, synthNoise, synthFoley, stem, mixMaster, cleanDialogue, writeWav } from './audio.mjs';
import { buildTimeline, lineStart, cueTime } from './timeline.mjs';
import { renderAnimatic } from './animatic.mjs';
import { renderStorybook } from './storybook.mjs';
import { measureFile } from './measure.mjs';

const LANG3 = { en: 'eng', hi: 'hin', ta: 'tam', te: 'tel', bn: 'ben', mr: 'mar', gu: 'guj', kn: 'kan', ml: 'mal', pa: 'pan', ur: 'urd', es: 'spa', fr: 'fra', de: 'deu', ja: 'jpn', zh: 'zho', pt: 'por', it: 'ita' };
export const lang3 = (l) => LANG3[l] ?? 'und';

/** Which approved TTS engines this computer can actually run, in the server's fallback order. */
export async function ttsChain(models, tools) {
  const all = models?.tts ? [models.tts, ...(models.tts.alternatives ?? [])] : [];
  const ok = [];
  for (const m of all) {
    const e = m.config?.engine;
    if ((e === 'espeak' && tools.espeak) || (e === 'kokoro' && tools.kokoro) || (e === 'piper' && tools.piper)) ok.push(m);
  }
  return ok;
}

function voiceFor(identity, engine, language) {
  const v = identity?.voice ?? {};
  if (v.engine === engine && (!v.language || v.language === language)) return v;
  // The approved voice is for another engine or language: keep pitch/rate, pick a default voice.
  const g = identity?.gender;
  const def = engine === 'kokoro' ? (language === 'hi' ? (g === 'female' ? 'hf_alpha' : 'hm_omega') : g === 'female' ? 'af_heart' : 'am_michael') : engine === 'espeak' ? `${language}+${g === 'female' ? 'f3' : 'm3'}` : v.voice;
  return { ...v, engine, voice: def };
}

/** Synthesizes all lines of one language. Returns clips placed on the cut timeline. */
async function dialogueTrack({ ctx, pkg, tl, cast, language, texts, chain, dir, fps, primary }) {
  const clips = [];
  const lines = [];
  const report = [];
  const beats = pkg.performance.beats.filter((b) => b.speaker && b.line);
  let i = 0;
  for (const b of beats) {
    i++;
    const text = texts.get(b.beat) ?? b.line;
    const cp = b.characters.find((c) => c.character === b.speaker);
    const identity = cast[b.speaker]?.identity;
    const start = lineStart(tl, b);
    let done = null;
    let lastErr = '';
    const fallbacks = [];
    for (const m of chain) {
      const engine = m.config.engine;
      const raw = join(dir, `l${b.beat}-${language}-raw.wav`);
      try {
        const r = await speak({ engineModel: m, voice: voiceFor(identity, engine, language), text, language, vocal: cp?.vocal, outFile: raw, tmpDir: dir, gender: identity?.gender });
        const clean = join(dir, `l${b.beat}-${language}.wav`);
        // Fit the line into its slot (never more than 25% faster) so it does not run over the next line.
        const slot = Math.max(600, b.endMs - b.startMs - (b.pauseBeforeMs ?? 0));
        let pcm = await readPcm(await cleanDialogue(raw, clean));
        const ms = (pcm.length / SR) * 1000;
        if (ms > slot * 1.05) {
          const tempo = Math.min(1.25, ms / slot);
          const fitted = join(dir, `l${b.beat}-${language}-fit.wav`);
          await ffmpeg(['-i', clean, '-af', `atempo=${tempo.toFixed(3)}`, '-ar', String(SR), '-ac', '1', fitted]);
          pcm = await readPcm(fitted);
        }
        done = { pcm, engine: r.engine, voice: r.voice, model: m };
        break;
      } catch (e) { lastErr = e instanceof Error ? e.message : String(e); fallbacks.push({ engine: m.config.engine, error: lastErr.slice(-400) }); }
    }
    const endMs = done ? start + Math.round((done.pcm.length / SR) * 1000) : start + Math.max(800, b.endMs - b.startMs - (b.pauseBeforeMs ?? 0));
    if (done) {
      clips.push({ startMs: start, pcm: done.pcm, gainDb: 0 });
      if (primary) lines.push({ character: b.speaker, startMs: start, env: envelope(done.pcm, fps) });
    }
    report.push({ beat: b.beat, character: b.speaker, startMs: start, endMs, text, ttsEngine: done?.engine ?? 'none', voice: done?.voice ?? '', synthesized: Boolean(done), modelId: done?.model.id, error: done ? undefined : (lastErr || 'No approved text-to-speech engine is installed on this worker.'), ...(done && fallbacks.length ? { fallbacks } : {}) });
    await ctx.progress(0.05 + 0.25 * (i / beats.length) * (primary ? 1 : 0.3), `Voicing line ${i}/${beats.length} (${language})`);
  }
  return { clips, lines, report };
}

/** Music, ambience and effects stems from the sound department's cue sheet (generated audio only). */
function soundStems(pkg, tl) {
  const total = tl.durationMs;
  const music = [];
  const ambience = [];
  const sfx = [];
  let seed = 11;
  for (const cue of pkg.sound.cues) {
    if (cue.track === 'dialogue') continue;
    if (cue.licence && cue.licence !== 'generated') continue; // only licence-clean generated audio here
    const t = cueTime(tl, pkg, cue);
    const ms = Math.max(200, Math.min(total, t.endMs) - t.startMs);
    seed += 7;
    if (cue.track === 'music') {
      const pcm = cue.gen === 'pulse' ? synthPulse(ms, cue.params) : synthPad(ms, cue.params);
      music.push({ startMs: t.startMs, pcm, gainDb: cue.gainDb ?? -18 });
    } else if (cue.track === 'ambience') {
      ambience.push({ startMs: t.startMs, pcm: synthNoise(ms, cue.gen, cue.params, seed), gainDb: cue.gainDb ?? -22 });
    } else {
      sfx.push({ startMs: t.startMs, pcm: synthFoley(ms, cue.gen, cue.params, seed), gainDb: cue.gainDb ?? -14 });
    }
  }
  return { music: stem(total, music), ambience: stem(total, ambience), sfx: stem(total, sfx) };
}

function subtitleCues(report) {
  return report.map((r) => ({ startMs: r.startMs, endMs: Math.max(r.endMs, r.startMs + 1200), text: `${r.character}: ${r.text}` }));
}

/** Optional dialogue-accuracy check with Whisper (only if approved and installed). */
async function transcribe({ models, tools, file, dir, language, report }) {
  if (!models?.asr || models.asr.config?.engine !== 'whisper' || !tools.whisper) return null;
  try {
    await run('whisper', [file, '--model', 'small', '--language', language, '--output_format', 'json', '--output_dir', dir, '--fp16', 'False'], { timeoutMs: 30 * 60_000 });
    const base = file.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
    const { readFile } = await import('node:fs/promises');
    const segs = JSON.parse(await readFile(join(dir, `${base}.json`), 'utf8')).segments ?? [];
    return report.map((r) => ({ beat: r.beat, text: segs.filter((s) => s.end * 1000 > r.startMs - 300 && s.start * 1000 < r.endMs + 300).map((s) => s.text.trim()).join(' ') }));
  } catch { return null; }
}

export async function renderScene(job, data, ctx) {
  const started = Date.now();
  const dir = join(ctx.dataDir, 'renders', job.id);
  await mkdir(dir, { recursive: true });
  const { pkg, cast, project, models } = data;
  const settings = project.settings ?? {};
  const fps = [24, 25, 30].includes(settings.renderFps) ? settings.renderFps : 24;
  const [W, H] = settings.renderAspect === '9:16' ? [720, 1280] : settings.renderAspect === '1:1' ? [960, 960] : [1280, 720];
  const tl = buildTimeline(pkg);
  const chain = await ctx.approvedOnly(await ttsChain(models, ctx.hardware.tools));
  const used = new Map();

  // 1. Dialogue in the film language (and the secondary language when set).
  const primaryLang = project.filmLanguage || 'en';
  const langs = [primaryLang, ...(project.secondaryLanguage && project.secondaryLanguage !== primaryLang ? [project.secondaryLanguage] : [])];
  const tracks = [];
  const warnings = [];
  if (!chain.length) warnings.push('No approved text-to-speech engine is installed on this worker: the scene has no spoken dialogue (QC will flag it).');
  for (const lang of langs) {
    let texts = new Map();
    if (lang !== primaryLang) {
      try {
        const lines = pkg.performance.beats.filter((b) => b.line).map((b) => ({ id: String(b.beat), text: b.line }));
        const r = await ctx.api(`/worker/jobs/${job.id}/translate`, { method: 'POST', body: { target: lang, lines } });
        const entries = Array.isArray(r.lines) ? r.lines.map((l) => [l.id, l.text]) : Object.entries(r.lines ?? {});
        texts = new Map(entries.map(([id, text]) => [Number(id), text]));
        if (!texts.size && lines.length) throw new Error('the AI service returned no translation');
      } catch (e) {
        warnings.push(`Second-language (${lang}) dialogue skipped: ${e instanceof Error ? e.message : e}`);
        continue;
      }
    }
    const d = await dialogueTrack({ ctx, pkg, tl, cast, language: lang, texts, chain, dir, fps, primary: lang === primaryLang });
    for (const r of d.report) if (r.modelId) used.set(r.modelId, chain.find((m) => m.id === r.modelId));
    tracks.push({ lang, ...d });
  }
  const primary = tracks[0];

  // 2. Stems and mix (music + ambience ducked under dialogue, loudness-normalized master).
  await ctx.progress(0.35, 'Scoring and mixing');
  const s = soundStems(pkg, tl);
  const files = { music: join(dir, 'music.wav'), ambience: join(dir, 'ambience.wav'), sfx: join(dir, 'sfx.wav') };
  await writeWav(files.music, s.music);
  await writeWav(files.ambience, s.ambience);
  await writeWav(files.sfx, s.sfx);
  const mix = pkg.sound.mix ?? {};
  const mixes = [];
  for (const t of tracks) {
    const dlg = join(dir, `dialogue-${t.lang}.wav`);
    await writeWav(dlg, stem(tl.durationMs, t.clips));
    t.dialogueFile = dlg;
    mixes.push({ lang: t.lang, file: await mixMaster({ dir, dialogue: dlg, music: files.music, ambience: files.ambience, sfx: files.sfx, masterLufs: mix.masterLufs ?? -16, truePeak: mix.truePeakDb ?? -1.5, duckingDb: mix.duckingDb ?? -10, name: `mix-${t.lang}` }) });
  }
  if (models?.music) used.set(models.music.id, models.music);

  // 3. Picture: the performance animated on the virtual set, cut by the editor's decisions.
  const picture = join(dir, 'picture.mp4');
  let rendererName = 'animatic-cpu';
  let storybook = null;
  if (settings.renderer === 'storybook') {
    // 3D storybook: AI pictures (made by the server) with planned camera moves. If no picture can be
    // made at all, the scene is still delivered as an animatic and the warning says so.
    await ctx.progress(0.45, 'Painting the shots');
    try {
      storybook = await renderStorybook({ ctx, jobId: job.id, project, pkg, scene: data.scene, cast, tl, width: W, height: H, fps, outFile: picture, dir, onProgress: (p, msg) => ctx.progress(0.45 + p * 0.4, msg) });
      rendererName = storybook.mock ? 'storybook-mock-pictures' : 'storybook-ai-pictures';
      if (storybook.mock) warnings.push('Test run: the pictures are placeholder images from the local test service, not AI-generated.');
      if (storybook.skipped > 0) warnings.push(`${storybook.skipped} shot(s) reuse a neighbouring picture${storybook.error ? ` (${storybook.error})` : ''}.`);
    } catch (e) {
      warnings.push(`AI pictures were unavailable, so this scene was drawn as an animatic instead: ${e instanceof Error ? e.message : e}`);
      storybook = null;
    }
  }
  if (!storybook) {
    await ctx.progress(0.45, 'Animating performance');
    await renderAnimatic({ pkg, cast, tl, lines: primary?.lines ?? [], width: W, height: H, fps, outFile: picture, onProgress: (p) => ctx.progress(0.45 + p * 0.4, 'Animating performance') });
  }

  // 4. Subtitles for every dialogue language.
  const subs = [];
  for (const t of tracks) {
    const srt = join(dir, `subs-${t.lang}.srt`);
    await writeFile(srt, toSrt(subtitleCues(t.report)), 'utf8');
    await writeFile(join(dir, `subs-${t.lang}.vtt`), toVtt(subtitleCues(t.report)), 'utf8');
    if (t.report.length) subs.push({ lang: t.lang, file: srt }); // a scene without dialogue has no subtitle track
  }

  // 5. Mux: picture + one audio track per language + soft subtitles, with AI-disclosure metadata.
  await ctx.progress(0.88, 'Muxing');
  const out = join(dir, `scene-${data.scene.number}.mp4`);
  const args = ['-i', picture];
  for (const m of mixes) args.push('-i', m.file);
  for (const sb of subs) args.push('-i', sb.file);
  args.push('-map', '0:v:0');
  mixes.forEach((_, i) => args.push('-map', `${i + 1}:a:0`));
  subs.forEach((_, i) => args.push('-map', `${mixes.length + 1 + i}:s:0`));
  args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-c:s', 'mov_text', '-shortest');
  mixes.forEach((m, i) => args.push(`-metadata:s:a:${i}`, `language=${lang3(m.lang)}`, `-metadata:s:a:${i}`, `title=${m.lang}`));
  subs.forEach((sb, i) => args.push(`-metadata:s:s:${i}`, `language=${lang3(sb.lang)}`));
  if (mixes.length > 1) args.push('-disposition:a:0', 'default', '-disposition:a:1', '0');
  args.push('-metadata', `title=${project.title} - Scene ${data.scene.number}`, '-metadata', 'comment=Contains AI-generated content (AI Film Studio)', '-movflags', '+faststart', out);
  await ffmpeg(args);

  // 6. Measurements (real numbers only).
  await ctx.progress(0.93, 'Measuring for quality control');
  const meas = await measureFile(out);
  const asrOk = models?.asr ? (await ctx.approvedOnly([models.asr])).length > 0 : false;
  const transcript = primary && asrOk ? await transcribe({ models, tools: ctx.hardware.tools, file: mixes[0].file, dir, language: primaryLang, report: primary.report }) : null;
  if (transcript && models.asr) used.set(models.asr.id, models.asr);
  const measurements = {
    ...meas,
    dialogueLines: (primary?.report ?? []).map(({ beat, character, startMs, endMs, ttsEngine, voice, synthesized }) => ({ beat, character, startMs, endMs, ttsEngine, voice, synthesized })),
    ...(transcript ? { transcript } : {}),
    renderer: rendererName,
    ...(storybook ? { pictures: storybook.images.map(({ shot, model, seed, mock, cached }) => ({ shot, model, seed, mock, cached })) } : {}),
    modelsUsed: [...used.values()].filter(Boolean).map((m) => ({ id: m.id, name: m.name, licence: m.licence })),
  };

  // 7. Thumbnail + compressed stems; upload (or keep on this worker if storage is too small).
  const thumb = join(dir, 'thumb.jpg');
  await ffmpeg(['-ss', String(Math.min(3, meas.durationMs / 2000)), '-i', out, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', thumb]);
  const stemFiles = { music: files.music, ambience: files.ambience, sfx: files.sfx, ...Object.fromEntries(tracks.map((t) => [`dialogue_${t.lang}`, t.dialogueFile])) };
  const stemRefs = {};
  const outputs = [];
  for (const [name, wav] of Object.entries(stemFiles)) {
    const m4a = join(dir, `stem-${name}.m4a`);
    await ffmpeg(['-i', wav, '-c:a', 'aac', '-b:a', '128k', m4a]);
    const ref = await ctx.store(job.id, `stem-${name}.m4a`, m4a, 'audio/mp4');
    stemRefs[name] = ref.key ?? `worker:${ref.workerPath}`;
    outputs.push({ kind: 'stem', ...ref, meta: { stem: name } });
  }
  const subRefs = {};
  for (const sb of subs) {
    const vtt = sb.file.replace(/\.srt$/, '.vtt');
    const ref = await ctx.store(job.id, `subs-${sb.lang}.vtt`, vtt, 'text/vtt');
    subRefs[sb.lang] = ref.key ?? `worker:${ref.workerPath}`;
    outputs.push({ kind: 'subtitle', ...ref, meta: { language: sb.lang } });
  }
  const tref = await ctx.store(job.id, 'thumb.jpg', thumb, 'image/jpeg');
  outputs.push({ kind: 'thumbnail', ...tref, meta: {} });
  const vref = await ctx.store(job.id, `scene-${data.scene.number}.mp4`, out, 'video/mp4');
  outputs.unshift({ kind: 'scene_animatic', ...vref, meta: { stems: stemRefs, subtitles: subRefs, audioLanguages: mixes.map((m) => m.lang), warnings, dialogue: primary?.report ?? [], width: W, height: H, fps, renderer: rendererName } });
  // Remove intermediates (keep the deliverables, stems and mixes).
  for (const f of await readdir(dir)) if (/^line-|\.f32$|-raw\.wav$|-fit\.wav$|^l\d+-/.test(f)) await rm(join(dir, f), { force: true });
  return { outputs, measurements, processingMs: Date.now() - started };
}

export async function fileSize(f) { return (await stat(f)).size; }
