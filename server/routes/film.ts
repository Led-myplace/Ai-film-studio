import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { aiConfigured } from '../nvidia';
import { imagesConfigured } from '../images';
import { deleteProjectFiles, getProjectFile, putFile, sniffImage } from '../storage';
import { rateLimit } from '../auth';
import { body, fail, newId, now, parse, parsePatch, randomToken, safeJson, sha256 } from '../util';
import { enrichCast, reviewStory, writeScreenplay } from '../film/ai';
import { proposeCast } from '../film/casting';
import { canTransition, type SceneState } from '../film/director';
import { schedule } from '../film/departments';
import { parseFountain } from '../film/fountain';
import { APPROVAL_PERMISSION, can, FAIR_USE, frameSize, PLATFORM_PRESETS, ROLES, type Permission, type Role } from '../film/policy';
import {
  aiFairUse, assertUnlocked, audit, event, getPlans, notifyProject, projectAccess, roleIn, sceneAccess, snapshot, touchProject, VERSIONED, writePlan,
  type PlanRow, type ProjectRow, type SceneRow,
} from '../film/repo';
import { loadCast, loadEpisode, preproduceEpisode, saveScreenplayVersion, projectContinuity, qcScene, scenePackage, syncScenes, validateEpisode, type CharacterRow, type CostumeRow, type EpisodeRow } from '../film/service';
import { referenceSheet } from '../film/sheets';
import { DEPARTMENTS, type CharacterIdentity, type Costume, type ParsedScene, type RenderMeasurements, type StoryReport } from '../film/types';

export const film = new Hono<AppEnv>();

const LANG = z.string().trim().min(2).max(10).regex(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/);

// ======================= Projects =======================

