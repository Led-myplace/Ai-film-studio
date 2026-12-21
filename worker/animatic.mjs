// CPU animatic renderer: draws every frame of a scene from the shared production data model
// (locations, identities, costumes, performance plan, shot list, edit decisions) and pipes raw
// frames to ffmpeg. Characters blink, breathe, look at whoever they should, move their brows,
// mouths (driven by the dialogue audio envelope), heads, shoulders and hands, sit/stand/walk, and
// show crying, laughter, shock and nervous behaviour as directed by the Acting Director.
import { spawn } from 'node:child_process';
import { Canvas, hex, mix, shade } from './raster.mjs';
import { FFMPEG, safeEnv } from './util.mjs';
import { segmentAt } from './timeline.mjs';

const ZOOM = { EWS: 1, WS: 1.08, TWO: 1.3, MS: 1.7, OTS: 1.8, MCU: 2.3, CU: 3.1, ECU: 4.2, INSERT: 2.6 };

function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
function noise(t, seed) { return Math.sin(t * 0.0021 + seed) * 0.6 + Math.sin(t * 0.0047 + seed * 1.7) * 0.4; }

function skyFor(timeOfDay, interior, palette) {
  const t = String(timeOfDay).toUpperCase();
  if (interior) {
    const wall = hex(palette[2] ?? '#d8cfc0');
    return [wall, shade(wall, 0.8)];
  }
  if (/NIGHT|MIDNIGHT/.test(t)) return [[10, 16, 38], [32, 42, 70]];
  if (/DUSK|SUNSET|EVENING/.test(t)) return [[60, 50, 110], [240, 150, 90]];
  if (/DAWN|SUNRISE/.test(t)) return [[120, 130, 190], [250, 190, 160]];
  return [[110, 170, 230], [200, 225, 245]];
}

function gradeFor(timeOfDay, interior) {
  const t = String(timeOfDay).toUpperCase();
  if (/NIGHT|MIDNIGHT/.test(t)) return { mult: interior ? 0.78 : 0.62, tint: interior ? [255, 220, 180] : [170, 190, 255] };
  if (/DUSK|SUNSET|EVENING/.test(t)) return { mult: 0.9, tint: [255, 215, 180] };
  return { mult: 1, tint: [255, 255, 255] };
}

