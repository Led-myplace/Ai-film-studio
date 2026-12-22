/**
 * Production services shared by the film, worker and admin routes: loading the shared
 * production data model for an episode, syncing parsed scenes, running the AI Film Director,
 * running QC and building worker job payloads.
 */
import type { Env } from '../env';
import { fail, newId, now, safeJson } from '../util';
import { trackContinuity, type ContinuityIssue } from './continuity';
import { planProduction, type CastMember } from './director';
import { parseFountain } from './fountain';
import { runQc } from './qc';
import { assertUnlocked, event, getPlans, notifyProject, snapshot, touchProject, writePlan, type ProjectRow, type SceneRow } from './repo';
import { validateStory } from './story';
import type { CharacterIdentity, Costume, LocationDesign, ParsedScene, ParsedScreenplay, QcReport, RenderMeasurements, ScenePackage, StoryReport } from './types';

export interface EpisodeRow { id: string; project_id: string; number: number; title: string; synopsis: string; is_finale: number; status: string; locked: number; version: number }
export interface ScreenplayRow { id: string; project_id: string; episode_id: string; body: string; story_bible: string; validation: string | null; validated_at: number | null; status: string; locked: number; version: number }
export interface CharacterRow { id: string; project_id: string; code: string; name: string; identity: string; status: string; locked: number; version: number; source: string }
export interface CostumeRow { id: string; character_id: string; project_id: string; name: string; data: string; status: string; locked: number; version: number }

export async function loadEpisode(env: Env, episodeId: string) {
  const ep = await env.DB.prepare('SELECT * FROM episodes WHERE id = ?').bind(episodeId).first<EpisodeRow>();
  if (!ep) fail(404, 'Episode not found.', 'not_found');
  const sp = await env.DB.prepare('SELECT * FROM screenplays WHERE episode_id = ?').bind(episodeId).first<ScreenplayRow>();
  return { ep, sp };
}

export async function loadCast(env: Env, projectId: string): Promise<{ rows: CharacterRow[]; cast: Record<string, CastMember>; costumes: CostumeRow[] }> {
  const { results: rows } = await env.DB.prepare('SELECT * FROM characters WHERE project_id = ? ORDER BY code').bind(projectId).all<CharacterRow>();
  const { results: costumes } = await env.DB.prepare('SELECT * FROM costumes WHERE project_id = ? ORDER BY created_at').bind(projectId).all<CostumeRow>();
  const cast: Record<string, CastMember> = {};
  for (const r of rows) {
    if (r.status === 'rejected') continue;
    cast[r.name] = {
      identity: safeJson<CharacterIdentity>(r.identity, {} as CharacterIdentity),
      costumes: costumes.filter((c) => c.character_id === r.id && c.status !== 'rejected').map((c) => ({ ...safeJson<Costume>(c.data, {} as Costume), name: c.name })),
      locked: Boolean(r.locked),
    };
  }
  return { rows, cast, costumes };
}

export async function loadLocations(env: Env, projectId: string): Promise<Record<string, LocationDesign>> {
  const { results } = await env.DB.prepare("SELECT name, data, status FROM locations WHERE project_id = ? AND status != 'rejected'").bind(projectId).all<{ name: string; data: string; status: string }>();
  const out: Record<string, LocationDesign> = {};
  for (const r of results) out[r.name] = safeJson<LocationDesign>(r.data, {} as LocationDesign);
  return out;
}

/** All earlier episodes' character statuses and emotional carry, for cross-episode continuity. */
export async function projectScreenplays(env: Env, projectId: string): Promise<{ episode: EpisodeRow; parsed: ParsedScreenplay }[]> {
  const { results } = await env.DB.prepare('SELECT e.*, s.body FROM episodes e LEFT JOIN screenplays s ON s.episode_id = e.id WHERE e.project_id = ? ORDER BY e.number').bind(projectId).all<EpisodeRow & { body: string | null }>();
  return results.map((r) => ({ episode: r, parsed: parseFountain(r.body ?? '') }));
}

/**
 * Re-parses the screenplay into scene rows. Locked scenes keep their stored data; if the script
 * changed underneath a locked scene the change is reported instead of applied.
 */
/**
 * Saves a new screenplay version (snapshots before and after), re-parses it and syncs scenes.
 * Used by the screenplay editor and by the chat workspace when a film plan becomes a screenplay.
 */