film.get('/projects', async (c) => {
  const u = c.get('user');
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, CASE WHEN p.owner_id = ?1 THEN 'owner' ELSE m.role END AS role,
            (SELECT COUNT(*) FROM scenes s WHERE s.project_id = p.id) AS scene_count
       FROM projects p LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = ?1
      WHERE p.owner_id = ?1 OR m.user_id = ?1 ORDER BY p.updated_at DESC`,
  ).bind(u.id).all();
  return c.json({ projects: results });
});

const projectInput = z.object({
  title: z.string().trim().min(1).max(120),
  logline: z.string().trim().max(1000).default(''),
  genre: z.string().trim().max(60).default(''),
  format: z.enum(['film', 'series']).default('film'),
  filmLanguage: LANG.default('en'),
  secondaryLanguage: LANG.nullable().optional(),
  era: z.string().trim().max(80).default('contemporary'),
  commercial: z.boolean().default(true),
});

film.post('/projects', async (c) => {
  const u = c.get('user');
  const input = parse(projectInput, await body(c.req));
  const t = now();
  const id = newId('prj_');
  const epId = newId('ep_');
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO projects (id, owner_id, title, logline, genre, format, film_language, secondary_language, era, commercial, visibility, status, paused, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)')
      .bind(id, u.id, input.title, input.logline, input.genre, input.format, input.filmLanguage, input.secondaryLanguage ?? null, input.era, input.commercial ? 1 : 0, 'private', 'development', JSON.stringify({ autoRegenerate: 'ask', regenerateChecks: ['visual_defects', 'audio_defects'], renderer: 'animatic', export: { aspect: '16:9', resolution: '720p', fps: 24, format: 'mp4' } }), t, t),
    c.env.DB.prepare("INSERT INTO episodes (id, project_id, number, title, synopsis, created_at, updated_at) VALUES (?, ?, 1, ?, '', ?, ?)").bind(epId, id, input.format === 'series' ? 'Episode 1' : input.title, t, t),
    c.env.DB.prepare("INSERT INTO screenplays (id, project_id, episode_id, body, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?)").bind(newId('spl_'), id, epId, t, t),
  ]);
  await audit(c.env, u.id, id, 'project.create', 'project', id, input.title);
  await event(c.env, 'project_created', { format: input.format }, { projectId: id, userId: u.id });
  return c.json({ id, episodeId: epId });
});

film.get('/projects/:id', async (c) => {
  const { project, role } = await projectAccess(c, c.req.param('id'), 'read');
  const { results: episodes } = await c.env.DB.prepare(
    `SELECT e.*, s.status AS screenplay_status, s.locked AS screenplay_locked, s.validated_at,
            (SELECT COUNT(*) FROM scenes x WHERE x.episode_id = e.id) AS scene_count,
            (SELECT COUNT(*) FROM story_issues i WHERE i.episode_id = e.id AND i.status = 'open' AND i.severity = 'critical') AS critical_issues
       FROM episodes e LEFT JOIN screenplays s ON s.episode_id = e.id WHERE e.project_id = ? ORDER BY e.number`,
  ).bind(project.id).all();
  const { results: states } = await c.env.DB.prepare('SELECT status, COUNT(*) AS n FROM scenes WHERE project_id = ? GROUP BY status').bind(project.id).all();
  const { results: jobs } = await c.env.DB.prepare("SELECT status, COUNT(*) AS n FROM jobs WHERE project_id = ? AND created_at > ? GROUP BY status").bind(project.id, now() - 7 * 86400_000).all();
  const pending = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM scene_plans WHERE project_id = ? AND status = 'proposed' AND department = 'storyboard'").bind(project.id).first<{ n: number }>();
  return c.json({ project: { ...project, settings: safeJson(project.settings, {}) }, role, permissions: permissionsFor(role), episodes, sceneStates: states, jobs, pendingStoryboards: pending?.n ?? 0, aiConfigured: aiConfigured(c.env), videoAvailable: await videoRendererOnline(c.env), storybookAvailable: imagesConfigured(c.env) && (await workerOnlineWith(c.env, 'storybook')) });
});

function permissionsFor(role: Role) {
  const all: Permission[] = ['read', 'comment', 'edit_story', 'edit_characters', 'edit_voices', 'edit_design', 'preproduce', 'render', 'edit_cut', 'qc', 'export', 'manage_members', 'delete_project', 'pause', 'publish'];
  return all.filter((p) => can(role, p));
}

film.patch('/projects/:id', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'preproduce');
  const input = parsePatch(projectInput.partial().extend({
    settings: z.object({
      autoRegenerate: z.enum(['off', 'ask', 'auto']).optional(),
      regenerateChecks: z.array(z.string().max(40)).max(14).optional(),
      renderer: z.enum(['animatic', 'storybook', 'video']).optional(),
      visualStyle: z.string().trim().max(400).optional(),
      export: z.record(z.string(), z.unknown()).optional(),
    }).optional(),
  }), await body(c.req));
  const settings: Record<string, unknown> = { ...safeJson<Record<string, unknown>>(project.settings, {}), ...(input.settings ?? {}) };
  // Remember that a person picked the renderer, so the film assistant never changes it for them.
  if (input.settings?.renderer && input.settings.renderer !== safeJson<{ renderer?: string }>(project.settings, {}).renderer) settings.rendererChosen = true;
  await c.env.DB.prepare(
    'UPDATE projects SET title = ?, logline = ?, genre = ?, format = ?, film_language = ?, secondary_language = ?, era = ?, commercial = ?, settings = ?, updated_at = ? WHERE id = ?',
  ).bind(input.title ?? project.title, input.logline ?? project.logline, input.genre ?? project.genre, input.format ?? project.format, input.filmLanguage ?? project.film_language,
    input.secondaryLanguage === undefined ? project.secondary_language : input.secondaryLanguage, input.era ?? project.era, input.commercial === undefined ? project.commercial : input.commercial ? 1 : 0, JSON.stringify(settings), now(), project.id).run();
  await audit(c.env, c.get('user').id, project.id, 'project.update', 'project', project.id);
  return c.json({ ok: true });
});

film.delete('/projects/:id', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'delete_project');
  const input = parse(z.object({ confirm: z.string() }), await body(c.req));
  if (input.confirm !== project.title) fail(400, 'Type the project title exactly to confirm deletion.', 'confirm');
  await deleteProjectFiles(c.env, project.id);
  await c.env.DB.prepare('DELETE FROM projects WHERE id = ?').bind(project.id).run();
  await audit(c.env, c.get('user').id, project.id, 'project.delete', 'project', project.id, project.title);
  return c.json({ ok: true });
});

for (const action of ['pause', 'resume'] as const) {
  film.post(`/projects/:id/${action}`, async (c) => {
    const { project } = await projectAccess(c, c.req.param('id'), 'pause');
    await c.env.DB.prepare('UPDATE projects SET paused = ?, updated_at = ? WHERE id = ?').bind(action === 'pause' ? 1 : 0, now(), project.id).run();
    await audit(c.env, c.get('user').id, project.id, `production.${action}`, 'project', project.id);
    await event(c.env, `production_${action}d`, {}, { projectId: project.id });
    await notifyProject(c.env, project.id, action === 'pause' ? 'production_paused' : 'production_resumed', `Production ${action === 'pause' ? 'paused' : 'resumed'}: ${project.title}`, action === 'pause' ? 'Queued scenes wait until production resumes. Running jobs finish their current step.' : 'Queued scenes will start rendering again.', `/projects/${project.id}`);
    return c.json({ ok: true, paused: action === 'pause' });
  });
}

// ======================= Members and invitations =======================

film.get('/projects/:id/members', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'read');
  const { results } = await c.env.DB.prepare('SELECT u.id, u.username, u.display_name, m.role, m.created_at FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.created_at').bind(project.id).all();
  const owner = await c.env.DB.prepare('SELECT id, username, display_name FROM users WHERE id = ?').bind(project.owner_id).first();
  const { results: invites } = await c.env.DB.prepare('SELECT id, role, note, expires_at, accepted_at, created_at FROM invitations WHERE project_id = ? ORDER BY created_at DESC LIMIT 50').bind(project.id).all();
  return c.json({ owner, members: results, invitations: invites });
});

const memberRole = z.enum(ROLES.filter((r) => r !== 'owner') as [Exclude<Role, 'owner'>, ...Exclude<Role, 'owner'>[]]);

film.post('/projects/:id/invitations', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'manage_members');
  const input = parse(z.object({ role: memberRole, note: z.string().trim().max(200).default(''), days: z.number().int().min(1).max(30).default(7) }), await body(c.req));
  const token = randomToken(24);
  const id = newId('inv_');
  await c.env.DB.prepare('INSERT INTO invitations (id, project_id, role, token_hash, note, invited_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, project.id, input.role, await sha256(token), input.note, c.get('user').id, now() + input.days * 86400_000, now()).run();
  await audit(c.env, c.get('user').id, project.id, 'member.invite', 'invitation', id, input.role);
  // The token is shown once; only its hash is stored.
  return c.json({ id, token, link: `/invite/${token}` });
});

film.delete('/invitations/:id', async (c) => {
  const inv = await c.env.DB.prepare('SELECT project_id FROM invitations WHERE id = ?').bind(c.req.param('id')).first<{ project_id: string }>();
  if (!inv) fail(404, 'Invitation not found.', 'not_found');
  await projectAccess(c, inv.project_id, 'manage_members');
  await c.env.DB.prepare('DELETE FROM invitations WHERE id = ? AND accepted_at IS NULL').bind(c.req.param('id')).run();
  return c.json({ ok: true });
});

film.post('/invitations/accept', async (c) => {
  const u = c.get('user');
  const { token } = parse(z.object({ token: z.string().min(10).max(100) }), await body(c.req));
  const inv = await c.env.DB.prepare('SELECT * FROM invitations WHERE token_hash = ?').bind(await sha256(token)).first<{ id: string; project_id: string; role: Role; expires_at: number; accepted_at: number | null }>();
  if (!inv || inv.accepted_at || inv.expires_at < now()) fail(404, 'This invitation is invalid, expired or already used.', 'bad_invite');
  const existing = await roleIn(c.env, inv.project_id, u.id);
  if (!existing) await c.env.DB.prepare('INSERT INTO project_members (project_id, user_id, role, invited_by, created_at) VALUES (?, ?, ?, NULL, ?)').bind(inv.project_id, u.id, inv.role, now()).run();
  await c.env.DB.prepare('UPDATE invitations SET accepted_by = ?, accepted_at = ? WHERE id = ?').bind(u.id, now(), inv.id).run();
  await audit(c.env, u.id, inv.project_id, 'member.join', 'user', u.id, inv.role);
  await notifyProject(c.env, inv.project_id, 'shared_update', 'A collaborator joined', `${u.username} joined as ${inv.role.replace('_', ' ')}.`, `/projects/${inv.project_id}/team`, u.id);
  return c.json({ ok: true, projectId: inv.project_id });
});

film.patch('/projects/:id/members/:userId', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'manage_members');
  const { role } = parse(z.object({ role: memberRole }), await body(c.req));
  const r = await c.env.DB.prepare('UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?').bind(role, project.id, c.req.param('userId')).run();
  if (!r.meta.changes) fail(404, 'Member not found.', 'not_found');
  await audit(c.env, c.get('user').id, project.id, 'member.role', 'user', c.req.param('userId'), role);
  return c.json({ ok: true });
});

film.delete('/projects/:id/members/:userId', async (c) => {
  const u = c.get('user');
  const self = c.req.param('userId') === u.id;
  const { project } = await projectAccess(c, c.req.param('id'), self ? 'read' : 'manage_members');
  await c.env.DB.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').bind(project.id, c.req.param('userId')).run();
  await audit(c.env, u.id, project.id, 'member.remove', 'user', c.req.param('userId'));
  return c.json({ ok: true });
});

// ======================= Episodes and screenplay =======================

async function episodeAccess(c: Parameters<typeof projectAccess>[0], episodeId: string, perm: Permission) {
  const { ep, sp } = await loadEpisode(c.env, episodeId);
  const r = await projectAccess(c, ep.project_id, perm);
  return { ...r, ep, sp: sp! };
}

film.post('/projects/:id/episodes', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'edit_story');
  const input = parse(z.object({ title: z.string().trim().max(120).default(''), synopsis: z.string().trim().max(2000).default(''), isFinale: z.boolean().default(false) }), await body(c.req));
  const max = await c.env.DB.prepare('SELECT MAX(number) AS n FROM episodes WHERE project_id = ?').bind(project.id).first<{ n: number | null }>();
  const number = (max?.n ?? 0) + 1;
  const id = newId('ep_');
  const t = now();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO episodes (id, project_id, number, title, synopsis, is_finale, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, project.id, number, input.title || `Episode ${number}`, input.synopsis, input.isFinale ? 1 : 0, t, t),
    c.env.DB.prepare("INSERT INTO screenplays (id, project_id, episode_id, body, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?)").bind(newId('spl_'), project.id, id, t, t),
  ]);
  return c.json({ id, number });
});

film.patch('/episodes/:id', async (c) => {
  const { ep, project } = await episodeAccess(c, c.req.param('id'), 'edit_story');
  assertUnlocked(ep, 'This episode');
  const input = parse(z.object({ title: z.string().trim().max(120).optional(), synopsis: z.string().trim().max(2000).optional(), isFinale: z.boolean().optional() }), await body(c.req));
  await c.env.DB.prepare('UPDATE episodes SET title = ?, synopsis = ?, is_finale = ?, updated_at = ? WHERE id = ?').bind(input.title ?? ep.title, input.synopsis ?? ep.synopsis, input.isFinale === undefined ? ep.is_finale : input.isFinale ? 1 : 0, now(), ep.id).run();
  await touchProject(c.env, project.id);
  return c.json({ ok: true });
});

film.get('/episodes/:id', async (c) => {
  const { ep, sp, project, role } = await episodeAccess(c, c.req.param('id'), 'read');
  const { results: scenes } = await c.env.DB.prepare('SELECT id, number, heading, status, locked, version, updated_at FROM scenes WHERE episode_id = ? ORDER BY number').bind(ep.id).all();
  const { results: plans } = await c.env.DB.prepare("SELECT scene_id, department, status, locked, source, version FROM scene_plans WHERE scene_id IN (SELECT id FROM scenes WHERE episode_id = ?)").bind(ep.id).all();
  const { results: issues } = await c.env.DB.prepare("SELECT * FROM story_issues WHERE episode_id = ? ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'major' THEN 1 WHEN 'minor' THEN 2 ELSE 3 END, scene_number").bind(ep.id).all();
  return c.json({ episode: ep, project: { id: project.id, title: project.title, format: project.format, paused: project.paused }, role, permissions: permissionsFor(role), screenplay: { ...sp, validation: safeJson(sp.validation, null), story_bible: safeJson(sp.story_bible, {}) }, scenes, plans, issues });
});

film.put('/episodes/:id/screenplay', async (c) => {
  const u = c.get('user');
  const { ep, sp, project } = await episodeAccess(c, c.req.param('id'), 'edit_story');
  assertUnlocked(sp, 'The screenplay');
  const input = parse(z.object({ body: z.string().max(400_000), note: z.string().max(300).default(''), source: z.enum(['user', 'ai']).default('user') }), await body(c.req));
  const r = await saveScreenplayVersion(c.env, { project, ep, sp, body: input.body, userId: u.id, username: u.username, note: input.note || (input.source === 'ai' ? 'AI Writer draft' : 'edited') });
  if (r.unchanged) return c.json({ ok: true, unchanged: true, conflicts: [] });
  return c.json({ ok: true, version: r.version, scenes: r.scenes, characters: r.characters, conflicts: r.conflicts });
});

film.post('/episodes/:id/screenplay/generate', async (c) => {
  const u = c.get('user');
  const { ep, sp, project } = await episodeAccess(c, c.req.param('id'), 'edit_story');
  assertUnlocked(sp, 'The screenplay');
  const limited = await aiFairUse(c.env, u.id);
  if (limited) fail(429, limited, 'rate_limited');
  const input = parse(z.object({ idea: z.string().trim().min(10).max(4000), minutes: z.number().min(1).max(60).default(5) }), await body(c.req));
  const prev = await c.env.DB.prepare('SELECT synopsis FROM episodes WHERE project_id = ? AND number < ? ORDER BY number DESC LIMIT 2').bind(project.id, ep.number).all<{ synopsis: string }>();
  const { rows } = await loadCast(c.env, project.id);
  const castNotes = rows.filter((r) => r.status === 'approved').map((r) => `${r.name} (${safeJson<CharacterIdentity>(r.identity, {} as CharacterIdentity).history?.slice(0, 80) ?? ''})`).join('; ');
  const res = await writeScreenplay(c.env, { title: project.title, idea: input.idea, genre: project.genre, language: project.film_language, format: project.format, episode: ep.number, isFinale: Boolean(ep.is_finale), minutes: input.minutes, previously: prev.results.map((r) => r.synopsis).filter(Boolean).join(' '), castNotes });
  await event(c.env, 'ai_writer', { model: res.model, chars: res.body.length }, { projectId: project.id, userId: u.id });
  // Saved as a new version; the user reviews/edits it, then validates and approves.
  await snapshot(c.env, project.id, 'screenplay', sp.id, sp.version, { body: sp.body, status: sp.status }, u.id, 'before AI draft');
  await c.env.DB.prepare("UPDATE screenplays SET body = ?, status = 'draft', validation = NULL, validated_at = NULL, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?").bind(res.body, u.id, now(), sp.id).run();
  await snapshot(c.env, project.id, 'screenplay', sp.id, sp.version + 1, { body: res.body, status: 'draft', source: 'ai', model: res.model }, u.id, 'AI Writer draft');
  const parsed = parseFountain(res.body);
  const { conflicts } = await syncScenes(c.env, project, ep, parsed, u.id);
  await notifyProject(c.env, project.id, 'screenplay_ready', `Screenplay ready: ${project.title}`, `The AI Writer drafted ${parsed.scenes.length} scenes. Review, validate and approve it.`, `/projects/${project.id}/episodes/${ep.id}`);
  return c.json({ ok: true, body: res.body, model: res.model, notice: res.notice, scenes: parsed.scenes.length, conflicts });
});

film.post('/episodes/:id/screenplay/validate', async (c) => {
  const u = c.get('user');
  const { ep, sp, project } = await episodeAccess(c, c.req.param('id'), 'edit_story');
  const { ai } = parse(z.object({ ai: z.boolean().default(false) }), await body(c.req).catch(() => ({})));
  let extra: StoryReport['issues'] = [];
  let aiNotice: string | null = null;
  if (ai) {
    const limited = aiConfigured(c.env) ? await aiFairUse(c.env, u.id) : null;
    if (!aiConfigured(c.env)) aiNotice = 'AI review skipped: the AI service is not configured. The rules-based check ran.';
    else if (limited) aiNotice = `AI review skipped: ${limited} The rules-based check ran.`;
    else {
      try { extra = await reviewStory(c.env, sp.body); } catch (e) { aiNotice = `AI review failed: ${e instanceof Error ? e.message : 'unknown error'}. The rules-based check ran.`; }
    }
  }
  const report = await validateEpisode(c.env, project, ep, sp, extra);
  await audit(c.env, u.id, project.id, 'story.validate', 'screenplay', sp.id, `${report.issues.length} issues`);
  return c.json({ report, aiNotice });
});

film.patch('/story-issues/:id', async (c) => {
  const iss = await c.env.DB.prepare('SELECT project_id FROM story_issues WHERE id = ?').bind(c.req.param('id')).first<{ project_id: string }>();
  if (!iss) fail(404, 'Issue not found.', 'not_found');
  await projectAccess(c, iss.project_id, 'edit_story');
  const { status } = parse(z.object({ status: z.enum(['open', 'fixed', 'dismissed']) }), await body(c.req));
  await c.env.DB.prepare('UPDATE story_issues SET status = ? WHERE id = ?').bind(status, c.req.param('id')).run();
  await audit(c.env, c.get('user').id, iss.project_id, 'story.issue', 'story_issue', c.req.param('id'), status);
  return c.json({ ok: true });
});

// ======================= Casting and characters =======================

film.post('/projects/:id/casting/run', async (c) => {
  const u = c.get('user');
  const { project } = await projectAccess(c, c.req.param('id'), 'edit_characters');
  const { ai } = parse(z.object({ ai: z.boolean().default(false) }), await body(c.req).catch(() => ({})));
  const { results: sps } = await c.env.DB.prepare('SELECT s.body FROM screenplays s JOIN episodes e ON e.id = s.episode_id WHERE s.project_id = ? ORDER BY e.number').bind(project.id).all<{ body: string }>();
  const full = sps.map((s) => s.body).join('\n\n');
  const parsed = parseFountain(full);
  if (!parsed.characters.length) fail(400, 'No characters found. Write the screenplay first (character cues in UPPER CASE).', 'no_characters');
  const { rows } = await loadCast(c.env, project.id);
  const existing = rows.map((r) => ({ name: r.name, identity: safeJson<CharacterIdentity>(r.identity, {} as CharacterIdentity), locked: Boolean(r.locked), status: r.status }));
  const res = proposeCast(parsed, existing, { language: project.film_language, era: project.era });
  let aiNotice: string | null = null;
  let enriched: Record<string, Partial<CharacterIdentity>> = {};
  if (ai && res.proposals.length) {
    const limited = aiConfigured(c.env) ? await aiFairUse(c.env, u.id) : null;
    if (!aiConfigured(c.env)) aiNotice = 'AI casting skipped: AI service not configured. Rules-based proposals were created.';
    else if (limited) aiNotice = `AI casting skipped: ${limited} Rules-based proposals were created.`;
    else try { enriched = await enrichCast(c.env, full, res.proposals.map((p) => p.name), project.era); } catch (e) { aiNotice = `AI casting failed: ${e instanceof Error ? e.message : 'error'}. Rules-based proposals were created.`; }
  }
  const t = now();
  let n = rows.length;
  const stmts: D1PreparedStatement[] = [];
  for (const p of res.proposals) {
    const id = newId('chr_');
    const code = `CHR-${String(++n).padStart(3, '0')}`;
    const identity = { ...p.identity, ...(enriched[p.name] ?? {}) };
    stmts.push(c.env.DB.prepare("INSERT INTO characters (id, project_id, code, name, identity, status, locked, version, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'proposed', 0, 1, ?, ?, ?)").bind(id, project.id, code, p.name, JSON.stringify(identity), enriched[p.name] ? 'ai' : 'rules', t, t));
    stmts.push(c.env.DB.prepare("INSERT INTO costumes (id, character_id, project_id, name, data, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'proposed', ?, ?)").bind(newId('cos_'), id, project.id, p.costume.name, JSON.stringify(p.costume), t, t));
  }
  if (stmts.length) await c.env.DB.batch(stmts);
  await event(c.env, 'casting_run', { proposed: res.proposals.length, reused: res.reused.length, conflicts: res.conflicts.length }, { projectId: project.id, userId: u.id });
  if (res.proposals.length) await notifyProject(c.env, project.id, 'characters_generated', `Characters ready for casting approval: ${project.title}`, `${res.proposals.length} new character(s) proposed.`, `/projects/${project.id}/cast`);
  return c.json({ proposed: res.proposals.map((p) => ({ name: p.name, reason: p.reason })), reused: res.reused, conflicts: res.conflicts, aiNotice });
});

film.get('/projects/:id/characters', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'read');
  const { rows, costumes } = await loadCast(c.env, project.id);
  return c.json({ characters: rows.map((r) => ({ ...r, identity: safeJson(r.identity, {}), costumes: costumes.filter((x) => x.character_id === r.id).map((x) => ({ ...x, data: safeJson(x.data, {}) })) })) });
});

async function characterAccess(c: Parameters<typeof projectAccess>[0], id: string, perm: Permission) {
  const ch = await c.env.DB.prepare('SELECT * FROM characters WHERE id = ?').bind(id).first<CharacterRow>();
  if (!ch) fail(404, 'Character not found.', 'not_found');
  const r = await projectAccess(c, ch.project_id, perm);
  return { ...r, ch };
}

const identityPatch = z.object({
  displayName: z.string().max(80), roleType: z.enum(['lead', 'supporting', 'minor', 'background']), gender: z.enum(['female', 'male', 'nonbinary', 'unspecified']),
  ageAppearance: z.string().max(20), heightCm: z.number().min(50).max(250), body: z.string().max(80), skinTone: z.string().regex(/^#[0-9a-fA-F]{6}$/), skinDescription: z.string().max(200),
  hairColor: z.string().regex(/^#[0-9a-fA-F]{6}$/), hairstyle: z.string().max(80), faceDescription: z.string().max(600), visualTraits: z.array(z.string().max(80)).max(12),
  accessories: z.array(z.string().max(80)).max(12), personality: z.array(z.string().max(60)).max(10), emotionalTraits: z.array(z.string().max(80)).max(10), history: z.string().max(3000),
  storyStatus: z.string().max(40), relationships: z.array(z.object({ with: z.string().max(60), kind: z.string().max(60), description: z.string().max(200).optional() })).max(30),
  voice: z.object({ engine: z.string().max(30), voice: z.string().max(60), language: LANG, pitch: z.number().min(-1).max(1), rate: z.number().min(0.5).max(1.6), timbre: z.string().max(40), cloned: z.boolean().optional(), consentId: z.string().max(40).optional() }),
  acting: z.object({ expressiveness: z.number().min(0).max(1), gestureRate: z.number().min(0).max(3), stillness: z.number().min(0).max(1), blinkRate: z.number().min(2).max(40), signatureGestures: z.array(z.string().max(80)).max(6), nervousTics: z.array(z.string().max(80)).max(6), speechPace: z.number().min(80).max(240) }),
  defaultCostume: z.string().max(80), variations: z.array(z.string().max(80)).max(12),
}).partial();

film.patch('/characters/:id', async (c) => {
  const u = c.get('user');
  const raw = parse(identityPatch, await body(c.req));
  const voiceOnly = Object.keys(raw).every((k) => k === 'voice');
  const { ch, project, role } = await characterAccess(c, c.req.param('id'), voiceOnly ? 'edit_voices' : 'edit_characters');
  if (raw.voice && !can(role, 'edit_voices')) fail(403, 'Your role cannot change voice casting.', 'forbidden');
  assertUnlocked(ch, `${ch.name}`);
  const cur = safeJson<CharacterIdentity>(ch.identity, {} as CharacterIdentity);
  const next = { ...cur, ...raw, voice: raw.voice ? { ...cur.voice, ...raw.voice } : cur.voice, acting: raw.acting ? { ...cur.acting, ...raw.acting } : cur.acting } as CharacterIdentity;
  if (next.voice?.cloned) {
    // Voice cloning requires an active consent record from the person whose voice is cloned.
    const consent = next.voice.consentId ? await c.env.DB.prepare("SELECT id FROM consents WHERE id = ? AND kind = 'voice_clone' AND revoked_at IS NULL").bind(next.voice.consentId).first() : null;
    if (!consent) fail(400, 'A cloned voice needs a voice-cloning consent record (Legal > Consents) from the person whose voice it is.', 'consent_required');
  }
  await snapshot(c.env, project.id, 'character', ch.id, ch.version, { identity: cur, status: ch.status, name: ch.name }, u.id, 'before edit');
  // Never silently replace an approved design: an edit returns it to "proposed" for re-approval.
  const status = ch.status === 'approved' ? 'proposed' : ch.status;
  await c.env.DB.prepare("UPDATE characters SET identity = ?, status = ?, source = 'user', version = version + 1, updated_at = ? WHERE id = ?").bind(JSON.stringify(next), status, now(), ch.id).run();
  await snapshot(c.env, project.id, 'character', ch.id, ch.version + 1, { identity: next, status, name: ch.name }, u.id, 'edited');
  await audit(c.env, u.id, project.id, 'character.edit', 'character', ch.id, Object.keys(raw).join(','));
  return c.json({ ok: true, status, reapprovalNeeded: ch.status === 'approved' });
});

film.get('/characters/:id/sheet.svg', async (c) => {
  const { ch } = await characterAccess(c, c.req.param('id'), 'read');
  const cos = await c.env.DB.prepare("SELECT name, data FROM costumes WHERE character_id = ? AND status != 'rejected' ORDER BY created_at LIMIT 1").bind(ch.id).first<{ name: string; data: string }>();
  const svg = referenceSheet(ch.name, ch.code, safeJson<CharacterIdentity>(ch.identity, {} as CharacterIdentity), cos ? { ...safeJson<Costume>(cos.data, {} as Costume), name: cos.name } : undefined);
  return new Response(svg, { headers: { 'content-type': 'image/svg+xml', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'cache-control': 'no-store' } });
});

/** Upload an approved facial reference image. A real person's likeness requires a likeness consent. */
film.post('/characters/:id/reference', async (c) => {
  const u = c.get('user');
  const { ch, project } = await characterAccess(c, c.req.param('id'), 'edit_characters');
  assertUnlocked(ch, ch.name);
  const form = await c.req.formData().catch(() => null);
  const file = form?.get('file');
  if (!file || typeof file === 'string') fail(400, 'No image uploaded.', 'no_file');
  const f = file as File;
  if (f.size > 1_700_000) fail(413, 'Reference images must be under 1.7 MB.', 'too_large');
  const buf = await f.arrayBuffer();
  const mime = sniffImage(buf);
  if (!mime) fail(415, 'Only JPG, PNG or WebP images are accepted (checked by file content, not name).', 'bad_type');
  const realPerson = form?.get('realPerson') === 'true';
  if (realPerson) {
    const consentId = String(form?.get('consentId') ?? '');
    const ok = consentId && (await c.env.DB.prepare("SELECT id FROM consents WHERE id = ? AND user_id = ? AND kind = 'likeness' AND revoked_at IS NULL").bind(consentId, u.id).first());
    if (!ok) fail(400, "Using a real person's likeness requires a likeness authorization (Legal > Consents).", 'consent_required');
  }
  const key = `p/${project.id}/ref/${newId()}`;
  await putFile(c.env, key, u.id, buf, mime);
  const cur = safeJson<CharacterIdentity>(ch.identity, {} as CharacterIdentity);
  await snapshot(c.env, project.id, 'character', ch.id, ch.version, { identity: cur, status: ch.status, name: ch.name }, u.id, 'before reference change');
  await c.env.DB.prepare("UPDATE characters SET identity = ?, status = CASE WHEN status = 'approved' THEN 'proposed' ELSE status END, version = version + 1, updated_at = ? WHERE id = ?").bind(JSON.stringify({ ...cur, faceReference: key }), now(), ch.id).run();
  await audit(c.env, u.id, project.id, 'character.reference', 'character', ch.id, realPerson ? 'real person (consented)' : 'designed');
  return c.json({ ok: true, key });
});

film.get('/assets', async (c) => {
  const key = c.req.query('key') ?? '';
  const m = /^p\/(prj_[a-f0-9]+)\//.exec(key);
  if (!m) fail(404, 'Not found.', 'not_found');
  await projectAccess(c, m[1], 'read');
  const f = await getProjectFile(c.env, key);
  if (!f) fail(404, 'File not found in storage.', 'not_found');
  return new Response(f.data, { headers: { 'content-type': f.mime, 'content-length': String(f.size), 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff', 'content-disposition': c.req.query('download') ? `attachment; filename="${key.split('/').pop()}"` : 'inline' } });
});

film.post('/characters/:id/costumes', async (c) => {
  const { ch, project } = await characterAccess(c, c.req.param('id'), 'edit_characters');
  const input = parse(costumeSchema, await body(c.req));
  const id = newId('cos_');
  await c.env.DB.prepare("INSERT INTO costumes (id, character_id, project_id, name, data, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'proposed', ?, ?)").bind(id, ch.id, project.id, input.name, JSON.stringify(input), now(), now()).run();
  return c.json({ id });
});

const costumeSchema = z.object({
  name: z.string().trim().min(1).max(80), top: z.string().max(120).default(''), bottom: z.string().max(120).default(''), footwear: z.string().max(80).default(''),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#556677'), secondaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#cccccc'),
  accessories: z.array(z.string().max(80)).max(12).default([]), era: z.string().max(80).default(''), notes: z.string().max(500).default(''),
});

film.patch('/costumes/:id', async (c) => {
  const cos = await c.env.DB.prepare('SELECT * FROM costumes WHERE id = ?').bind(c.req.param('id')).first<CostumeRow>();
  if (!cos) fail(404, 'Costume not found.', 'not_found');
  await projectAccess(c, cos.project_id, 'edit_characters');
  assertUnlocked(cos, 'This costume');
  const input = parsePatch(costumeSchema.partial(), await body(c.req));
  const next = { ...safeJson<Record<string, unknown>>(cos.data, {}), ...input };
  await snapshot(c.env, cos.project_id, 'costume', cos.id, cos.version, { data: safeJson(cos.data, {}), name: cos.name, status: cos.status }, c.get('user').id, 'before edit');
  await c.env.DB.prepare("UPDATE costumes SET name = ?, data = ?, status = CASE WHEN status = 'approved' THEN 'proposed' ELSE status END, version = version + 1, updated_at = ? WHERE id = ?").bind(input.name ?? cos.name, JSON.stringify(next), now(), cos.id).run();
  return c.json({ ok: true });
});

// ======================= Locations =======================

film.get('/projects/:id/locations', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'read');
  const { results } = await c.env.DB.prepare('SELECT * FROM locations WHERE project_id = ? ORDER BY name').bind(project.id).all<{ data: string }>();
  return c.json({ locations: results.map((r) => ({ ...r, data: safeJson(r.data, {}) })) });
});

film.patch('/locations/:id', async (c) => {
  const loc = await c.env.DB.prepare('SELECT * FROM locations WHERE id = ?').bind(c.req.param('id')).first<{ id: string; project_id: string; data: string; locked: number; version: number; status: string; name: string }>();
  if (!loc) fail(404, 'Location not found.', 'not_found');
  await projectAccess(c, loc.project_id, 'edit_design');
  assertUnlocked(loc, 'This location');
  const input = parse(z.object({ description: z.string().max(1000), palette: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(6), setDressing: z.array(z.string().max(80)).max(30), standingProps: z.array(z.string().max(80)).max(30), kind: z.enum(['room', 'building', 'exterior', 'vehicle', 'other']), interior: z.boolean() }).partial(), await body(c.req));
  await snapshot(c.env, loc.project_id, 'location', loc.id, loc.version, { data: safeJson(loc.data, {}), status: loc.status, name: loc.name }, c.get('user').id, 'before edit');
  await c.env.DB.prepare("UPDATE locations SET data = ?, status = CASE WHEN status = 'approved' THEN 'proposed' ELSE status END, version = version + 1, updated_at = ? WHERE id = ?").bind(JSON.stringify({ ...safeJson(loc.data, {}), ...input }), now(), loc.id).run();
  return c.json({ ok: true });
});

// ======================= Pre-production =======================

film.post('/episodes/:id/preproduce', async (c) => {
  const u = c.get('user');
  const { ep, project } = await episodeAccess(c, c.req.param('id'), 'preproduce');
  const input = parse(z.object({ scenes: z.array(z.number().int().positive()).max(500).optional(), regenerate: z.boolean().default(false), departments: z.array(z.enum(DEPARTMENTS as [string, ...string[]])).optional() }), await body(c.req).catch(() => ({})));
  const res = await preproduceEpisode(c.env, project, ep as EpisodeRow, u.id, input);
  await audit(c.env, u.id, project.id, 'preproduce', 'episode', ep.id, `${Object.keys(res.written).length} scenes`);
  return c.json(res);
});

film.get('/scenes/:id', async (c) => {
  const { scene, project, role } = await sceneAccess(c, c.req.param('id'), 'read');
  const plans = await getPlans(c.env, scene.id);
  const { results: renders } = await c.env.DB.prepare('SELECT id, kind, asset_key, worker_path, bytes, meta, created_at FROM renders WHERE scene_id = ? ORDER BY created_at DESC LIMIT 20').bind(scene.id).all<{ meta: string }>();
  const qc = await c.env.DB.prepare('SELECT * FROM qc_reports WHERE scene_id = ? ORDER BY created_at DESC LIMIT 1').bind(scene.id).first<{ checks: string }>();
  const { results: jobs } = await c.env.DB.prepare('SELECT id, kind, status, progress, message, attempts, created_at, finished_at FROM jobs WHERE scene_id = ? ORDER BY created_at DESC LIMIT 10').bind(scene.id).all();
  const { cast } = await loadCast(c.env, project.id);
  const parsed = safeJson<ParsedScene>(scene.data, {} as ParsedScene);
  return c.json({
    scene: { ...scene, data: parsed }, role, permissions: permissionsFor(role), project: { id: project.id, title: project.title, paused: project.paused, settings: safeJson(project.settings, {}) },
    plans: Object.fromEntries(Object.entries(plans).map(([k, v]) => [k, { status: v.status, locked: v.locked, source: v.source, version: v.version, updated_at: v.updated_at, data: v.parsed }])),
    renders: renders.map((r) => ({ ...r, meta: safeJson(r.meta, {}) })), qc: qc ? { ...qc, checks: safeJson(qc.checks, null) } : null, jobs,
    cast: Object.fromEntries(parsed.characters?.map((n) => [n, cast[n]?.identity ?? null]) ?? []),
  });
});

const PLAN_EDIT_PERM: Record<string, Permission> = { breakdown: 'preproduce', design: 'edit_design', costume: 'edit_characters', performance: 'preproduce', camera: 'preproduce', sound: 'edit_voices', storyboard: 'preproduce', edit: 'edit_cut' };

film.put('/scenes/:id/plans/:dept', async (c) => {
  const dept = c.req.param('dept');
  if (!PLAN_EDIT_PERM[dept]) fail(404, 'Unknown department.', 'not_found');
  const { scene, project } = await sceneAccess(c, c.req.param('id'), PLAN_EDIT_PERM[dept]);
  assertUnlocked(scene, `Scene ${scene.number}`);
  const input = parse(z.object({ data: z.record(z.string(), z.unknown()) }), await body(c.req));
  if (JSON.stringify(input.data).length > 900_000) fail(413, 'Plan is too large.', 'too_large');
  const r = await writePlan(c.env, project.id, scene.id, dept, input.data, 'user', c.get('user').id, true);
  if (r === 'kept_locked') fail(423, 'This plan is locked. Unlock it first to edit it.', 'locked');
  await approvalRow(c, project.id, `plan:${dept}`, scene.id, 0, 'edit', '');
  return c.json({ ok: true });
});

film.post('/scenes/:id/plans/:dept/regenerate', async (c) => {
  const dept = c.req.param('dept');
  if (!PLAN_EDIT_PERM[dept]) fail(404, 'Unknown department.', 'not_found');
  const { scene, project } = await sceneAccess(c, c.req.param('id'), PLAN_EDIT_PERM[dept]);
  assertUnlocked(scene, `Scene ${scene.number}`);
  const ep = await c.env.DB.prepare('SELECT * FROM episodes WHERE id = ?').bind(scene.episode_id).first<EpisodeRow>();
  // Downstream departments depend on upstream ones; regenerating camera also refreshes storyboard and edit.
  const chain: Record<string, string[]> = { performance: ['performance', 'camera', 'storyboard', 'sound', 'edit'], camera: ['camera', 'storyboard', 'edit'], design: ['design', 'storyboard'], costume: ['costume', 'storyboard'], sound: ['sound'], storyboard: ['storyboard'], edit: ['edit'], breakdown: ['breakdown'] };
  const res = await preproduceEpisode(c.env, project, ep!, c.get('user').id, { scenes: [scene.number], regenerate: true, departments: chain[dept] });
  await approvalRow(c, project.id, `plan:${dept}`, scene.id, 0, 'regenerate', '');
  return c.json({ ok: true, written: res.written[scene.number] ?? {} });
});

film.get('/episodes/:id/schedule', async (c) => {
  const { ep } = await episodeAccess(c, c.req.param('id'), 'read');
  const { results } = await c.env.DB.prepare('SELECT number, data, status FROM scenes WHERE episode_id = ? ORDER BY number').bind(ep.id).all<{ number: number; data: string; status: string }>();
  const scenes = results.map((r) => { const d = safeJson<ParsedScene>(r.data, {} as ParsedScene); return { number: r.number, location: d.location ?? '', characters: d.characters ?? [], status: r.status }; });
  const s = schedule(scenes);
  const done = scenes.filter((x) => ['qc_done', 'approved', 'locked'].includes(x.status)).length;
  const counts: Record<string, number> = {};
  for (const x of scenes) counts[x.status] = (counts[x.status] ?? 0) + 1;
  return c.json({ ...s, progress: scenes.length ? done / scenes.length : 0, counts, total: scenes.length });
});

film.get('/projects/:id/continuity', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'read');
  return c.json(await projectContinuity(c.env, project.id));
});

// ======================= Approvals, locks, versions =======================

async function approvalRow(c: Parameters<typeof projectAccess>[0], projectId: string, kind: string, id: string, version: number, decision: string, note: string) {
  const u = c.get('user');
  await c.env.DB.prepare('INSERT INTO approvals (id, project_id, entity_kind, entity_id, version, decision, actor_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(newId('apr_'), projectId, kind, id, version, decision, u.id, note.slice(0, 500), now()).run();
  await audit(c.env, u.id, projectId, `approval.${decision}`, kind, id, note);
  await event(c.env, 'approval', { kind, decision }, { projectId, userId: u.id });
}

const approvalInput = z.object({
  kind: z.enum(['screenplay', 'episode', 'character', 'costume', 'voice', 'location', 'plan', 'scene', 'film']),
  id: z.string().min(3).max(60),
  department: z.string().max(20).optional(),
  decision: z.enum(['approve', 'reject', 'lock', 'unlock', 'restore']),
  version: z.number().int().positive().optional(),
  note: z.string().max(500).default(''),
});

film.post('/approvals', async (c) => {
  const input = parse(approvalInput, await body(c.req));
  const db = c.env.DB;
  const t = now();
  let table: string;
  let key = 'id';
  let projectId: string;
  let row: Record<string, unknown> | null;
  let permKey: string = input.kind;
  const where: string[] = [];
  const binds: unknown[] = [];

  if (input.kind === 'plan') {
    if (!input.department || !PLAN_EDIT_PERM[input.department]) fail(400, 'department is required for plan approvals.', 'validation');
    row = await db.prepare('SELECT * FROM scene_plans WHERE scene_id = ? AND department = ?').bind(input.id, input.department).first();
    if (!row) fail(404, 'Plan not found.', 'not_found');
    table = 'scene_plans'; projectId = row.project_id as string; permKey = `plan:${input.department}`;
    where.push('scene_id = ?', 'department = ?'); binds.push(input.id, input.department);
  } else if (input.kind === 'screenplay') {
    row = await db.prepare('SELECT * FROM screenplays WHERE episode_id = ?').bind(input.id).first();
    if (!row) fail(404, 'Screenplay not found.', 'not_found');
    table = 'screenplays'; projectId = row.project_id as string; where.push('id = ?'); binds.push(row.id);
  } else if (input.kind === 'film') {
    row = await db.prepare('SELECT * FROM projects WHERE id = ?').bind(input.id).first();
    if (!row) fail(404, 'Project not found.', 'not_found');
    table = 'projects'; projectId = input.id; where.push('id = ?'); binds.push(input.id);
  } else {
    table = { episode: 'episodes', character: 'characters', voice: 'characters', costume: 'costumes', location: 'locations', scene: 'scenes' }[input.kind]!;
    row = await db.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`).bind(input.id).first();
    if (!row) fail(404, 'Not found.', 'not_found');
    projectId = row.project_id as string; where.push('id = ?'); binds.push(input.id);
  }
  const { role } = await projectAccess(c, projectId, APPROVAL_PERMISSION[permKey] ?? 'preproduce');
  void role;
  const W = where.join(' AND ');
  const version = Number(row.version ?? 0);

  switch (input.decision) {
    case 'approve': {
      if (input.kind === 'film') {
        const { results } = await db.prepare("SELECT number, status FROM scenes WHERE project_id = ? AND status NOT IN ('approved', 'locked')").bind(projectId).all<{ number: number; status: string }>();
        if (results.length) fail(409, `Approve every scene first. Not yet approved: ${results.map((r) => r.number).join(', ')}.`, 'scenes_pending');
        await db.prepare("UPDATE projects SET status = 'complete', updated_at = ? WHERE id = ?").bind(t, projectId).run();
        await notifyProject(c.env, projectId, 'film_ready', 'Final film approved', 'The final film was approved and can be exported.', `/projects/${projectId}/export`);
        break;
      }
      if (input.kind === 'scene') {
        const st = row.status as SceneState;
        if (!canTransition(st, 'approved')) fail(409, `A scene can be approved after it is rendered and checked (current state: ${st.replace('_', ' ')}).`, 'bad_state');
        await db.prepare(`UPDATE scenes SET status = 'approved', updated_at = ? WHERE ${W}`).bind(t, ...binds).run();
        await maybeEpisodeComplete(c.env, row as unknown as SceneRow);
        break;
      }
      if (input.kind === 'screenplay') {
        const v = safeJson<StoryReport | null>(row.validation as string, null);
        if (!v) fail(409, 'Run the story validation check before approving the screenplay.', 'not_validated');
        const crit = await db.prepare("SELECT COUNT(*) AS n FROM story_issues WHERE episode_id = ? AND status = 'open' AND severity = 'critical'").bind(row.episode_id).first<{ n: number }>();
        if (crit?.n) fail(409, 'Fix or dismiss critical story issues before approving.', 'story_blocked');
      }
      await db.prepare(`UPDATE ${table} SET status = 'approved', updated_at = ? WHERE ${W}`).bind(t, ...binds).run();
      if (input.kind === 'plan' && input.department === 'storyboard') {
        await db.prepare("UPDATE scenes SET status = 'storyboard_approved', updated_at = ? WHERE id = ? AND status = 'preproduced'").bind(t, input.id).run();
      }
      break;
    }
    case 'reject':
      if (row.locked) fail(423, 'Unlock it before rejecting.', 'locked');
      if (table! === 'projects' || table! === 'scenes') {
        if (table! === 'scenes') await db.prepare(`UPDATE scenes SET status = 'preproduced', updated_at = ? WHERE ${W}`).bind(t, ...binds).run();
      } else await db.prepare(`UPDATE ${table!} SET status = 'rejected', updated_at = ? WHERE ${W}`).bind(t, ...binds).run();
      break;
    case 'lock':
      if (table! === 'projects') fail(400, 'Lock individual items, not the whole project.', 'validation');
      if (table! !== 'scenes' && table! !== 'episodes' && row.status !== 'approved') fail(409, 'Approve it before locking.', 'not_approved');
      if (table! === 'scenes' && !['approved', 'locked'].includes(row.status as string)) fail(409, 'Approve the scene before locking.', 'not_approved');
      await db.prepare(`UPDATE ${table!} SET locked = 1, updated_at = ? WHERE ${W}`).bind(t, ...binds).run();
      if (table! === 'scenes') await db.prepare("UPDATE scenes SET status = 'locked' WHERE id = ?").bind(input.id).run();
      break;
    case 'unlock':
      await db.prepare(`UPDATE ${table!} SET locked = 0, updated_at = ? WHERE ${W}`).bind(t, ...binds).run();
      if (table! === 'scenes') await db.prepare("UPDATE scenes SET status = 'approved' WHERE id = ? AND status = 'locked'").bind(input.id).run();
      break;
    case 'restore': {
      if (!input.version) fail(400, 'version is required to restore.', 'validation');
      if (row.locked) fail(423, 'Unlock it before restoring an older version.', 'locked');
      const kindKey = input.kind === 'plan' ? `plan:${input.department}` : input.kind === 'voice' ? 'character' : input.kind;
      const entityId = input.kind === 'screenplay' ? (row.id as string) : input.id;
      const v = await db.prepare('SELECT data FROM entity_versions WHERE entity_kind = ? AND entity_id = ? AND version = ? ORDER BY created_at DESC LIMIT 1').bind(kindKey, entityId, input.version).first<{ data: string }>();
      if (!v) fail(404, `Version ${input.version} not found.`, 'not_found');
      const data = safeJson<Record<string, unknown>>(v.data, {});
      if (input.kind === 'plan') {
        await writePlan(c.env, projectId, input.id, input.department!, data.data, 'user', c.get('user').id, true);
      } else {
        const spec = VERSIONED[kindKey];
        if (!spec) fail(400, 'This item has no version history.', 'validation');
        await snapshot(c.env, projectId, kindKey, entityId, version, Object.fromEntries(spec.dataCols.map((col) => [col, safeJson(row![col] as string, row![col])])), c.get('user').id, `before restore of v${input.version}`);
        const sets: string[] = [];
        const vals: unknown[] = [];
        for (const col of spec.dataCols) {
          const src = col === 'identity' ? data.identity : col === 'data' ? data.data : data[col];
          if (src === undefined) continue;
          sets.push(`${col} = ?`);
          vals.push(typeof src === 'string' ? src : JSON.stringify(src));
        }
        if (kindKey === 'screenplay') sets.push('validation = NULL', 'validated_at = NULL');
        if (!sets.length) fail(400, 'Nothing to restore in that version.', 'validation');
        await db.prepare(`UPDATE ${spec.table} SET ${sets.join(', ')}, version = version + 1, updated_at = ? WHERE id = ?`).bind(...vals, t, entityId).run();
        if (kindKey === 'screenplay') {
          const ep = await db.prepare('SELECT * FROM episodes WHERE id = ?').bind(row.episode_id).first<EpisodeRow>();
          const proj = await db.prepare('SELECT * FROM projects WHERE id = ?').bind(projectId).first<ProjectRow>();
          await syncScenes(c.env, proj!, ep!, parseFountain(String(data.body ?? '')), c.get('user').id);
        }
      }
      break;
    }
  }
  await approvalRow(c, projectId, input.kind === 'plan' ? `plan:${input.department}` : input.kind, input.id, version, input.decision, input.note);
  if (input.decision === 'approve' && ['character', 'voice'].includes(input.kind)) {
    // Approving a character also approves its pending costumes.
    await db.prepare("UPDATE costumes SET status = 'approved' WHERE character_id = ? AND status = 'proposed'").bind(input.id).run();
  }
  await touchProject(c.env, projectId);
  return c.json({ ok: true });
});

