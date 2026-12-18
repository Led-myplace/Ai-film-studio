// Maps the editor's cut (edit decision list) onto the performance timeline so picture, dialogue,
// effects and mouth animation stay in sync. Pure functions (unit-testable).

/** Returns the scene timeline: ordered segments (one per edit decision) and the start time of each beat in the cut. */
export function buildTimeline(pkg) {
  const shots = pkg.camera.shots;
  const decisions = pkg.edit.decisions.filter((d) => d.transition !== 'fade_out');
  const fadeOut = pkg.edit.decisions.find((d) => d.transition === 'fade_out');
  const segments = decisions.map((d) => ({ ...d, shot: shots[d.shot] ?? shots[0] }));
  const beatStart = new Map();
  for (const seg of segments) {
    if (seg.shot.purpose?.startsWith('Show')) continue; // reaction shots play after the line
    for (let b = seg.shot.beatFrom; b <= seg.shot.beatTo; b++) if (!beatStart.has(b)) beatStart.set(b, seg.inMs);
  }
  // Beats with no shot of their own (e.g. covered by the establishing shot) follow the previous beat.
  const perfBeats = pkg.performance.beats;
  let last = 0;
  for (const pb of perfBeats) {
    if (!beatStart.has(pb.beat)) beatStart.set(pb.beat, last);
    last = beatStart.get(pb.beat) + Math.max(0, pb.endMs - pb.startMs);
  }
  const end = segments.length ? segments[segments.length - 1].outMs : pkg.performance.durationMs;
  return { segments, beatStart, durationMs: end + (fadeOut ? fadeOut.outMs - fadeOut.inMs : 0), fadeOutMs: fadeOut ? fadeOut.outMs - fadeOut.inMs : 0, fadeInMs: decisions[0]?.transition === 'fade_in' ? decisions[0].transitionMs : 0, dissolveInMs: decisions[0]?.transition === 'dissolve' ? decisions[0].transitionMs : 0 };
}

/** When dialogue for a beat starts in the cut (after its emotional pause). */
export function lineStart(tl, perfBeat) {
  return (tl.beatStart.get(perfBeat.beat) ?? perfBeat.startMs) + (perfBeat.pauseBeforeMs ?? 0);
}

export function segmentAt(tl, t) {
  for (const s of tl.segments) if (t >= s.inMs && t < s.outMs) return s;
  return tl.segments[tl.segments.length - 1];
}

/** Maps an audio cue from performance time to cut time (synced cues follow their beat). */
export function cueTime(tl, pkg, cue) {
  if (cue.syncBeat !== undefined && cue.syncBeat !== null) {
    const pb = pkg.performance.beats.find((b) => b.beat === cue.syncBeat);
    if (pb) {
      const base = tl.beatStart.get(pb.beat) ?? 0;
      const offset = Math.max(0, cue.startMs - pb.startMs);
      return { startMs: base + offset, endMs: base + offset + (cue.endMs - cue.startMs) };
    }
  }
  if (cue.track === 'music' || cue.track === 'ambience') return { startMs: 0, endMs: tl.durationMs };
  return { startMs: cue.startMs, endMs: cue.endMs };
}
