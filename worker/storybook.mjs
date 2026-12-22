// "3D storybook" picture: one AI-generated still per shot (made by the server's image model, so the
// API key never reaches this computer), brought to life with the shot's planned camera move
// (push-in, pull-out, pan, tilt, drift) and cut to the editor's timeline. Pictures are cached on
// this worker by prompt, so re-rendering a scene does not spend AI calls again.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { ffmpeg } from './util.mjs';

const SIZE_WORDS = {
  EWS: 'extreme wide establishing shot', WS: 'wide shot', MS: 'medium shot', MCU: 'medium close-up', CU: 'close-up',
  ECU: 'extreme close-up', OTS: 'over-the-shoulder shot', TWO: 'two-shot', INSERT: 'close-up insert shot',
};
const HUMAN = /\b(man|woman|boy|girl|person|lady|guy|child|kid|mother|father|grandma|grandpa|teen|teenager|human)\b/i;
const MAX_SHOTS = 10; // per scene; extra shots reuse the nearest earlier picture

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/[[\]{}<>]/g, '').trim();
export const hash32 = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

/** How one character looks, from the approved casting sheet (identity + costume). */
export function describeCharacter(name, member) {
  const id = member?.identity ?? {};
  const desc = clean(id.faceDescription && id.faceDescription !== 'to be designed' ? id.faceDescription : '');
  const parts = [`${clean(id.displayName || name)}${desc ? `, ${desc}` : ''}`];
  // Clothing and hair only for people: an elephant or a fox keeps the look its description gives it.
  if (!desc || (HUMAN.test(desc) && !/\b(wearing|dressed in)\b/i.test(desc))) {
    const cos = member?.costume;
    if (id.hairstyle && !/to be designed/.test(id.hairstyle)) parts.push(`${clean(id.hairstyle)} hair`);
    if (cos?.top) parts.push(`wearing ${clean(cos.top)}${cos.bottom ? ` and ${clean(cos.bottom)}` : ''}`);
  }
  if (Array.isArray(id.visualTraits) && id.visualTraits.length) parts.push(id.visualTraits.slice(0, 3).map(clean).join(', '));
  return parts.join(', ');
}

/** The picture prompt for one shot: framing, who is in it and what they do, where and when. */
export function shotPrompt({ shot, pkg, scene, cast }) {
  const parsed = scene?.parsed ?? {};
  const beats = parsed.beats ?? [];
  const perfBeats = pkg.performance?.beats ?? [];
  const env = pkg.design?.envIn ?? {};
  const design = pkg.design?.design ?? {};
  const onScreen = new Set(perfBeats.flatMap((b) => b.characters.map((c) => c.character)));
  const subjects = (shot.subject ?? []).filter((s) => onScreen.has(s));
  const who = (subjects.length ? subjects : [...onScreen].slice(0, 3)).slice(0, 3);

  const parts = [];
  const angle = shot.angle && shot.angle !== 'eye' ? `, ${shot.angle} angle` : '';
  parts.push(`${SIZE_WORDS[shot.size] ?? 'medium shot'}${angle}`);
  if (shot.size === 'INSERT' && shot.focus?.startsWith('object:')) parts.push(`of the ${clean(shot.focus.slice(7))}`);
  else if (who.length) parts.push(who.map((n) => describeCharacter(n, cast[n])).join('; '));

  // What happens: the action lines of this shot's beats, and how the people in it feel.
  const actions = beats.filter((b) => b.kind === 'action' && b.idx >= shot.beatFrom && b.idx <= shot.beatTo).map((b) => clean(b.text)).filter(Boolean);
  if (!actions.length) {
    const prev = beats.filter((b) => b.kind === 'action' && b.idx <= shot.beatFrom).pop();
    if (prev) actions.push(clean(prev.text));
  }
  if (actions.length) parts.push(actions.join(' ').slice(0, 400));
  const pb = perfBeats.find((b) => b.beat === shot.beatFrom);
  const feelings = (pb?.characters ?? []).filter((c) => who.includes(c.character) && c.emotion && c.emotion !== 'neutral').map((c) => `${clean(cast[c.character]?.identity?.displayName || c.character)} looks ${c.emotion}`);
  if (feelings.length) parts.push(feelings.join(', '));
  if (pb?.speaker && who.includes(pb.speaker)) parts.push(`${clean(cast[pb.speaker]?.identity?.displayName || pb.speaker)} is talking`);
  const held = (env.props ?? []).filter((p) => p.present && p.holder && who.includes(p.holder)).map((p) => `${clean(cast[p.holder]?.identity?.displayName || p.holder)} holds the ${clean(p.prop)}`);
  if (held.length) parts.push(held.join(', '));

  // Where and when.
  const place = [clean(parsed.location || env.location), design.description ? clean(design.description) : '', parsed.interior === 'INT' || design.interior ? 'indoors' : 'outdoors'].filter(Boolean).join(', ');
  parts.push(`Setting: ${place}`);
  const when = [env.timeOfDay ? clean(env.timeOfDay).toLowerCase() : '', env.weather ? clean(env.weather) : ''].filter(Boolean).join(', ');
  if (when) parts.push(when);
  if (shot.lighting?.key || shot.lighting?.mood) parts.push(`lighting: ${clean([shot.lighting.key, shot.lighting.mood].filter(Boolean).join(', '))}`);
  return parts.join('. ').slice(0, 1400);
}