/** Static set: walls/sky, floor/ground, set dressing and props from the Production Designer. */
function drawSet(c, design, env) {
  const palette = design.palette ?? ['#5b4636', '#c9a66b', '#efe6d8'];
  const [top, bottom] = skyFor(env.timeOfDay, design.interior, palette);
  c.vgradient(top, bottom);
  const floorY = c.h * 0.72;
  const ground = hex(palette[0], [90, 80, 70]);
  c.rect(0, floorY, c.w, c.h - floorY, ground);
  c.rect(0, floorY, c.w, 3, shade(ground, 0.7));
  const accent = hex(palette[1], [180, 160, 120]);
  const seed = hashStr(design.description ?? 'set');
  if (design.interior) {
    // Window (shows outside light), door, furniture blocks.
    const night = /NIGHT|EVENING|DUSK/.test(String(env.timeOfDay).toUpperCase());
    const wx = c.w * (0.12 + (seed % 20) / 100);
    c.rect(wx - 4, c.h * 0.18 - 4, c.w * 0.16 + 8, c.h * 0.24 + 8, shade(accent, 0.6));
    c.rect(wx, c.h * 0.18, c.w * 0.16, c.h * 0.24, night ? [20, 30, 60] : [170, 210, 240]);
    c.rect(c.w * 0.82, c.h * 0.3, c.w * 0.1, floorY - c.h * 0.3, shade(accent, 0.8));
    c.rect(c.w * 0.4, floorY - c.h * 0.12, c.w * 0.22, c.h * 0.03, shade(accent, 0.9)); // table top
    c.rect(c.w * 0.42, floorY - c.h * 0.09, c.w * 0.02, c.h * 0.09, shade(accent, 0.7));
    c.rect(c.w * 0.58, floorY - c.h * 0.09, c.w * 0.02, c.h * 0.09, shade(accent, 0.7));
    if (night) c.circle(c.w * 0.7, c.h * 0.22, c.h * 0.03, [255, 220, 150]); // practical lamp
  } else {
    // Skyline / trees depending on location kind.
    const kind = design.kind;
    for (let i = 0; i < 9; i++) {
      const x = (i / 9) * c.w + ((seed >> i) % 30);
      const bh = c.h * (0.15 + (((seed >> (i * 2)) % 25) / 100));
      if (kind === 'exterior' && /river|field|forest|park|garden|village|mountain/i.test(design.description ?? '')) {
        c.rect(x + c.w * 0.04, floorY - bh * 0.6, c.w * 0.012, bh * 0.6, [80, 60, 40]);
        c.circle(x + c.w * 0.046, floorY - bh * 0.7, bh * 0.35, mix(hex(palette[1] ?? '#a3b18a'), [40, 90, 40], 0.4));
      } else {
        c.rect(x, floorY - bh, c.w * 0.09, bh, shade(accent, 0.5 + (i % 3) * 0.1));
        for (let wy = floorY - bh + 8; wy < floorY - 10; wy += 16) for (let wx2 = x + 6; wx2 < x + c.w * 0.09 - 6; wx2 += 14) c.rect(wx2, wy, 6, 7, /NIGHT/.test(String(env.timeOfDay).toUpperCase()) && ((wx2 + wy) % 3 === 0) ? [255, 220, 130] : shade(accent, 0.35));
      }
    }
    if (/NIGHT/.test(String(env.timeOfDay).toUpperCase())) c.circle(c.w * 0.86, c.h * 0.12, c.h * 0.035, [240, 240, 210]);
    else c.circle(c.w * 0.86, c.h * 0.12, c.h * 0.045, [255, 240, 180]);
  }
  // Present props as small objects on the floor/table (continuity: they persist between shots).
  (env.props ?? []).filter((p) => p.present && !p.holder).slice(0, 6).forEach((p, i) => {
    const h2 = hashStr(p.prop);
    c.rrect(c.w * (0.43 + i * 0.03), floorY - c.h * 0.12 - 10, 14, 10, 3, hex(`#${(h2 & 0xffffff).toString(16).padStart(6, '0')}`));
  });
}

/** Draws one character at world position, following its CharacterPerformance at time t. */
const COLOR_WORDS = { red: [200, 30, 40], blue: [40, 80, 190], yellow: [230, 190, 40], green: [40, 140, 70], black: [30, 30, 34], white: [235, 235, 235], pink: [230, 110, 160], purple: [120, 60, 160] };
function drawUmbrella(c, h, name) {
  const word = Object.keys(COLOR_WORDS).find((w) => new RegExp(`\\b${w}\\b`, 'i').test(name));
  const col = word ? COLOR_WORDS[word] : [40, 40, 50];
  const r = h.headR * 3.2;
  const cy = h.headY - h.headR * 2.4;
  const pts = [];
  for (let i = 0; i <= 24; i++) { const a = Math.PI + (i / 24) * Math.PI; pts.push([h.headX + Math.cos(a) * r, cy + Math.sin(a) * r * 0.55]); }
  for (let i = 6; i >= 0; i--) { const x = h.headX - r + (i / 6) * 2 * r; pts.push([x, cy + (i % 2 ? r * 0.06 : 0)]); }
  // The shaft runs beside the face down to the hand, not across it.
  c.line(h.headX + h.headR * 1.15, cy, h.headX + h.headR * 1.3, h.shoulderY + h.headR * 0.8, Math.max(2, h.headR * 0.12), [60, 50, 45]);
  c.polygon(pts, col);
  c.polygon(pts.slice(0, 13).map(([x, y]) => [x, y]).concat([[h.headX, cy]]), shade(col, 1.15), 0.35);
}