export async function saveScreenplayVersion(env: Env, input: { project: ProjectRow; ep: EpisodeRow; sp: ScreenplayRow; body: string; userId: string; username: string; note: string }) {
  const { project, ep, sp, body, userId } = input;
  assertUnlocked(sp, 'The screenplay');
  if (body === sp.body) return { unchanged: true as const, version: sp.version, scenes: parseFountain(body).scenes.length, characters: [] as string[], conflicts: [] as string[] };
  await snapshot(env, project.id, 'screenplay', sp.id, sp.version, { body: sp.body, status: sp.status }, userId, 'before edit');
  await env.DB.prepare("UPDATE screenplays SET body = ?, status = 'draft', validation = NULL, validated_at = NULL, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?").bind(body, userId, now(), sp.id).run();
  await snapshot(env, project.id, 'screenplay', sp.id, sp.version + 1, { body, status: 'draft' }, userId, input.note);
  const parsed = parseFountain(body);
  const { conflicts } = await syncScenes(env, project, ep, parsed, userId);
  await touchProject(env, project.id);
  await notifyProject(env, project.id, 'shared_update', `Screenplay updated: ${project.title}`, `${input.username} edited the screenplay (${parsed.scenes.length} scenes).`, `/projects/${project.id}/episodes/${ep.id}`, userId);
  return { unchanged: false as const, version: sp.version + 1, scenes: parsed.scenes.length, characters: parsed.characters, conflicts };
}

