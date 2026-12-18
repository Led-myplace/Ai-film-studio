/**
 * Quality Control department.
 *
 * Combines (a) real measurements reported by the render worker (ffprobe stream info, ffmpeg
 * blackdetect/freezedetect/ebur128/astats, TTS synthesis results, optional ASR/lip-sync/face
 * model scores) with (b) checks of the scene package against the continuity data.
 *
 * Honesty rule: a check is "pass" only if it actually ran. When the evidence it needs does not
 * exist (e.g. no lip-sync model enabled), it is "not_run" with the reason, and the overall result
 * becomes "incomplete" rather than "pass".
 */
import { emotionJumps } from './performance.ts';
import type { QcCheck, QcCheckName, QcReport, RenderMeasurements, ScenePackage, Severity } from './types.ts';
import type { ContinuityIssue } from './continuity.ts';

export interface QcInput {
  pkg: ScenePackage;
  m: RenderMeasurements | null;
  sceneNumber: number;
  continuity: ContinuityIssue[]; // continuity issues for this scene
  storyIssues: { severity: Severity; message: string }[]; // open story issues for this scene
  expectedLanguages: number; // audio tracks expected (1 or 2 for dual audio)
  identityLocked: Record<string, boolean>;
}

const ORDER: Severity[] = ['critical', 'major', 'minor', 'info'];
const worst = (f: { severity: Severity }[]): Severity => (f.length ? ORDER.find((s) => f.some((x) => x.severity === s))! : 'info');

function check(name: QcCheckName, method: string, findings: QcCheck['findings'], okMsg: string): QcCheck {
  const failing = findings.filter((f) => f.severity !== 'info');
  return { check: name, status: failing.length ? 'fail' : 'pass', severity: worst(findings), message: failing.length ? failing[0].message : okMsg, method, findings };
}
function notRun(name: QcCheckName, why: string): QcCheck {
  return { check: name, status: 'not_run', severity: 'info', message: 'Not validated', method: why, findings: [] };
}