async function maybeEpisodeComplete(env: AppEnv['Bindings'], scene: SceneRow) {
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM scenes WHERE episode_id = ? AND status NOT IN ('approved', 'locked') AND id != ?").bind(scene.episode_id, scene.id).first<{ n: number }>();
  if ((left?.n ?? 1) === 0) {
    const ep = await env.DB.prepare('SELECT number FROM episodes WHERE id = ?').bind(scene.episode_id).first<{ number: number }>();
    await env.DB.prepare("UPDATE episodes SET status = 'complete', updated_at = ? WHERE id = ?").bind(now(), scene.episode_id).run();
    await event(env, 'episode_completed', { episode: ep?.number }, { projectId: scene.project_id });
    await notifyProject(env, scene.project_id, 'episode_completed', `Episode ${ep?.number} completed`, 'Every scene in the episode is approved. It is ready for final review and export.', `/projects/${scene.project_id}`);
  }
}

film.get('/versions/:kind/:id', async (c) => {
  const kind = c.req.param('kind');
  const { results } = await c.env.DB.prepare('SELECT id, project_id, entity_kind, entity_id, version, author_id, note, created_at, length(data) AS size FROM entity_versions WHERE entity_kind = ? AND entity_id = ? ORDER BY version DESC, created_at DESC LIMIT 100').bind(kind, c.req.param('id')).all<{ project_id: string }>();
  if (!results.length) return c.json({ versions: [] });
  await projectAccess(c, results[0].project_id, 'read');
  return c.json({ versions: results });
});