/** ffmpeg zoompan expressions for a camera move over n frames. */
export function moveExpr(move, n, seed = 0) {
  const p = `(on/${Math.max(1, n - 1)})`;
  const cx = "iw/2-(iw/zoom/2)";
  const cy = "ih/2-(ih/zoom/2)";
  switch (move) {
    case 'push_in': case 'dolly_in': return { z: `1+0.16*${p}`, x: cx, y: cy };
    case 'dolly_out': return { z: `1.16-0.16*${p}`, x: cx, y: cy };
    case 'pan': case 'track': return seed % 2 ? { z: '1.14', x: `(iw-iw/zoom)*${p}`, y: cy } : { z: '1.14', x: `(iw-iw/zoom)*(1-${p})`, y: cy };
    case 'tilt': return { z: '1.14', x: cx, y: `(ih-ih/zoom)*(1-${p})` };
    case 'crane': return { z: `1.18-0.12*${p}`, x: cx, y: `(ih-ih/zoom)*(1-${p})` };
    case 'handheld': return { z: '1.08', x: `${cx}+sin(on/7)*iw*0.004`, y: `${cy}+cos(on/9)*ih*0.004` };
    default: return { z: `1.03+0.05*${p}`, x: cx, y: cy }; // static: a slow drift keeps the still alive
  }
}

async function exists(f) { try { return (await stat(f)).size > 0; } catch { return false; } }

/**
 * Renders the scene picture. Returns { images, mock } or throws when no picture at all could be made
 * (the caller then falls back to the animatic and says so).
 */