function drawCharacter(c, ch, perf, x, floorY, t, opts) {
  const id = ch.identity ?? {};
  const cos = ch.costume ?? {};
  const seed = hashStr(id.displayName ?? 'x');
  const scale = (id.heightCm || 168) / 168;
  const unit = c.h * 0.012 * scale; // body unit
  const p = perf ?? { emotion: 'neutral', intensity: 0.2, body: 'standing', breathing: 'normal', blinkPerMin: 16, expression: {}, head: '', shoulders: '', hands: '' };
  const skin = hex(id.skinTone, [198, 134, 66]);
  const hair = hex(id.hairColor, [30, 30, 30]);
  const top = hex(cos.primaryColor, [80, 100, 120]);
  const bottom = hex(cos.secondaryColor, [60, 60, 70]);

  // Locomotion and posture.
  let px = x;
  const walking = /walk|running/.test(p.body ?? '');
  if (walking) px += Math.sin(t / 900 + seed) * c.w * 0.05;
  const sitting = /sit/.test(p.body ?? '');
  const breathRate = { slow: 0.0035, normal: 0.005, fast: 0.009, held: 0.0005, sobbing: 0.015 }[p.breathing] ?? 0.005;
  const breath = Math.sin(t * breathRate + seed) * (p.breathing === 'sobbing' ? 1.6 : 0.8);
  const hipY = floorY - (sitting ? 9 : 14) * unit;
  const shoulderLift = /raised|hunched|high|tense/.test(p.shoulders ?? '') ? -1.2 * unit : /dropped|rounded|curled/.test(p.shoulders ?? '') ? 1 * unit : 0;
  const shoulderY = hipY - 11 * unit + shoulderLift - breath;
  const jitter = p.special === 'nervous' || p.emotion === 'terrified' ? noise(t * 3, seed) * 0.6 * unit : 0;
  const laugh = p.special === 'laughing' ? Math.abs(Math.sin(t / 110)) * 0.8 * unit : 0;
  const shock = p.special === 'shock' ? -1.2 * unit : 0;
  const nod = opts.speaking ? Math.sin(t / 260 + seed) * 0.35 * unit : /nod/.test(p.head ?? '') ? Math.max(0, Math.sin(t / 700 + seed)) * 0.4 * unit : 0;
  const bow = /bowed|down/.test(p.head ?? '') ? 1.4 * unit : 0;
  const tilt = /tilt/.test(p.head ?? '') ? 0.8 * unit : 0;
  const headR = 4.3 * unit;
  const headX = px + tilt + jitter;
  const headY = shoulderY - headR * 1.25 + nod + bow + shock - laugh;

  // Legs.
  if (sitting) {
    c.rect(px - 7 * unit, hipY, 14 * unit, 2 * unit, shade(hex('#6b4f3a'), 1)); // chair seat
    c.rect(px - 6 * unit, hipY + 2 * unit, 1.5 * unit, floorY - hipY - 2 * unit, shade(hex('#6b4f3a'), 0.8));
    c.line(px - 2 * unit, hipY, px + 5 * unit, hipY, 3.2 * unit, bottom);
    c.line(px + 5 * unit, hipY, px + 5 * unit, floorY - unit, 2.8 * unit, bottom);
  } else {
    const swing = walking ? Math.sin(t / 160) * 3 * unit : 0;
    c.line(px - 2 * unit, hipY, px - 2.5 * unit + swing, floorY - unit, 3 * unit, bottom);
    c.line(px + 2 * unit, hipY, px + 2.5 * unit - swing, floorY - unit, 3 * unit, bottom);
  }
  // Torso (breathing scales it slightly).
  c.rrect(px - 5.2 * unit + jitter * 0.5, shoulderY, 10.4 * unit, hipY - shoulderY + unit, 3 * unit, top);
  // Arms + hands: gestures while speaking, still/fidgety while listening.
  const gest = opts.speaking ? Math.sin(t / (380 - 120 * (opts.gestureRate ?? 0.8)) + seed) : 0;
  const fists = /fist|clench/.test(p.hands ?? '');
  const covering = /covering face/.test(p.hands ?? '');
  const fidget = /fidget|wring|taps|rubs|tic|collar|neck/.test(p.hands ?? '') ? Math.sin(t / 90 + seed) * 0.8 * unit : 0;
  const arm = (side) => {
    const sx = px + side * 5.4 * unit;
    let hx = sx + side * (1.5 + Math.max(0, gest) * 4 * (side > 0 ? 1 : 0.4)) * unit;
    let hy = shoulderY + (opts.speaking ? 6.5 - Math.max(0, gest) * 5 * (side > 0 ? 1 : 0.4) : 9) * unit + fidget;
    if (covering) { hx = headX + side * 1.5 * unit; hy = headY + unit; }
    if (/raised defensively|trembling, raised/.test(p.hands ?? '')) { hx = sx + side * 2 * unit; hy = shoulderY - unit + jitter; }
    const ex = (sx + hx) / 2 + side * 1.2 * unit;
    const ey = (shoulderY + hy) / 2 + unit;
    c.line(sx, shoulderY + unit, ex, ey, 2.4 * unit, top);
    c.line(ex, ey, hx, hy, 2 * unit, top);
    c.circle(hx, hy, (fists ? 1.4 : 1.2) * unit, skin);
    if (!fists && opts.speaking && gest > 0.3) for (let f = -1; f <= 1; f++) c.line(hx, hy, hx + side * 1.6 * unit, hy - 1.2 * unit + f * 0.7 * unit, 0.45 * unit, skin); // fingers
  };
  arm(-1);
  arm(1);
  // Neck + head + hair.
  c.rect(headX - 1.4 * unit, headY + headR * 0.7, 2.8 * unit, shoulderY - headY - headR * 0.5, shade(skin, 0.92));
  c.ellipse(headX, headY, headR * 0.92, headR, skin);
  const hairStyle = String(id.hairstyle ?? '');
  c.ellipse(headX, headY - headR * 0.45, headR * 0.98, headR * 0.62, hair);
  if (/long|braid|open|bun/.test(hairStyle)) {
    if (/bun/.test(hairStyle)) c.circle(headX + (opts.facing ?? 1) * -headR * 0.8, headY - headR * 0.2, headR * 0.45, hair);
    else c.rrect(headX - headR * 1.02, headY - headR * 0.4, headR * 2.04, headR * (/long|braid/.test(hairStyle) ? 2.2 : 1.4), headR * 0.6, hair);
    c.ellipse(headX, headY + headR * 0.08, headR * 0.82, headR * 0.86, skin);
  }
  if (covering) return; // face hidden by hands

  // Face: eyes with gaze + blinks, brows, mouth.
  const expr = p.expression ?? {};
  const eyeY = headY - headR * 0.05;
  const eyeDX = headR * 0.38;
  const period = 60000 / Math.max(2, p.blinkPerMin ?? 16);
  const phase = (t + (seed % 1000) * 7) % period;
  const blinking = phase < 130 && p.special !== 'shock';
  const wide = /wide|frozen/.test(expr.eyes ?? '') ? 1.35 : /narrow|squeez|squint/.test(expr.eyes ?? '') ? 0.55 : 1;
  const gx = Math.max(-1, Math.min(1, (opts.gazeX ?? 0) / (c.w * 0.25)));
  const gy = /down|lowered|downcast/.test(expr.eyes ?? '') || opts.gazeDown ? 0.5 : 0;
  for (const s of [-1, 1]) {
    const ex = headX + s * eyeDX;
    if (blinking) c.line(ex - headR * 0.16, eyeY, ex + headR * 0.16, eyeY, 0.4 * unit, [40, 30, 30]);
    else {
      c.ellipse(ex, eyeY, headR * 0.18, headR * 0.12 * wide, [250, 250, 250]);
      c.circle(ex + gx * headR * 0.08, eyeY + gy * headR * 0.06, headR * 0.075, [35, 25, 20]);
    }
    // Brows: inner end up (sad/afraid), down (angry), whole brow up (surprise).
    const b = expr.brows ?? '';
    const lift = /high|raised|arch/.test(b) ? -headR * 0.12 : 0;
    const inner = /inner|knitted|drawn together/.test(b) && !/lowered/.test(b) ? -headR * 0.1 : /lowered|drawn together/.test(b) ? headR * 0.1 : 0;
    const by = eyeY - headR * 0.3 + lift;
    c.line(ex - s * headR * 0.18, by + inner, ex + s * headR * 0.18, by - inner * 0.3, 0.55 * unit, shade(hair, 0.8));
  }
  // Tears when crying.
  if (p.special === 'crying') for (const s of [-1, 1]) { const ty = eyeY + headR * 0.15 + ((t / 6 + seed * s) % (headR * 0.8)); c.ellipse(headX + s * eyeDX, ty, headR * 0.05, headR * 0.09, [140, 190, 255], 0.85); }
  // Mouth: driven by the dialogue envelope while speaking, else by the directed expression.
  const mx = headX;
  const my = headY + headR * 0.5;
  const mw = headR * 0.42;
  const m = expr.mouth ?? '';
  if (opts.speaking && opts.mouthOpen > 0.05) {
    c.ellipse(mx, my, mw * (0.7 + opts.mouthOpen * 0.3), headR * 0.06 + opts.mouthOpen * headR * 0.22, [90, 25, 30]);
  } else if (p.special === 'laughing' || /wide open smile/.test(m)) {
    c.ellipse(mx, my, mw, headR * (0.15 + Math.abs(Math.sin(t / 110)) * 0.08), [90, 25, 30]);
    c.rect(mx - mw * 0.8, my - headR * 0.1, mw * 1.6, headR * 0.05, [250, 250, 250]);
  } else if (/open|dropped|jaw/.test(m)) {
    c.ellipse(mx, my, mw * 0.5, headR * 0.18, [90, 25, 30]);
  } else if (/smile/.test(m)) {
    for (let i = -6; i <= 6; i++) c.circle(mx + (i / 6) * mw, my - Math.cos((i / 6) * 1.3) * headR * 0.09 + headR * 0.05, 0.35 * unit, [120, 40, 40]);
  } else if (/corners down|trembling/.test(m)) {
    for (let i = -6; i <= 6; i++) c.circle(mx + (i / 6) * mw * 0.85, my + Math.cos((i / 6) * 1.3) * headR * 0.08 - headR * 0.02, 0.35 * unit, [120, 40, 40]);
  } else if (/bared teeth/.test(m)) {
    c.rect(mx - mw * 0.7, my - headR * 0.05, mw * 1.4, headR * 0.1, [245, 245, 245]);
  } else {
    c.line(mx - mw * 0.6, my, mx + mw * 0.6, my, 0.45 * unit, [120, 40, 40]);
  }
  return { headX, headY, headR, shoulderY };
}


