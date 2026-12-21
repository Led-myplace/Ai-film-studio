/**
 * Data access for the shared production data model: membership + role checks, versioned writes
 * that respect locks, approvals, audit trail, notifications and production events.
 * Every project-scoped route goes through projectAccess(), which returns 404 to non-members
 * so private projects are not discoverable.
 */
import type { Context } from 'hono';
import type { AppEnv, Env } from '../env';
import { rateLimit } from '../auth';
import { fail, newId, now, safeJson } from '../util';
import { can, FAIR_USE, type Permission, type Role } from './policy';

export interface ProjectRow {
  id: string; owner_id: string; title: string; logline: string; genre: string; format: 'film' | 'series'; film_language: string;
  secondary_language: string | null; era: string; commercial: number; visibility: string; status: string; paused: number; settings: string;
  created_at: number; updated_at: number;
}

/**
 * Counts one AI (LLM) call against the user's hourly fair-use limit. Every AI call goes through
 * this, so the limit shown to users is the limit that is enforced. Returns null when allowed,
 * otherwise a message saying when the user can try again.
 */
export async function aiFairUse(env: Env, userId: string): Promise<string | null> {
  const rl = await rateLimit(env, `ai:${userId}`, FAIR_USE.aiCallsPerHour, 3600_000);
  return rl.ok ? null : `AI fair-use limit reached (${FAIR_USE.aiCallsPerHour} calls per hour). Try again in ${Math.max(1, Math.ceil(rl.retryAfter / 60))} minutes.`;
}

export async function roleIn(env: Env, projectId: string, userId: string): Promise<{ project: ProjectRow; role: Role } | null> {
  const p = await env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(projectId).first<ProjectRow>();
  if (!p) return null;
  if (p.owner_id === userId) return { project: p, role: 'owner' };
  const m = await env.DB.prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?').bind(projectId, userId).first<{ role: Role }>();
  return m ? { project: p, role: m.role } : null;
}

/** Loads the project and checks the caller's permission. Non-members get 404, members without the permission get 403. */
export async function projectAccess(c: Context<AppEnv>, projectId: string, perm: Permission) {
  const u = c.get('user');
  const r = await roleIn(c.env, projectId, u.id);
  if (!r) fail(404, 'Project not found.', 'not_found');
  if (!can(r.role, perm)) fail(403, `Your role (${r.role.replace('_', ' ')}) cannot do this.`, 'forbidden');
  return r;
}

export async function sceneAccess(c: Context<AppEnv>, sceneId: string, perm: Permission) {
  const s = await c.env.DB.prepare('SELECT * FROM scenes WHERE id = ?').bind(sceneId).first<SceneRow>();
  if (!s) fail(404, 'Scene not found.', 'not_found');
  const r = await projectAccess(c, s.project_id, perm);
  return { ...r, scene: s };
}

export interface SceneRow { id: string; project_id: string; episode_id: string; number: number; heading: string; location_id: string | null; data: string; status: string; locked: number; version: number; created_at: number; updated_at: number }

// ---------------- Versioning ----------------

export const VERSIONED: Record<string, { table: string; key: string; dataCols: string[] }> = {
  screenplay: { table: 'screenplays', key: 'id', dataCols: ['body', 'story_bible', 'status'] },
  character: { table: 'characters', key: 'id', dataCols: ['identity', 'status', 'name'] },
  costume: { table: 'costumes', key: 'id', dataCols: ['data', 'status', 'name'] },
  location: { table: 'locations', key: 'id', dataCols: ['data', 'status', 'name'] },
  scene: { table: 'scenes', key: 'id', dataCols: ['data', 'status', 'heading'] },
  episode: { table: 'episodes', key: 'id', dataCols: ['title', 'synopsis', 'status'] },
};