export async function syncScenes(env: Env, project: ProjectRow, ep: EpisodeRow, parsed: ParsedScreenplay, userId: string) {
  const { results: existing } = await env.DB.prepare('SELECT * FROM scenes WHERE episode_id = ?').bind(ep.id).all<SceneRow>();
  const byNum = new Map(existing.map((s) => [s.number, s]));
  const conflicts: string[] = [];
  const t = now();
  const stmts: D1PreparedStatement[] = [];
  for (const s of parsed.scenes) {
    const cur = byNum.get(s.number);
    const data = JSON.stringify(s);
    if (!cur) {
      stmts.push(env.DB.prepare("INSERT INTO scenes (id, project_id, episode_id, number, heading, data, status, locked, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'draft', 0, 1, ?, ?)").bind(newId('scn_'), project.id, ep.id, s.number, s.heading, data, t, t));
    } else if (cur.data !== data) {
      if (cur.locked) {
        conflicts.push(`Scene ${s.number} is locked, so the script change to it was not applied. Unlock the scene to update it.`);
        continue;
      }
      await snapshot(env, project.id, 'scene', cur.id, cur.version, safeJson(cur.data, {}), userId, 'before screenplay edit');
      stmts.push(env.DB.prepare("UPDATE scenes SET heading = ?, data = ?, status = 'draft', version = version + 1, updated_at = ? WHERE id = ?").bind(s.heading, data, t, cur.id));
    }
    byNum.delete(s.number);
  }
  for (const [, extra] of byNum) {
    if (extra.locked) conflicts.push(`Scene ${extra.number} is locked but no longer in the script. It was kept; unlock it to remove it.`);
    else stmts.push(env.DB.prepare('DELETE FROM scenes WHERE id = ?').bind(extra.id));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return { conflicts };
}

export async function validateEpisode(env: Env, project: ProjectRow, ep: EpisodeRow, sp: ScreenplayRow, extraIssues: StoryReport['issues'] = []): Promise<StoryReport> {
  const parsed = parseFountain(sp.body);
  // Character statuses carried from earlier episodes (e.g. a character who died in episode 2).
  const { rows } = await loadCast(env, project.id);
  const known = rows.map((r) => ({ name: r.name, storyStatus: safeJson<CharacterIdentity>(r.identity, {} as CharacterIdentity).storyStatus }));
  const earlier = await projectScreenplays(env, project.id);
  for (const e of earlier.filter((x) => x.episode.number < ep.number)) {
    const r = validateStory(e.parsed);
    void r;
    for (const s of e.parsed.scenes) for (const b of s.beats) for (const a of b.annotations ?? []) if (a.type === 'status') {
      const k = known.find((x) => x.name === a.character);
      if (k) k.storyStatus = a.status; else known.push({ name: a.character, storyStatus: a.status });
    }
  }
  const report = validateStory(parsed, { format: project.format, isFinale: Boolean(ep.is_finale), knownCharacters: known });
  report.issues.push(...extraIssues);
  if (extraIssues.some((i) => i.severity === 'critical')) report.ok = false;
  const t = now();
  const stmts = [
    env.DB.prepare("DELETE FROM story_issues WHERE episode_id = ? AND status = 'open'").bind(ep.id),
    env.DB.prepare('UPDATE screenplays SET validation = ?, validated_at = ? WHERE id = ?').bind(JSON.stringify(report), t, sp.id),
    ...report.issues.map((i) => env.DB.prepare('INSERT INTO story_issues (id, project_id, episode_id, scene_number, severity, kind, message, source, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(newId('iss_'), project.id, ep.id, i.scene ?? null, i.severity, i.kind, i.message, i.source, 'open', t)),
  ];
  if (report.ok) stmts.push(env.DB.prepare("UPDATE scenes SET status = 'validated', updated_at = ? WHERE episode_id = ? AND status = 'draft'").bind(t, ep.id));
  await env.DB.batch(stmts);
  await event(env, 'story_validated', { ok: report.ok, critical: report.issues.filter((i) => i.severity === 'critical').length, major: report.issues.filter((i) => i.severity === 'major').length, total: report.issues.length }, { projectId: project.id });
  return report;
}

/** Runs every department for the episode (or selected scenes) and stores the results as proposals. */
export async function preproduceEpisode(env: Env, project: ProjectRow, ep: EpisodeRow, userId: string, opts: { scenes?: number[]; regenerate?: boolean; departments?: string[] } = {}) {
  const { sp } = await loadEpisode(env, ep.id);
  if (!sp?.body.trim()) fail(400, 'Write or generate the screenplay first.', 'no_screenplay');
  const validation = safeJson<StoryReport | null>(sp.validation, null);
  if (!validation || (sp.validated_at ?? 0) < 1) fail(409, 'Run the story validation check before pre-production.', 'not_validated');
  const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM story_issues WHERE episode_id = ? AND status = 'open' AND severity = 'critical'").bind(ep.id).first<{ n: number }>();
  if ((open?.n ?? 0) > 0) fail(409, `The story has ${open!.n} critical issue(s). Fix them in the screenplay (or dismiss them) before production begins.`, 'story_blocked');

  const parsed = parseFountain(sp.body);
  const { cast } = await loadCast(env, project.id);
  const missing = parsed.characters.filter((c) => !cast[c]);
  if (missing.length) fail(409, `Cast these characters first (run Casting): ${missing.join(', ')}.`, 'not_cast');
  const locations = await loadLocations(env, project.id);

  const { results: sceneRows } = await env.DB.prepare('SELECT * FROM scenes WHERE episode_id = ? ORDER BY number').bind(ep.id).all<SceneRow>();
  const lockedPlans: Record<number, Partial<ScenePackage>> = {};
  for (const s of sceneRows) {
    const plans = await getPlans(env, s.id);
    const keep: Partial<ScenePackage> = {};
    for (const [d, p] of Object.entries(plans)) {
      if (p.locked || s.locked || (p.status === 'approved' && !opts.regenerate) || (opts.departments && !opts.departments.includes(d))) (keep as Record<string, unknown>)[d] = p.parsed;
    }
    lockedPlans[s.number] = keep;
  }
  // Emotional carry-in from the previous episode's final states.
  const plan = planProduction({ screenplay: parsed, cast, locations, era: project.era, lockedPlans, onlyScenes: opts.scenes });

  // Persist new location designs as proposals (approved/locked ones are reused as-is).
  const t = now();
  for (const s of parsed.scenes) {
    const pkg = plan.scenes[s.number];
    if (!pkg || locations[s.location]) continue;
    await env.DB.prepare("INSERT OR IGNORE INTO locations (id, project_id, name, data, status, locked, version, created_at, updated_at) VALUES (?, ?, ?, ?, 'proposed', 0, 1, ?, ?)").bind(newId('loc_'), project.id, s.location, JSON.stringify(pkg.design.design), t, t).run();
    locations[s.location] = pkg.design.design;
  }
  const written: Record<number, Record<string, string>> = {};
  for (const row of sceneRows) {
    const pkg = plan.scenes[row.number];
    if (!pkg) continue;
    if (row.locked) { written[row.number] = { scene: 'kept_locked' }; continue; }
    written[row.number] = {};
    for (const [dept, data] of Object.entries(pkg)) {
      if (opts.departments && !opts.departments.includes(dept)) continue;
      written[row.number][dept] = await writePlan(env, project.id, row.id, dept, data, 'rules', userId, Boolean(opts.regenerate));
    }
    const issues = plan.continuityIssues.filter((i) => i.scene === row.number);
    await writePlan(env, project.id, row.id, 'continuity', { issues }, 'rules', userId, true);
    if (['draft', 'validated', 'preproduced', 'failed'].includes(row.status)) await env.DB.prepare("UPDATE scenes SET status = 'preproduced', updated_at = ? WHERE id = ?").bind(t, row.id).run();
    // Director analytics come from these real events.
    const shots = pkg.camera.shots;
    const emotions: Record<string, number> = {};
    for (const b of pkg.performance.beats) for (const c of b.characters) emotions[c.emotion] = (emotions[c.emotion] ?? 0) + 1;
    await event(env, 'scene_directed', { scene: row.number, shots: shots.length, sizes: count(shots.map((s) => s.size)), moves: count(shots.map((s) => s.move)), emotions, continuityIssues: issues.length }, { projectId: project.id, sceneId: row.id, userId });
  }
  await env.DB.prepare("UPDATE projects SET status = CASE WHEN status = 'development' THEN 'preproduction' ELSE status END, updated_at = ? WHERE id = ?").bind(t, project.id).run();
  await notifyProject(env, project.id, 'storyboards_ready', `Storyboards ready: ${project.title}${project.format === 'series' ? ` episode ${ep.number}` : ''}`, `${Object.keys(written).length} scene(s) have a pre-production pack and storyboard waiting for approval.`, `/projects/${project.id}/episodes/${ep.id}`);
  return { written, continuityIssues: plan.continuityIssues, departmentsRun: plan.departmentsRun.length };
}

function count(xs: string[]) {
  const o: Record<string, number> = {};
  for (const x of xs) o[x] = (o[x] ?? 0) + 1;
  return o;
}

/** Full scene package as stored (latest versions), for the worker and QC. */
export async function scenePackage(env: Env, sceneId: string): Promise<{ pkg: ScenePackage; continuity: ContinuityIssue[] } | null> {
  const plans = await getPlans(env, sceneId);
  const need = ['breakdown', 'design', 'costume', 'performance', 'camera', 'sound', 'storyboard', 'edit'];
  if (!need.every((d) => plans[d])) return null;
  const pkg = Object.fromEntries(need.map((d) => [d, plans[d].parsed])) as unknown as ScenePackage;
  return { pkg, continuity: (plans.continuity?.parsed as { issues: ContinuityIssue[] } | undefined)?.issues ?? [] };
}

export async function qcScene(env: Env, project: ProjectRow, scene: SceneRow, renderId: string | null, m: RenderMeasurements | null): Promise<QcReport> {
  const sp = await scenePackage(env, scene.id);
  if (!sp) fail(409, 'This scene has no pre-production pack yet.', 'no_package');
  const { results: issues } = await env.DB.prepare("SELECT severity, message FROM story_issues WHERE episode_id = ? AND scene_number = ? AND status = 'open'").bind(scene.episode_id, scene.number).all<{ severity: 'critical' | 'major' | 'minor' | 'info'; message: string }>();
  const { rows } = await loadCast(env, project.id);
  const parsed = safeJson<ParsedScene>(scene.data, {} as ParsedScene);
  const identityLocked: Record<string, boolean> = {};
  for (const r of rows) if (parsed.characters?.includes(r.name)) identityLocked[r.name] = Boolean(r.locked);
  const report = runQc({ pkg: sp.pkg, m, sceneNumber: scene.number, continuity: sp.continuity, storyIssues: issues, expectedLanguages: project.secondary_language ? 2 : 1, identityLocked });
  await env.DB.prepare('INSERT INTO qc_reports (id, project_id, scene_id, render_id, checks, overall, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(newId('qc_'), project.id, scene.id, renderId, JSON.stringify(report), report.overall, now()).run();
  await event(env, 'qc_report', { overall: report.overall, counts: report.counts, failed: report.checks.filter((c) => c.status === 'fail').map((c) => c.check), notRun: report.checks.filter((c) => c.status === 'not_run').map((c) => c.check) }, { projectId: project.id, sceneId: scene.id });
  return report;
}

/** Continuity across the whole project (all episodes in order). */
export async function projectContinuity(env: Env, projectId: string) {
  const eps = await projectScreenplays(env, projectId);
  const { cast } = await loadCast(env, projectId);
  const locations = await loadLocations(env, projectId);
  const scenes: (ParsedScene & { episode: number })[] = [];
  for (const e of eps) for (const s of e.parsed.scenes) scenes.push({ ...s, episode: e.episode.number });
  const renumbered = scenes.map((s, i) => ({ ...s, number: i + 1 }));
  const defaults: Record<string, string> = {};
  const lockedCostumes: Record<string, string> = {};
  for (const [n, m] of Object.entries(cast)) {
    defaults[n] = m.identity.defaultCostume || m.costumes[0]?.name || 'Main costume';
    if (m.locked) lockedCostumes[n] = defaults[n];
  }
  const standing: Record<string, string[]> = {};
  for (const [l, d] of Object.entries(locations)) standing[l] = d.standingProps ?? [];
  const r = trackContinuity({ scenes: renumbered, defaultCostumes: defaults, standingProps: standing, lockedCostumes });
  const where = (n: number) => ({ episode: scenes[n - 1]?.episode, scene: scenes[n - 1]?.number });
  return {
    issues: r.issues.map((i) => ({ ...i, ...where(i.scene) })),
    timeline: r.scenes.map((s) => ({ ...where(s.scene), storyDay: s.storyDay, location: s.envIn.location, timeOfDay: s.envIn.timeOfDay, weather: s.envIn.weather, lighting: s.envIn.lighting, props: s.envOut.props, costumes: s.costumes, statuses: s.statuses })),
  };
}