film.get('/versions/:kind/:id/:version', async (c) => {
  const v = await c.env.DB.prepare('SELECT * FROM entity_versions WHERE entity_kind = ? AND entity_id = ? AND version = ? ORDER BY created_at DESC LIMIT 1').bind(c.req.param('kind'), c.req.param('id'), Number(c.req.param('version'))).first<{ project_id: string; data: string }>();
  if (!v) fail(404, 'Version not found.', 'not_found');
  await projectAccess(c, v.project_id, 'read');
  return c.json({ ...v, data: safeJson(v.data, null) });
});

film.get('/projects/:id/approvals', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'read');
  const { results } = await c.env.DB.prepare('SELECT a.*, u.username FROM approvals a LEFT JOIN users u ON u.id = a.actor_id WHERE a.project_id = ? ORDER BY a.created_at DESC LIMIT 200').bind(project.id).all();
  return c.json({ approvals: results });
});

// ======================= Rendering, jobs, QC =======================

async function queueRender(c: Parameters<typeof projectAccess>[0], project: ProjectRow, scene: SceneRow) {
  const pkg = await scenePackage(c.env, scene.id);
  if (!pkg) fail(409, `Scene ${scene.number} has no pre-production pack yet.`, 'no_package');
  const sceneMs = pkg.pkg.performance?.durationMs ?? pkg.pkg.breakdown?.estDurationMs ?? 0;
  if (sceneMs > FAIR_USE.maxSceneSeconds * 1000)
    fail(409, `Scene ${scene.number} runs about ${Math.round(sceneMs / 60000)} minutes, over the ${FAIR_USE.maxSceneSeconds / 60}-minute fair-use limit per scene. Split it into shorter scenes in the screenplay.`, 'scene_too_long');
  const plans = await getPlans(c.env, scene.id);
  if (plans.storyboard?.status !== 'approved') fail(409, `Approve the storyboard for scene ${scene.number} before generating video.`, 'storyboard_not_approved');
  if (project.paused) fail(409, 'Production is paused. Resume it to queue renders.', 'paused');
  const active = await c.env.DB.prepare("SELECT id FROM jobs WHERE scene_id = ? AND kind = 'render_scene' AND status IN ('queued', 'leased')").bind(scene.id).first();
  if (active) fail(409, `Scene ${scene.number} is already rendering.`, 'already_queued');
  const settings = safeJson<{ renderer?: string }>(project.settings, {});
  if (settings.renderer === 'video' && !(await videoRendererOnline(c.env)))
    fail(409, 'No connected render worker can generate AI video yet, so this scene would wait forever. Switch the renderer to "Animatic" in Project settings, or connect a GPU worker with a video model.', 'video_unavailable');
  if (settings.renderer === 'storybook') {
    if (!imagesConfigured(c.env)) fail(409, 'The 3D storybook look needs AI pictures, and no picture service (Cloudflare Workers AI or NVIDIA) is set up on the server. Switch the renderer to "Animatic" in Project settings.', 'images_unavailable');
    if (!(await workerOnlineWith(c.env, 'storybook'))) fail(409, 'No connected render worker can make the 3D storybook look yet. Update the render worker to the latest version and start it, or switch the renderer to "Animatic" in Project settings.', 'storybook_unavailable');
  }
  const requires = settings.renderer === 'video' ? ['video:i2v', 'mix'] : settings.renderer === 'storybook' ? ['storybook', 'mix'] : ['animatic', 'mix'];
  const id = newId('job_');
  await c.env.DB.prepare("INSERT INTO jobs (id, project_id, scene_id, kind, payload, requires, status, priority, max_attempts, created_by, created_at) VALUES (?, ?, ?, 'render_scene', ?, ?, 'queued', 0, 3, ?, ?)")
    .bind(id, project.id, scene.id, JSON.stringify({ sceneNumber: scene.number }), JSON.stringify(requires), c.get('user').id, now()).run();
  await c.env.DB.prepare("UPDATE scenes SET status = 'queued', updated_at = ? WHERE id = ?").bind(now(), scene.id).run();
  await event(c.env, 'render_queued', { scene: scene.number, renderer: settings.renderer ?? 'animatic' }, { projectId: project.id, sceneId: scene.id, userId: c.get('user').id });
  return id;
}