export async function snapshot(env: Env, projectId: string, kind: string, id: string, version: number, data: unknown, authorId: string | null, note = '') {
  await env.DB.prepare('INSERT INTO entity_versions (id, project_id, entity_kind, entity_id, version, data, author_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(newId('ver_'), projectId, kind, id, version, JSON.stringify(data), authorId, note.slice(0, 500), now())
    .run();
}

/** Rejects writes to locked entities. Locks are enforced here, not only in the UI. */
export function assertUnlocked(row: { locked?: number } | null | undefined, what: string) {
  if (row?.locked) fail(423, `${what} is locked. Unlock it first to change it.`, 'locked');
}

// ---------------- Scene plans (department outputs) ----------------

export interface PlanRow { scene_id: string; department: string; project_id: string; data: string; source: string; status: string; locked: number; version: number; updated_by: string | null; created_at: number; updated_at: number }

/**
 * Writes a department plan as a new version. Locked plans are never overwritten (returns false).
 * Approved plans are only replaced when force is set (explicit regenerate / edit).
 */
export async function writePlan(env: Env, projectId: string, sceneId: string, department: string, data: unknown, source: string, userId: string | null, force = false): Promise<'written' | 'kept_locked' | 'kept_approved'> {
  const cur = await env.DB.prepare('SELECT * FROM scene_plans WHERE scene_id = ? AND department = ?').bind(sceneId, department).first<PlanRow>();
  if (cur?.locked) return 'kept_locked';
  if (cur?.status === 'approved' && !force) return 'kept_approved';
  const t = now();
  const version = (cur?.version ?? 0) + 1;
  const json = JSON.stringify(data);
  if (cur && cur.data === json) return 'written';
  await env.DB.prepare(
    `INSERT INTO scene_plans (scene_id, department, project_id, data, source, status, locked, version, updated_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'proposed', 0, ?, ?, ?, ?)
     ON CONFLICT(scene_id, department) DO UPDATE SET data = excluded.data, source = excluded.source, status = 'proposed', version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  ).bind(sceneId, department, projectId, json, source, version, userId, t, t).run();
  await snapshot(env, projectId, `plan:${department}`, sceneId, version, { data, source }, userId, source === 'user' ? 'edited' : 'generated');
  return 'written';
}

export async function getPlans(env: Env, sceneId: string): Promise<Record<string, PlanRow & { parsed: unknown }>> {
  const { results } = await env.DB.prepare('SELECT * FROM scene_plans WHERE scene_id = ?').bind(sceneId).all<PlanRow>();
  const out: Record<string, PlanRow & { parsed: unknown }> = {};
  for (const r of results) out[r.department] = { ...r, parsed: safeJson(r.data, null) };
  return out;
}

// ---------------- Audit, events, notifications ----------------

export async function audit(env: Env, actorId: string | null, projectId: string | null, action: string, targetKind = '', targetId = '', detail = '') {
  await env.DB.prepare('INSERT INTO audit_log (id, actor_id, project_id, action, target_kind, target_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(newId('aud_'), actorId, projectId, action, targetKind, targetId, detail.slice(0, 1000), now())
    .run();
}

export async function event(env: Env, kind: string, data: Record<string, unknown> = {}, ids: { projectId?: string | null; sceneId?: string | null; userId?: string | null } = {}) {
  await env.DB.prepare('INSERT INTO production_events (id, project_id, scene_id, user_id, kind, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(newId('evt_'), ids.projectId ?? null, ids.sceneId ?? null, ids.userId ?? null, kind, JSON.stringify(data), now())
    .run();
}

/** Notifies every member of a project (owner included), optionally skipping the actor. */
export async function notifyProject(env: Env, projectId: string, kind: string, title: string, body: string, link: string, skipUserId?: string) {
  const { results } = await env.DB.prepare(
    `SELECT owner_id AS user_id FROM projects WHERE id = ?1 UNION SELECT user_id FROM project_members WHERE project_id = ?1`,
  ).bind(projectId).all<{ user_id: string }>();
  const t = now();
  const stmts = results
    .filter((r) => r.user_id !== skipUserId)
    .map((r) => env.DB.prepare('INSERT INTO notifications (id, user_id, project_id, kind, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(newId('ntf_'), r.user_id, projectId, kind, title.slice(0, 200), body.slice(0, 1000), link, t));
  if (stmts.length) await env.DB.batch(stmts);
}

export async function touchProject(env: Env, projectId: string) {
  await env.DB.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').bind(now(), projectId).run();
}