export async function renderStorybook({ ctx, jobId, project, pkg, scene, cast, tl, width, height, fps, outFile, dir, onProgress }) {
  const aspect = width > height ? '16:9' : width < height ? '9:16' : '1:1';
  const cacheDir = join(ctx.dataDir, 'images');
  await mkdir(cacheDir, { recursive: true });
  const segs = tl.segments;
  const shotIds = [...new Set(segs.map((s) => s.shot.idx))];
  const pictures = new Map();
  const images = [];
  let lastErr = '';
  let i = 0;
  for (const idx of shotIds) {
    i++;
    if (pictures.size >= MAX_SHOTS) break;
    const shot = segs.find((s) => s.shot.idx === idx).shot;
    const prompt = shotPrompt({ shot, pkg, scene, cast });
    // Same seed for the same people in the same place: it helps faces and sets stay alike between shots.
    const seed = hash32(`${project.id}|${[...(shot.subject ?? [])].sort().join(',')}|${pkg.design?.envIn?.location ?? ''}`);
    const key = createHash('sha1').update(`${prompt}|${seed}|${aspect}|${project.settings?.visualStyle ?? ''}`).digest('hex').slice(0, 24);
    const file = join(cacheDir, `${key}.img`);
    const metaFile = join(cacheDir, `${key}.json`);
    await onProgress?.((i - 1) / shotIds.length * 0.6, `Painting shot ${i}/${shotIds.length}`);
    if (await exists(file)) {
      pictures.set(idx, file);
      images.push({ shot: idx, prompt, cached: true, ...JSON.parse(await readFile(metaFile, 'utf8').catch(() => '{}')) });
      continue;
    }
    try {
      const r = await ctx.api(`/worker/jobs/${jobId}/image`, { method: 'POST', body: { prompt, aspect, seed } });
      await writeFile(file, Buffer.from(r.base64, 'base64'));
      const meta = { model: r.model, seed: r.seed, mock: Boolean(r.mock) };
      await writeFile(metaFile, JSON.stringify(meta));
      pictures.set(idx, file);
      images.push({ shot: idx, prompt, cached: false, ...meta });
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
      // A rate limit or a blocked picture on one shot: keep going, that shot reuses a neighbour.
      if (/API key|NVIDIA_API_KEY|unavailable/i.test(lastErr)) break;
    }
  }
  if (!pictures.size) throw new Error(`No AI picture could be made for this scene: ${lastErr || 'unknown error'}`);

  // One clip per cut segment, frame-exact so picture and sound stay in sync.
  const clips = [];
  const frameAt = (ms) => Math.round((ms / 1000) * fps);
  const totalFrames = Math.max(1, frameAt(tl.durationMs));
  let lastPic = pictures.values().next().value;
  for (let k = 0; k < segs.length; k++) {
    const seg = segs[k];
    const from = k === 0 ? 0 : frameAt(seg.inMs);
    const to = k === segs.length - 1 ? totalFrames : frameAt(segs[k + 1].inMs);
    const n = Math.max(1, to - from);
    const pic = pictures.get(seg.shot.idx) ?? lastPic;
    lastPic = pic;
    const m = moveExpr(seg.shot.move, n, k);
    const clip = join(dir, `sb-${String(k).padStart(3, '0')}.mp4`);
    // Scale to cover the frame at 2x (smooth sub-pixel motion), then move the virtual camera.
    const vf = `scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase,crop=${width * 2}:${height * 2},zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=${n}:s=${width}x${height}:fps=${fps},setsar=1,format=yuv420p`;
    await ffmpeg(['-i', pic, '-vf', vf, '-frames:v', String(n), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-r', String(fps), clip]);
    clips.push(clip);
    await onProgress?.(0.6 + 0.35 * ((k + 1) / segs.length), `Moving the camera, shot ${k + 1}/${segs.length}`);
  }
  const list = join(dir, 'sb-list.txt');
  await writeFile(list, clips.map((c) => `file '${c.replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
  const fades = [];
  if (tl.fadeInMs) fades.push(`fade=t=in:st=0:d=${(tl.fadeInMs / 1000).toFixed(2)}`);
  if (tl.fadeOutMs) fades.push(`fade=t=out:st=${((tl.durationMs - tl.fadeOutMs) / 1000).toFixed(2)}:d=${(tl.fadeOutMs / 1000).toFixed(2)}`);
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, ...(fades.length ? ['-vf', fades.join(',')] : []), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(fps), '-movflags', '+faststart', outFile]);
  for (const c of clips) await rm(c, { force: true });
  await rm(list, { force: true });
  return { images, mock: images.some((im) => im.mock), skipped: shotIds.length - pictures.size, error: lastErr || undefined };
}