/** True when a worker seen in the last 2 minutes advertises this capability. */
async function workerOnlineWith(env: AppEnv['Bindings'], cap: 'storybook') {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM workers WHERE status != \'disabled\' AND last_seen_at > ? AND capabilities LIKE ?').bind(now() - 2 * 60_000, `%"${cap}"%`).first<{ n: number }>();
  return (row?.n ?? 0) > 0;
}

/** True when a worker seen in the last 2 minutes reports a real AI video runner (not just a GPU). */
async function videoRendererOnline(env: AppEnv['Bindings']) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM workers WHERE status != 'disabled' AND last_seen_at > ? AND capabilities LIKE '%\"video:i2v\"%'").bind(now() - 2 * 60_000).first<{ n: number }>();
  return (row?.n ?? 0) > 0;
}

async function renderQuota(c: Parameters<typeof projectAccess>[0], n: number) {
  const used = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE created_by = ? AND kind = 'render_scene' AND created_at > ?").bind(c.get('user').id, now() - 86400_000).first<{ n: number }>();
  if ((used?.n ?? 0) + n > FAIR_USE.rendersPerDay) fail(429, `Fair-use limit: ${FAIR_USE.rendersPerDay} scene renders per day (used ${used?.n ?? 0}). This keeps the free service fair for everyone.`, 'quota');
}