/** Insert shot: a close-up of the prop on a surface (letter, cup, phone, key, weapon, bag, box...). */
function drawInsert(c, prop, design, t, progress) {
  const palette = design.palette ?? ['#5b4636', '#c9a66b', '#efe6d8'];
  const surface = hex(palette[1], [150, 120, 90]);
  c.vgradient(shade(surface, 0.55), shade(surface, 0.85));
  for (let i = 0; i < 7; i++) c.line(0, c.h * (0.15 + i * 0.13), c.w, c.h * (0.17 + i * 0.13), Math.max(1, c.h / 300), shade(surface, 0.7), 0.35); // wood grain
  const s = (c.h / 720) * (1 + 0.12 * progress); // slow push-in
  const x = c.w / 2;
  const y = c.h / 2 + 10 * s;
  const name = String(prop).toLowerCase();
  c.ellipse(x + 12 * s, y + 18 * s, 230 * s, 40 * s, [0, 0, 0], 0.25); // shadow
  if (/letter|paper|note|envelope|document|file|photo/.test(name)) {
    c.polygon([[x - 200 * s, y - 130 * s], [x + 190 * s, y - 145 * s], [x + 205 * s, y + 125 * s], [x - 190 * s, y + 140 * s]], [240, 232, 210]);
    for (let i = 0; i < 8; i++) c.line(x - 160 * s, y - 95 * s + i * 28 * s, x + (120 - (i % 3) * 30) * s, y - 100 * s + i * 28 * s, 2.4 * s, [70, 70, 110], 0.7);
    if (/envelope/.test(name)) c.polygon([[x - 200 * s, y - 130 * s], [x, y], [x + 190 * s, y - 145 * s]], [220, 210, 185]);
  } else if (/cup|glass|mug|tea|coffee/.test(name)) {
    c.rrect(x - 70 * s, y - 90 * s, 140 * s, 170 * s, 18 * s, [235, 235, 240]);
    c.ellipse(x, y - 90 * s, 70 * s, 18 * s, [120, 80, 50]);
    c.ellipse(x + 85 * s, y - 10 * s, 26 * s, 40 * s, [235, 235, 240]);
    for (let i = 0; i < 3; i++) c.line(x - 20 * s + i * 20 * s, y - 120 * s - ((t / 30 + i * 20) % 40) * s, x - 10 * s + i * 20 * s, y - 160 * s - ((t / 30 + i * 20) % 40) * s, 3 * s, [255, 255, 255], 0.25);
  } else if (/phone|mobile/.test(name)) {
    c.rrect(x - 75 * s, y - 150 * s, 150 * s, 300 * s, 22 * s, [25, 25, 30]);
    c.rrect(x - 65 * s, y - 135 * s, 130 * s, 260 * s, 10 * s, Math.floor(t / 600) % 2 ? [90, 140, 220] : [60, 100, 180]);
  } else if (/key/.test(name)) {
    c.circle(x - 80 * s, y, 45 * s, [200, 170, 60]);
    c.circle(x - 80 * s, y, 18 * s, shade(surface, 0.7));
    c.rect(x - 40 * s, y - 10 * s, 170 * s, 20 * s, [200, 170, 60]);
    c.rect(x + 90 * s, y + 10 * s, 14 * s, 30 * s, [200, 170, 60]);
  } else if (/gun|pistol|revolver/.test(name)) {
    c.rrect(x - 160 * s, y - 40 * s, 260 * s, 50 * s, 8 * s, [45, 45, 50]);
    c.polygon([[x + 40 * s, y + 5 * s], [x + 100 * s, y + 5 * s], [x + 130 * s, y + 120 * s], [x + 70 * s, y + 120 * s]], [60, 50, 40]);
  } else if (/knife|blade/.test(name)) {
    c.polygon([[x - 200 * s, y], [x + 40 * s, y - 25 * s], [x + 40 * s, y + 10 * s]], [200, 205, 215]);
    c.rrect(x + 40 * s, y - 25 * s, 130 * s, 35 * s, 10 * s, [70, 45, 30]);
  } else if (/bag|suitcase|box|parcel|package/.test(name)) {
    c.rrect(x - 160 * s, y - 100 * s, 320 * s, 200 * s, 16 * s, /box|parcel|package/.test(name) ? [170, 130, 80] : [90, 50, 40]);
    c.line(x - 160 * s, y - 20 * s, x + 160 * s, y - 20 * s, 4 * s, [0, 0, 0], 0.3);
  } else if (/ring|necklace|jewel/.test(name)) {
    c.circle(x, y, 60 * s, [220, 190, 80]);
    c.circle(x, y, 44 * s, shade(surface, 0.7));
    c.circle(x, y - 60 * s, 16 * s, [180, 230, 255]);
  } else {
    c.rrect(x - 120 * s, y - 80 * s, 240 * s, 160 * s, 20 * s, hex(palette[2], [200, 200, 200]));
  }
}