function normalize(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9\u0900-\u097f ]/g, ' ').replace(/\s+/g, ' ').trim();
}
function wordErrorRate(ref: string, hyp: string): number {
  const r = normalize(ref).split(' ').filter(Boolean);
  const h = normalize(hyp).split(' ').filter(Boolean);
  const d = Array.from({ length: r.length + 1 }, (_, i) => [i, ...Array(h.length).fill(0)]);
  for (let j = 1; j <= h.length; j++) d[0][j] = j;
  for (let i = 1; i <= r.length; i++)
    for (let j = 1; j <= h.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
  return r.length ? d[r.length][h.length] / r.length : 0;
}

export function runQc(input: QcInput): QcReport {
  const { pkg, m } = input;
  const checks: QcCheck[] = [];
  const cont = (kind: string) => input.continuity.filter((c) => c.kind === kind).map((c) => ({ severity: c.severity, message: c.message }));

  // Plan-level checks: always runnable because they check the production data itself.
  const jumps = emotionJumps(pkg.performance);
  checks.push(check('emotional_continuity', 'Performance plan: listener emotion changes without a trigger', jumps.map((j) => ({ severity: 'minor' as Severity, message: `${j.character} flips from ${j.from} to ${j.to} at beat ${j.beat} without a cause` })), 'No unmotivated emotion changes in the performance plan'));
  checks.push(check('costume_consistency', 'Continuity engine: costume per story day and locked costumes', cont('costume'), 'Costumes consistent with story days and locks'));
  checks.push(check('prop_continuity', 'Continuity engine: prop presence, holders and condition', cont('prop'), 'Props consistent with previous scenes'));
  checks.push(check('background_consistency', 'Continuity engine: weather, lighting, location state', [...cont('environment'), ...cont('weather'), ...cont('lighting')], 'Environment consistent with previous scenes'));
  checks.push(check('story_continuity', 'Story validator issues for this scene + character status', [...input.storyIssues.filter((s) => s.severity !== 'info'), ...cont('character')], 'No open story issues for this scene'));

  if (!m) {
    for (const n of ['character_identity', 'facial_expression', 'body_movement', 'dialogue_accuracy', 'lip_sync', 'voice_consistency', 'visual_defects', 'audio_defects', 'scene_transitions'] as QcCheckName[])
      checks.push(notRun(n, 'No render exists for this scene yet'));
    return finish(checks);
  }

  // Visual defects: black / frozen frames, wrong resolution/fps, missing streams.
  const vis: QcCheck['findings'] = [];
  if (m.videoStreams < 1) vis.push({ severity: 'critical', message: 'Render has no video stream' });
  for (const b of m.blackSegments) vis.push({ severity: b.endMs - b.startMs > 1500 ? 'major' : 'minor', message: `Black frames ${(b.startMs / 1000).toFixed(1)}s–${(b.endMs / 1000).toFixed(1)}s`, atMs: b.startMs });
  const planned = pkg.edit.decisions.filter((d) => d.transition !== 'fade_out' && d.transition !== 'fade_in');
  for (const f of m.frozenSegments) {
    // Holds are expected for static shots in the CPU animatic; only flag long freezes.
    if (f.endMs - f.startMs > 8000) vis.push({ severity: 'minor', message: `Frozen picture ${(f.startMs / 1000).toFixed(1)}s–${(f.endMs / 1000).toFixed(1)}s`, atMs: f.startMs });
  }
  checks.push(check('visual_defects', 'ffprobe streams + ffmpeg blackdetect/freezedetect on the render', vis, `Video stream OK (${m.width}x${m.height} @ ${m.fps} fps), no black or frozen segments`));

  // Audio defects: loudness, peaks, clipping, missing tracks.
  const aud: QcCheck['findings'] = [];
  if (m.audioStreams < input.expectedLanguages) aud.push({ severity: 'major', message: `Expected ${input.expectedLanguages} audio track(s), found ${m.audioStreams}` });
  if (m.integratedLufs === undefined) aud.push({ severity: 'info', message: 'Loudness not measured' });
  else if (Math.abs(m.integratedLufs - pkg.sound.mix.masterLufs) > 2) aud.push({ severity: 'minor', message: `Integrated loudness ${m.integratedLufs.toFixed(1)} LUFS, target ${pkg.sound.mix.masterLufs}` });
  if (m.truePeakDb !== undefined && m.truePeakDb > pkg.sound.mix.truePeakDb + 0.5) aud.push({ severity: 'major', message: `True peak ${m.truePeakDb.toFixed(1)} dBTP exceeds ${pkg.sound.mix.truePeakDb}` });
  if ((m.clippedSamples ?? 0) > 0) aud.push({ severity: 'major', message: `${m.clippedSamples} clipped samples` });
  if (m.integratedLufs === undefined) checks.push(notRun('audio_defects', 'Worker did not report loudness measurements'));
  else checks.push(check('audio_defects', 'ffmpeg ebur128 (loudness, true peak) + astats (clipping)', aud, `Loudness ${m.integratedLufs.toFixed(1)} LUFS, peak ${m.truePeakDb?.toFixed(1)} dBTP, no clipping`));

  // Dialogue: every planned line must have synthesized audio; ASR comparison when available.
  const planLines = pkg.performance.beats.filter((b) => b.speaker && b.line);
  const dl: QcCheck['findings'] = [];
  for (const b of planLines) {
    const got = m.dialogueLines.find((x) => x.beat === b.beat);
    if (!got || !got.synthesized) dl.push({ severity: 'major', message: `No dialogue audio for ${b.speaker} (beat ${b.beat})${got ? `: ${got.ttsEngine} unavailable` : ''}`, atMs: b.startMs });
  }
  if (m.transcript?.length) {
    for (const b of planLines) {
      const tr = m.transcript.find((x) => x.beat === b.beat);
      if (!tr) continue;
      const wer = wordErrorRate(b.line!, tr.text);
      if (wer > 0.35) dl.push({ severity: 'major', message: `Line at beat ${b.beat} does not match the script (word error ${(wer * 100).toFixed(0)}%)`, atMs: b.startMs });
    }
    checks.push(check('dialogue_accuracy', 'ASR transcript vs screenplay (word error rate) + TTS coverage', dl, `All ${planLines.length} lines present and match the script`));
  } else if (dl.length) {
    checks.push(check('dialogue_accuracy', 'TTS coverage only (no ASR model enabled)', dl, ''));
  } else if (planLines.length === 0) {
    checks.push(check('dialogue_accuracy', 'Scene has no dialogue', [], 'No dialogue in this scene'));
  } else {
    checks.push(notRun('dialogue_accuracy', `All ${planLines.length} lines were synthesized from the script text, but no ASR model is enabled to verify the audio matches`));
  }

  // Voice consistency: each character used one engine+voice for all lines in this render.
  const voices = new Map<string, Set<string>>();
  for (const l of m.dialogueLines.filter((x) => x.synthesized)) {
    if (!voices.has(l.character)) voices.set(l.character, new Set());
    voices.get(l.character)!.add(`${l.ttsEngine}:${l.voice}`);
  }
  if (voices.size === 0) checks.push(planLines.length ? notRun('voice_consistency', 'No synthesized dialogue to compare') : check('voice_consistency', 'No dialogue', [], 'No dialogue in this scene'));
  else checks.push(check('voice_consistency', 'Voice id per character across lines in this render', [...voices.entries()].filter(([, v]) => v.size > 1).map(([c, v]) => ({ severity: 'major' as Severity, message: `${c} uses ${v.size} different voices: ${[...v].join(', ')}` })), `Each of ${voices.size} speaking character(s) used one consistent voice`));

  // Lip-sync, identity, expression, body movement: need model-based evaluators on GPU renders.
  if (m.lipSync) checks.push(check('lip_sync', m.lipSync.method, m.lipSync.score < 0.6 ? [{ severity: 'major', message: `Lip-sync score ${m.lipSync.score.toFixed(2)} below 0.60` }] : [], `Lip-sync score ${m.lipSync.score.toFixed(2)}`));
  else checks.push(notRun('lip_sync', m.renderer === 'animatic-cpu' ? 'CPU animatic uses amplitude-driven 2D mouth shapes; no lip-sync evaluator model is enabled' : 'No lip-sync evaluator model is enabled'));
  if (m.identity) {
    const low = Object.entries(m.identity.scores).filter(([, s]) => s < 0.5);
    checks.push(check('character_identity', m.identity.method, low.map(([c, s]) => ({ severity: (input.identityLocked[c] ? 'critical' : 'major') as Severity, message: `${c} does not match the approved reference (similarity ${s.toFixed(2)})` })), 'All characters match approved references'));
  } else checks.push(notRun('character_identity', m.renderer === 'animatic-cpu' ? 'CPU animatic draws characters from the identity record (skin, hair, costume colours); no face-recognition model is enabled to verify generated faces' : 'No face-recognition model is enabled'));
  checks.push(notRun('facial_expression', 'Expression directions are in the performance plan; no expression-recognition model is enabled to verify the rendered faces'));
  checks.push(notRun('body_movement', 'No pose-estimation model is enabled to verify rendered movement'));

  // Transitions: rendered duration vs edit plan.
  const tr: QcCheck['findings'] = [];
  const expected = pkg.edit.durationMs;
  if (Math.abs(m.durationMs - expected) > Math.max(1500, expected * 0.1)) tr.push({ severity: 'minor', message: `Render is ${(m.durationMs / 1000).toFixed(1)}s, edit plan is ${(expected / 1000).toFixed(1)}s` });
  if (planned.length === 0) tr.push({ severity: 'major', message: 'Edit plan has no shots' });
  checks.push(check('scene_transitions', 'Render duration vs edit decision list', tr, `Duration ${(m.durationMs / 1000).toFixed(1)}s matches the edit plan`));

  return finish(checks);
}

function finish(checks: QcCheck[]): QcReport {
  const counts: Record<Severity, number> = { critical: 0, major: 0, minor: 0, info: 0 };
  for (const c of checks) for (const f of c.findings) counts[f.severity]++;
  const failed = checks.some((c) => c.status === 'fail' && (c.severity === 'critical' || c.severity === 'major'));
  const incomplete = checks.some((c) => c.status === 'not_run');
  const regenerate = checks.filter((c) => c.status === 'fail' && c.severity !== 'info').map((c) => ({ check: c.check, reason: c.message }));
  return { overall: failed ? 'fail' : incomplete ? 'incomplete' : 'pass', checks, counts, regenerate };
}