film.post('/scenes/:id/render', async (c) => {
  const { scene, project } = await sceneAccess(c, c.req.param('id'), 'render');
  if (scene.locked) fail(423, 'This scene is locked. Unlock it to render a new version.', 'locked');
  await renderQuota(c, 1);
  const jobId = await queueRender(c, project, scene);
  return c.json({ jobId });
});

film.post('/episodes/:id/render', async (c) => {
  const { ep, project } = await episodeAccess(c, c.req.param('id'), 'render');
  const { results } = await c.env.DB.prepare("SELECT * FROM scenes WHERE episode_id = ? AND status = 'storyboard_approved' AND locked = 0 ORDER BY number").bind(ep.id).all<SceneRow>();
  if (!results.length) fail(409, 'No scenes are ready: approve storyboards first.', 'nothing_ready');
  await renderQuota(c, results.length);
  const jobs: string[] = [];
  for (const s of results) jobs.push(await queueRender(c, project, s));
  return c.json({ jobs });
});

film.get('/projects/:id/jobs', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'read');
  const { results } = await c.env.DB.prepare('SELECT j.id, j.scene_id, j.kind, j.status, j.progress, j.message, j.attempts, j.max_attempts, j.created_at, j.started_at, j.finished_at, s.number AS scene_number FROM jobs j LEFT JOIN scenes s ON s.id = j.scene_id WHERE j.project_id = ? ORDER BY j.created_at DESC LIMIT 100').bind(project.id).all();
  return c.json({ jobs: results, paused: Boolean(project.paused) });
});