/**
 * Renders the scene picture into an MP4 (video only).
 * lines: [{ character, startMs, env: number[] (fps-rate envelope) }]
 */
export async function renderAnimatic({ pkg, cast, tl, lines, width, height, fps, outFile, onProgress }) {
  const scenePerf = pkg.performance;
  const env = pkg.design.envIn;
  const design = pkg.design.design;
  const allChars = [...new Set(scenePerf.beats.flatMap((b) => b.characters.map((c) => c.character)))];
  // Voice-only speakers (a narrator) are heard, not drawn, so they never join the on-screen order.
  const speakersOrder = [...new Set(scenePerf.beats.filter((b) => b.speaker && allChars.includes(b.speaker)).map((b) => b.speaker))];
  const order = [...speakersOrder, ...allChars.filter((c) => !speakersOrder.includes(c))];
  const W = width;
  const H = height;
  const world = new Canvas(W, H);
  const set = new Canvas(W, H);
  drawSet(set, design, env);
  const floorY = H * 0.86;
  const xs = {};
  order.forEach((c, i) => {
    if (i === 0) xs[c] = W * 0.36;
    else if (i === 1) xs[c] = W * 0.64;
    else xs[c] = W * (i % 2 ? 0.84 : 0.16) + (i > 3 ? (i % 2 ? -1 : 1) * W * 0.06 : 0);
  });
  const grade = gradeFor(env.timeOfDay, design.interior);
  const rain = /rain|storm/.test(env.weather ?? '') && !design.interior; // indoors the rain is only seen through windows
  const frame = new Canvas(W, H);
  const total = Math.ceil((tl.durationMs / 1000) * fps);
  const ff = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', String(fps), '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outFile], { stdio: ['pipe', 'ignore', 'pipe'], env: safeEnv(), windowsHide: true });
  let err = '';
  ff.stderr.on('data', (d) => { err += d; });
  const done = new Promise((res, rej) => { ff.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg (animatic) failed: ${err.slice(-800)}`)))); ff.on('error', rej); });
  const write = (buf) => new Promise((res) => { if (ff.stdin.write(buf)) res(); else ff.stdin.once('drain', res); });

  const perfAt = (beatIdx) => scenePerf.beats.find((b) => b.beat === beatIdx) ?? scenePerf.beats[0];
  for (let f = 0; f < total; f++) {
    const t = (f / fps) * 1000;
    const seg = segmentAt(tl, Math.min(t, tl.durationMs - tl.fadeOutMs - 1));
    const shot = seg.shot;
    const beat = perfAt(shot.beatFrom);
    world.buf.set(set.buf);
    const heads = {};
    // Back-to-front: background characters first.
    const drawOrder = [...order].sort((a, b) => (beat?.characters.find((x) => x.character === a)?.role === 'background' ? -1 : 0) - (beat?.characters.find((x) => x.character === b)?.role === 'background' ? -1 : 0));
    for (const name of drawOrder) {
      const cp = beat?.characters.find((x) => x.character === name);
      const line = lines.find((l) => l.character === name && t >= l.startMs && t < l.startMs + (l.env.length / fps) * 1000);
      const mouthOpen = line ? line.env[Math.min(line.env.length - 1, Math.floor(((t - line.startMs) / 1000) * fps))] ?? 0 : 0;
      const target = cp?.gazeTarget && xs[cp.gazeTarget] !== undefined ? xs[cp.gazeTarget] - xs[name] : 0;
      heads[name] = drawCharacter(world, cast[name] ?? {}, cp, xs[name], floorY, t, { speaking: Boolean(line), mouthOpen, gazeX: target, gazeDown: cp?.gazeTarget === 'down', gestureRate: cast[name]?.identity?.acting?.gestureRate, facing: target >= 0 ? 1 : -1 });
    }
    // Held umbrellas are drawn open over the holder's head, so a rain scene reads as it is written.
    for (const pr of env.props ?? []) {
      const h = pr.present && pr.holder ? heads[pr.holder] : null;
      if (h && /umbrella/i.test(pr.prop ?? '')) drawUmbrella(world, h, pr.prop);
    }
    if (rain) for (let i = 0; i < 140; i++) { const rx = ((i * 97 + t * 0.9) % W); const ry = ((i * 53 + t * 1.6) % H); world.line(rx, ry, rx - 3, ry + 12, 1, [190, 200, 230], 0.5); }

    // Virtual camera.
    const progress = Math.max(0, Math.min(1, (t - seg.inMs) / Math.max(1, seg.outMs - seg.inMs)));
    let zoom = ZOOM[shot.size] ?? 1.3;
    if (shot.move === 'push_in' || shot.move === 'dolly_in') zoom *= 1 + 0.22 * progress;
    if (shot.move === 'dolly_out') zoom *= 1.22 - 0.22 * progress;
    let cx = W / 2;
    let cy = H / 2;
    const focus = shot.focus && heads[shot.focus] ? heads[shot.focus] : null;
    if (shot.size === 'INSERT') { cx = W * 0.5; cy = H * 0.72; }
    else if (focus && zoom > 1.25) { cx = focus.headX; cy = focus.headY + (H / zoom) * (zoom >= 2.2 ? 0.1 : 0.22); } // eyes on the upper third
    else if (shot.subject?.length) { const hs = shot.subject.filter((s) => heads[s]).map((s) => heads[s]); if (hs.length) { cx = hs.reduce((a, h) => a + h.headX, 0) / hs.length; cy = zoom > 1.25 ? Math.min(...hs.map((h) => h.headY)) + (H / zoom) * 0.28 : H * 0.55; } }
    if (shot.size === 'OTS' && shot.subject?.[1] && heads[shot.subject[1]]) cx = cx * 0.75 + heads[shot.subject[1]].headX * 0.25;
    if (shot.move === 'track' || shot.move === 'pan') cx += (progress - 0.5) * W * 0.12;
    if (shot.move === 'crane') cy -= (1 - progress) * H * 0.15;
    const hand = shot.move === 'handheld' ? 1 : 0;
    if (shot.size === 'INSERT') drawInsert(frame, String(shot.focus ?? '').replace(/^object:/, '') || shot.purpose, design, t, progress);
    else frame.blitCamera(world, cx, cy, zoom, hand * noise(t, 3) * 6, hand * noise(t, 7) * 4);
    // Grade: time of day, flashback desaturation, fades.
    let mult = grade.mult;
    if (tl.fadeInMs && t < tl.fadeInMs) mult *= t / tl.fadeInMs;
    if (tl.dissolveInMs && t < tl.dissolveInMs) mult *= 0.4 + 0.6 * (t / tl.dissolveInMs);
    if (tl.fadeOutMs && t > tl.durationMs - tl.fadeOutMs) mult *= Math.max(0, (tl.durationMs - t) / tl.fadeOutMs);
    const flash = /flashback/.test(shot.lighting?.mood ?? '');
    if (mult !== 1 || flash || grade.tint[0] !== 255) frame.grade(mult, flash ? 0.65 : 0, grade.tint);
    await write(frame.buf);
    if (onProgress && f % Math.max(1, Math.floor(total / 20)) === 0) await onProgress(f / total);
  }
  ff.stdin.end();
  await done;
  return { frames: total, width: W, height: H, fps };
}