film.post('/jobs/:id/:action{cancel|retry}', async (c) => {
  const job = await c.env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(c.req.param('id')).first<{ id: string; project_id: string; scene_id: string | null; status: string }>();
  if (!job) fail(404, 'Job not found.', 'not_found');
  await projectAccess(c, job.project_id, 'render');
  if (c.req.param('action') === 'cancel') {
    if (!['queued', 'leased'].includes(job.status)) fail(409, 'Only queued or running jobs can be cancelled.', 'bad_state');
    await c.env.DB.prepare("UPDATE jobs SET status = 'cancelled', finished_at = ?, message = 'Cancelled by user' WHERE id = ?").bind(now(), job.id).run();
    if (job.scene_id) await c.env.DB.prepare("UPDATE scenes SET status = 'storyboard_approved' WHERE id = ? AND status IN ('queued', 'rendering')").bind(job.scene_id).run();
  } else {
    if (!['failed', 'cancelled'].includes(job.status)) fail(409, 'Only failed or cancelled jobs can be retried.', 'bad_state');
    await c.env.DB.prepare("UPDATE jobs SET status = 'queued', attempts = 0, run_after = 0, message = 'Retry requested', lease_owner = NULL, finished_at = NULL WHERE id = ?").bind(job.id).run();
    if (job.scene_id) await c.env.DB.prepare("UPDATE scenes SET status = 'queued' WHERE id = ?").bind(job.scene_id).run();
  }
  await audit(c.env, c.get('user').id, job.project_id, `job.${c.req.param('action')}`, 'job', job.id);
  return c.json({ ok: true });
});

film.post('/scenes/:id/qc', async (c) => {
  const { scene, project } = await sceneAccess(c, c.req.param('id'), 'qc');
  const r = await c.env.DB.prepare("SELECT id, meta FROM renders WHERE scene_id = ? AND kind IN ('scene_animatic', 'scene_video') ORDER BY created_at DESC LIMIT 1").bind(scene.id).first<{ id: string; meta: string }>();
  const report = await qcScene(c.env, project, scene, r?.id ?? null, r ? safeJson<{ measurements?: RenderMeasurements }>(r.meta, {}).measurements ?? null : null);
  return c.json({ report });
});

film.get('/scenes/:id/qc', async (c) => {
  const { scene } = await sceneAccess(c, c.req.param('id'), 'read');
  const { results } = await c.env.DB.prepare('SELECT * FROM qc_reports WHERE scene_id = ? ORDER BY created_at DESC LIMIT 10').bind(scene.id).all<{ checks: string }>();
  return c.json({ reports: results.map((r) => ({ ...r, checks: safeJson(r.checks, null) })) });
});

// ======================= Exports and production assets =======================

const exportInput = z.object({
  scope: z.enum(['scene', 'episode', 'film', 'trailer', 'poster', 'thumbnail', 'title_card', 'credits']),
  scopeId: z.string().max(60).optional(),
  platform: z.string().max(40).optional(),
  format: z.enum(['mp4', 'mkv', 'webm']).default('mp4'),
  aspect: z.string().max(10).default('16:9'),
  resolution: z.enum(['480p', '720p', '1080p', '1440p', '2160p']).default('1080p'),
  fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]).default(24),
  audioTracks: z.array(LANG).max(4).optional(),
  subtitles: z.array(LANG).max(4).optional(),
  burnSubtitles: z.boolean().default(false),
  stems: z.boolean().default(true),
  credits: z.object({ opening: z.boolean().default(true), closing: z.boolean().default(true), extra: z.array(z.object({ role: z.string().max(60), name: z.string().max(80) })).max(100).default([]) }).default({ opening: true, closing: true, extra: [] }),
});

film.post('/projects/:id/exports', async (c) => {
  const u = c.get('user');
  const { project } = await projectAccess(c, c.req.param('id'), 'export');
  const raw = await body(c.req);
  const preset = PLATFORM_PRESETS[(raw as { platform?: string })?.platform ?? ''] ?? {};
  const input = parse(exportInput, { ...preset, ...(raw as object) });
  try { frameSize(input.aspect, input.resolution); } catch (e) { fail(400, (e as Error).message, 'validation'); }
  const used = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE created_by = ? AND kind = 'export' AND created_at > ?").bind(u.id, now() - 86400_000).first<{ n: number }>();
  if ((used?.n ?? 0) >= FAIR_USE.exportsPerDay) fail(429, `Fair-use limit: ${FAIR_USE.exportsPerDay} exports per day.`, 'quota');
  // Which scenes go into this export.
  let sceneIds: string[] = [];
  if (input.scope === 'scene') {
    const s = await c.env.DB.prepare('SELECT id FROM scenes WHERE id = ? AND project_id = ?').bind(input.scopeId ?? '', project.id).first<{ id: string }>();
    if (!s) fail(404, 'Scene not found in this project.', 'not_found');
    sceneIds = [s.id];
  } else {
    const q = input.scope === 'episode' ? 'SELECT s.id FROM scenes s WHERE s.episode_id = ? AND s.project_id = ? ORDER BY s.number' : 'SELECT s.id FROM scenes s JOIN episodes e ON e.id = s.episode_id WHERE s.project_id = ? ORDER BY e.number, s.number';
    const { results } = input.scope === 'episode' ? await c.env.DB.prepare(q).bind(input.scopeId ?? '', project.id).all<{ id: string }>() : await c.env.DB.prepare(q).bind(project.id).all<{ id: string }>();
    sceneIds = results.map((r) => r.id);
  }
  const { results: rendered } = sceneIds.length ? await c.env.DB.prepare(`SELECT DISTINCT scene_id FROM renders WHERE kind IN ('scene_animatic', 'scene_video') AND scene_id IN (${sceneIds.map(() => '?').join(',')})`).bind(...sceneIds).all<{ scene_id: string }>() : { results: [] };
  const missing = sceneIds.length - rendered.length;
  if (!['poster', 'thumbnail', 'title_card'].includes(input.scope) && (sceneIds.length === 0 || missing > 0)) fail(409, sceneIds.length === 0 ? 'There are no scenes to export.' : `${missing} scene(s) have not been rendered yet.`, 'not_rendered');
  const settings = { ...input, audioTracks: input.audioTracks ?? [project.film_language, ...(project.secondary_language ? [project.secondary_language] : [])], subtitles: input.subtitles ?? [project.film_language, ...(project.secondary_language ? [project.secondary_language] : [])], sceneIds, frame: frameSize(input.aspect, input.resolution) };
  const jobId = newId('job_');
  const exportId = newId('exp_');
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO jobs (id, project_id, kind, payload, requires, status, max_attempts, created_by, created_at) VALUES (?, ?, 'export', ?, ?, 'queued', 3, ?, ?)").bind(jobId, project.id, JSON.stringify({ exportId, settings }), JSON.stringify(['export']), u.id, now()),
    c.env.DB.prepare("INSERT INTO exports (id, project_id, scope, scope_id, settings, job_id, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)").bind(exportId, project.id, input.scope, input.scopeId ?? null, JSON.stringify(settings), jobId, u.id, now()),
  ]);
  await event(c.env, 'export_queued', { scope: input.scope, format: input.format, aspect: input.aspect, resolution: input.resolution, fps: input.fps }, { projectId: project.id, userId: u.id });
  return c.json({ exportId, jobId, settings });
});

film.get('/projects/:id/exports', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'read');
  const { results } = await c.env.DB.prepare('SELECT e.*, j.status AS job_status, j.progress, j.message FROM exports e LEFT JOIN jobs j ON j.id = e.job_id WHERE e.project_id = ? ORDER BY e.created_at DESC LIMIT 50').bind(project.id).all<{ settings: string }>();
  const { results: renders } = await c.env.DB.prepare("SELECT id, kind, asset_key, worker_path, bytes, meta, job_id, created_at FROM renders WHERE project_id = ? AND kind NOT IN ('scene_animatic', 'scene_video') ORDER BY created_at DESC LIMIT 200").bind(project.id).all<{ meta: string }>();
  return c.json({ exports: results.map((r) => ({ ...r, settings: safeJson(r.settings, {}) })), renders: renders.map((r) => ({ ...r, meta: safeJson(r.meta, {}) })), presets: PLATFORM_PRESETS });
});

film.get('/renders/:id/download', async (c) => {
  const r = await c.env.DB.prepare('SELECT * FROM renders WHERE id = ?').bind(c.req.param('id')).first<{ project_id: string; asset_key: string | null; worker_path: string | null; worker_id: string | null; kind: string; meta: string }>();
  if (!r) fail(404, 'Render not found.', 'not_found');
  await projectAccess(c, r.project_id, 'read');
  if (!r.asset_key) {
    const w = r.worker_id ? await c.env.DB.prepare('SELECT name FROM workers WHERE id = ?').bind(r.worker_id).first<{ name: string }>() : null;
    fail(409, `This file is too large for the app's free storage, so it was kept on the render worker "${w?.name ?? 'unknown'}" at: ${r.worker_path}. Connect R2 storage to download it here.`, 'on_worker');
  }
  const f = await getProjectFile(c.env, r.asset_key);
  if (!f) fail(404, 'File missing from storage.', 'not_found');
  const ext = r.asset_key.split('.').pop();
  return new Response(f.data, { headers: { 'content-type': f.mime, 'content-length': String(f.size), 'content-disposition': `attachment; filename="${r.kind}-${c.req.param('id')}.${ext}"`, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' } });
});

// ======================= Comments, production notes =======================

film.get('/projects/:id/comments', async (c) => {
  const { project } = await projectAccess(c, c.req.param('id'), 'read');
  const kind = c.req.query('kind');
  const id = c.req.query('entityId');
  const q = kind && id
    ? c.env.DB.prepare('SELECT c.*, u.username, u.display_name FROM comments c JOIN users u ON u.id = c.author_id WHERE c.project_id = ? AND c.entity_kind = ? AND c.entity_id = ? ORDER BY c.created_at').bind(project.id, kind, id)
    : c.env.DB.prepare('SELECT c.*, u.username, u.display_name FROM comments c JOIN users u ON u.id = c.author_id WHERE c.project_id = ? ORDER BY c.created_at DESC LIMIT 200').bind(project.id);
  const { results } = await q.all();
  return c.json({ comments: results });
});

film.post('/projects/:id/comments', async (c) => {
  const u = c.get('user');
  const { project } = await projectAccess(c, c.req.param('id'), 'comment');
  const input = parse(z.object({ entityKind: z.string().max(30), entityId: z.string().max(60), body: z.string().trim().min(1).max(4000), kind: z.enum(['comment', 'production_note']).default('comment') }), await body(c.req));
  const rl = await rateLimit(c.env, `comment:${u.id}`, 60, 3600_000);
  if (!rl.ok) fail(429, 'Too many comments in a short time. Please wait.', 'rate_limited');
  const id = newId('cmt_');
  await c.env.DB.prepare('INSERT INTO comments (id, project_id, entity_kind, entity_id, author_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, project.id, input.entityKind, input.entityId, u.id, input.kind, input.body, now()).run();
  await notifyProject(c.env, project.id, 'shared_update', `New ${input.kind === 'production_note' ? 'production note' : 'comment'} on ${project.title}`, input.body.slice(0, 200), `/projects/${project.id}`, u.id);
  return c.json({ id });
});

film.patch('/comments/:id', async (c) => {
  const cm = await c.env.DB.prepare('SELECT project_id, author_id FROM comments WHERE id = ?').bind(c.req.param('id')).first<{ project_id: string; author_id: string }>();
  if (!cm) fail(404, 'Comment not found.', 'not_found');
  await projectAccess(c, cm.project_id, 'comment');
  const { resolved } = parse(z.object({ resolved: z.boolean() }), await body(c.req));
  await c.env.DB.prepare('UPDATE comments SET resolved = ? WHERE id = ?').bind(resolved ? 1 : 0, c.req.param('id')).run();
  return c.json({ ok: true });
});

// ======================= Notifications =======================

film.get('/notifications', async (c) => {
  const u = c.get('user');
  const { results } = await c.env.DB.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100').bind(u.id).all();
  const unread = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').bind(u.id).first<{ n: number }>();
  return c.json({ notifications: results, unread: unread?.n ?? 0 });
});

film.post('/notifications/read', async (c) => {
  const u = c.get('user');
  const input = parse(z.object({ ids: z.array(z.string().max(40)).max(200).optional(), all: z.boolean().optional() }), await body(c.req));
  if (input.all) await c.env.DB.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').bind(now(), u.id).run();
  else if (input.ids?.length) await c.env.DB.prepare(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND id IN (${input.ids.map(() => '?').join(',')})`).bind(now(), u.id, ...input.ids).run();
  return c.json({ ok: true });
});

export type { PlanRow };
