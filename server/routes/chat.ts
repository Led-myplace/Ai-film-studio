/**
 * Chat workspace API: one conversation per project with the film assistant.
 * The assistant's reply streams to the browser (Server-Sent Events) as the model writes it; plans
 * and plan edits are validated before anything is saved, and edits are proposals the person applies.
 * Uses the existing NVIDIA integration (same key, models and fallback) and the existing project roles.
 */
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { streamSSE, type SSEStreamingApi } from 'hono/streaming';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { aiConfigured, chatStream, extractJson } from '../nvidia';
import { imagesConfigured } from '../images';
import { body, fail, newId, now, parse, safeJson } from '../util';
import { aiFairUse, audit, event, projectAccess, snapshot, touchProject, type ProjectRow } from '../film/repo';
import { assistantMessages, describeChanges, parsePlan, planToFountain, readAction, replySplitter, type FilmPlan, type PlanChanges } from '../film/planner';
import { saveScreenplayVersion, type EpisodeRow, type ScreenplayRow } from '../film/service';

export const chat = new Hono<AppEnv>();

type Ctx = Context<AppEnv>;

interface MessageRow {
  id: string; conversation_id: string; project_id: string; author_id: string | null; role: 'user' | 'assistant'; content: string;
  status: string; action: string; proposal: string | null; plan_version: number | null; reply_to: string | null; superseded: number;
  model: string | null; error: string | null; created_at: number; updated_at: number;
}
interface PlanRow { id: string; project_id: string; data: string; version: number; status: string; locked: number; created_by: string; updated_by: string | null; created_at: number; updated_at: number }
interface Proposal { plan: FilmPlan; summary: string; changes: PlanChanges; basedOn: number }

/** A pending answer older than this was cut off (closed tab, timeout) and is shown as stopped. */
const STALE_PENDING_MS = 3 * 60_000;

const toClient = (m: MessageRow) => ({
  id: m.id, role: m.role, content: m.content, status: m.status, action: m.action,
  proposal: m.proposal ? safeJson<Proposal | null>(m.proposal, null) : null,
  planVersion: m.plan_version, replyTo: m.reply_to, model: m.model, error: m.error, authorId: m.author_id, createdAt: m.created_at,
});
const planToClient = (p: PlanRow | null) => (p ? { id: p.id, version: p.version, status: p.status, locked: Boolean(p.locked), updatedAt: p.updated_at, data: safeJson<FilmPlan | null>(p.data, null) } : null);

async function getPlan(c: Ctx, projectId: string) {
  return c.env.DB.prepare('SELECT * FROM film_plans WHERE project_id = ?').bind(projectId).first<PlanRow>();
}

async function conversationFor(c: Ctx, projectId: string, userId: string) {
  const cur = await c.env.DB.prepare('SELECT id FROM conversations WHERE project_id = ?').bind(projectId).first<{ id: string }>();
  if (cur) return cur.id;
  const id = newId('cnv_');
  await c.env.DB.prepare('INSERT INTO conversations (id, project_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id) DO NOTHING').bind(id, projectId, userId, now(), now()).run();
  const row = await c.env.DB.prepare('SELECT id FROM conversations WHERE project_id = ?').bind(projectId).first<{ id: string }>();
  return row!.id;
}

async function activeMessages(c: Ctx, conversationId: string) {
  await c.env.DB.prepare("UPDATE chat_messages SET status = 'stopped', updated_at = ? WHERE conversation_id = ? AND status = 'pending' AND updated_at < ?")
    .bind(now(), conversationId, now() - STALE_PENDING_MS).run();
  const { results } = await c.env.DB.prepare('SELECT * FROM chat_messages WHERE conversation_id = ? AND superseded = 0 ORDER BY created_at, rowid').bind(conversationId).all<MessageRow>();
  return results;
}

function errorInfo(e: unknown): { message: string; code: string; status: number } {
  if (e instanceof HTTPException) {
    const r = e.getResponse();
    return { message: e.message || 'The AI request failed.', code: r.headers.get('x-code') ?? 'error', status: r.status };
  }
  return { message: 'Something went wrong while the assistant was answering. Please retry.', code: 'server_error', status: 500 };
}

async function errorFromException(e: unknown) {
  if (e instanceof HTTPException) {
    const r = e.getResponse();
    const j = (await r.clone().json().catch(() => null)) as { error?: string; code?: string } | null;
    return { message: j?.error ?? errorInfo(e).message, code: j?.code ?? 'error', status: r.status };
  }
  console.error('chat turn failed', e);
  return errorInfo(e);
}

const send = (stream: SSEStreamingApi, ev: string, data: unknown) => stream.writeSSE({ event: ev, data: JSON.stringify(data) });

/**
 * Runs one assistant turn for `userMsg` and streams it. Saves the answer as it ends, also when the
 * person stops it (status "stopped", partial text kept) or the model fails (status "error").
 */
async function assistantTurn(c: Ctx, stream: SSEStreamingApi, project: ProjectRow, conversationId: string, userMsg: MessageRow) {
  const u = c.get('user');
  const plan = await getPlan(c, project.id);
  const current = plan ? parsePlan(safeJson(plan.data, null)) : null;
  const id = newId('msg_');
  const t = now();
  await c.env.DB.prepare("INSERT INTO chat_messages (id, conversation_id, project_id, author_id, role, content, status, action, plan_version, reply_to, created_at, updated_at) VALUES (?, ?, ?, NULL, 'assistant', '', 'pending', 'none', ?, ?, ?, ?)")
    .bind(id, conversationId, project.id, plan?.version ?? null, userMsg.id, t, t).run();
  await send(stream, 'start', { userMessage: toClient(userMsg), assistantId: id });

  let visible = '';
  const abort = new AbortController();
  stream.onAbort(() => abort.abort());
  const finishRow = async (fields: Partial<Pick<MessageRow, 'content' | 'status' | 'action' | 'proposal' | 'plan_version' | 'model' | 'error'>>) => {
    const row = { content: visible, status: 'complete', action: 'none', proposal: null, plan_version: plan?.version ?? null, model: null, error: null, ...fields };
    await c.env.DB.prepare('UPDATE chat_messages SET content = ?, status = ?, action = ?, proposal = ?, plan_version = ?, model = ?, error = ?, updated_at = ? WHERE id = ?')
      .bind(row.content, row.status, row.action, row.proposal, row.plan_version, row.model, row.error, now(), id).run();
    await c.env.DB.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').bind(now(), conversationId).run();
    return (await c.env.DB.prepare('SELECT * FROM chat_messages WHERE id = ?').bind(id).first<MessageRow>())!;
  };

  try {
    if (!aiConfigured(c.env)) fail(503, 'The AI assistant is not available: the AI service is not configured (NVIDIA_API_KEY). Your message was saved.', 'ai_not_configured');
    const limited = await aiFairUse(c.env, u.id);
    if (limited) fail(429, limited, 'rate_limited');
    const history = (await activeMessages(c, conversationId))
      .filter((m) => m.id !== id && m.created_at <= userMsg.created_at && (m.role === 'user' || m.status === 'complete') && m.content)
      .map((m) => ({ role: m.role, content: m.content }));
    const split = replySplitter();
    // Saves the partial answer about once a second. When the row is no longer pending, the person
    // pressed Stop (POST /messages/:id/stop): the model call is cancelled.
    let lastSave = Date.now();
    const checkpoint = async () => {
      lastSave = Date.now();
      const r = await c.env.DB.prepare("UPDATE chat_messages SET content = ?, updated_at = ? WHERE id = ? AND status = 'pending'").bind(visible, now(), id).run();
      if (!r.meta.changes) abort.abort();
    };
    const res = await chatStream(c.env, assistantMessages({ plan: current, project: { title: project.title, genre: project.genre, language: project.film_language }, history }), { maxTokens: 6000, temperature: 0.5, signal: abort.signal }, async (delta) => {
      const out = split.push(delta);
      if (out) { visible += out; await send(stream, 'delta', { text: out }); }
      if (Date.now() - lastSave > 1000) await checkpoint();
    });
    await checkpoint();
    if (abort.signal.aborted) fail(499, 'Generation stopped.', 'stopped');
    const { tail, reply, actionText } = split.finish();
    if (tail) { visible += tail; await send(stream, 'delta', { text: tail }); }
    visible = reply;
    const read = readAction(actionText, current, extractJson);
    await event(c.env, 'chat_turn', { model: res.model, ok: read.ok, action: read.ok ? read.action.action : 'invalid' }, { projectId: project.id, userId: u.id });
    let saved: MessageRow;
    let newPlan: PlanRow | null = plan;
    if (!read.ok) {
      saved = await finishRow({ model: res.model, error: `${read.reason} Nothing was changed. Press Regenerate to try again.` });
    } else if (read.action.action === 'create_plan') {
      const pid = newId('fpl_');
      const ins = await c.env.DB.prepare('INSERT INTO film_plans (id, project_id, data, version, status, locked, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, 1, \'draft\', 0, ?, ?, ?, ?) ON CONFLICT(project_id) DO NOTHING')
        .bind(pid, project.id, JSON.stringify(read.action.plan), u.id, u.id, now(), now()).run();
      if (!ins.meta.changes) {
        saved = await finishRow({ model: res.model, error: 'A film plan was created meanwhile (another tab or a collaborator). Nothing was overwritten. Press Regenerate to work from the current plan.' });
      } else {
        await snapshot(c.env, project.id, 'film_plan', pid, 1, read.action.plan, u.id, 'created by the film assistant');
        await touchProject(c.env, project.id);
        newPlan = await getPlan(c, project.id);
        saved = await finishRow({ model: res.model, action: 'plan_created', plan_version: 1, content: visible || `Here is a plan for "${read.action.plan.title}".` });
      }
    } else if (read.action.action === 'edit_plan') {
      const { changes } = read.action;
      const nothing = !changes.film.length && !changes.scenesChanged.length && !changes.scenesAdded.length && !changes.scenesRemoved.length;
      if (nothing) saved = await finishRow({ model: res.model, content: visible || 'That would not change the plan.' });
      else {
        const proposal: Proposal = { plan: read.action.plan, summary: read.action.summary || describeChanges(changes), changes, basedOn: plan!.version };
        saved = await finishRow({ model: res.model, action: 'edit_proposed', proposal: JSON.stringify(proposal) });
      }
    } else if (read.action.action === 'question') {
      saved = await finishRow({ model: res.model, action: 'question', content: visible || read.action.question });
    } else {
      saved = await finishRow({ model: res.model });
    }
    await send(stream, 'done', { message: toClient(saved), plan: planToClient(newPlan), notice: res.notice ?? null });
  } catch (e) {
    const err = abort.signal.aborted ? { message: 'Stopped.', code: 'stopped', status: 499 } : await errorFromException(e);
    const saved = await finishRow({ status: err.code === 'stopped' ? 'stopped' : 'error', error: err.code === 'stopped' ? null : err.message });
    if (!abort.signal.aborted) await send(stream, 'error', { error: err.message, code: err.code, message: toClient(saved) }).catch(() => {});
  }
}

chat.post('/messages/:id/stop', async (c) => {
  const { m } = await messageAccess(c, c.req.param('id'));
  if (m.role !== 'assistant') fail(409, 'Only an assistant answer can be stopped.', 'bad_target');
  await c.env.DB.prepare("UPDATE chat_messages SET status = 'stopped', updated_at = ? WHERE id = ? AND status = 'pending'").bind(now(), m.id).run();
  return c.json({ ok: true });
});

async function ensureNotBusy(c: Ctx, conversationId: string) {
  const busy = await c.env.DB.prepare("SELECT id FROM chat_messages WHERE conversation_id = ? AND status = 'pending' AND superseded = 0 AND updated_at > ?")
    .bind(conversationId, now() - STALE_PENDING_MS).first();
  if (busy) fail(409, 'The assistant is still answering your last message. Wait for it, or press Stop.', 'busy');
}

// ---------------- Routes ----------------

chat.get('/projects/:id', async (c) => {
  const { project, role } = await projectAccess(c, c.req.param('id'), 'read');
  const conv = await c.env.DB.prepare('SELECT id FROM conversations WHERE project_id = ?').bind(project.id).first<{ id: string }>();
  const messages = conv ? await activeMessages(c, conv.id) : [];
  const plan = await getPlan(c, project.id);
  const canEdit = ['owner', 'director', 'screenwriter'].includes(role);
  return c.json({ messages: messages.map(toClient), plan: planToClient(plan), canEdit, aiConfigured: aiConfigured(c.env) });
});

const messageInput = z.object({ content: z.string().trim().min(1).max(4000), editOf: z.string().max(40).optional() });

chat.post('/projects/:id/messages', async (c) => {
  const u = c.get('user');
  const { project } = await projectAccess(c, c.req.param('id'), 'edit_story');
  const input = parse(messageInput, await body(c.req));
  const conversationId = await conversationFor(c, project.id, u.id);
  await ensureNotBusy(c, conversationId);
  if (input.editOf) {
    // Editing an earlier prompt: that prompt and everything after it are replaced (kept in the database, hidden).
    const old = await c.env.DB.prepare("SELECT * FROM chat_messages WHERE id = ? AND conversation_id = ? AND role = 'user' AND superseded = 0").bind(input.editOf, conversationId).first<MessageRow>();
    if (!old) fail(404, 'That message cannot be edited (it was not found or was already replaced).', 'not_found');
    await c.env.DB.prepare('UPDATE chat_messages SET superseded = 1, updated_at = ? WHERE conversation_id = ? AND superseded = 0 AND (created_at > ? OR id = ?)').bind(now(), conversationId, old.created_at, old.id).run();
  }
  const id = newId('msg_');
  const t = now();
  await c.env.DB.prepare("INSERT INTO chat_messages (id, conversation_id, project_id, author_id, role, content, status, action, created_at, updated_at) VALUES (?, ?, ?, ?, 'user', ?, 'complete', 'none', ?, ?)")
    .bind(id, conversationId, project.id, u.id, input.content, t, t).run();
  const userMsg = (await c.env.DB.prepare('SELECT * FROM chat_messages WHERE id = ?').bind(id).first<MessageRow>())!;
  return streamSSE(c, (stream) => assistantTurn(c, stream, project, conversationId, userMsg));
});

async function messageAccess(c: Ctx, id: string) {
  const m = await c.env.DB.prepare('SELECT * FROM chat_messages WHERE id = ?').bind(id).first<MessageRow>();
  if (!m) fail(404, 'Message not found.', 'not_found');
  const { project } = await projectAccess(c, m.project_id, 'edit_story');
  return { m, project };
}

chat.post('/messages/:id/regenerate', async (c) => {
  const { m, project } = await messageAccess(c, c.req.param('id'));
  if (m.role !== 'assistant' || m.superseded) fail(409, 'Only the latest version of an assistant answer can be regenerated.', 'bad_target');
  if (m.status === 'pending' && m.updated_at > now() - STALE_PENDING_MS) fail(409, 'This answer is still being written.', 'busy');
  const userMsg = m.reply_to ? await c.env.DB.prepare('SELECT * FROM chat_messages WHERE id = ? AND superseded = 0').bind(m.reply_to).first<MessageRow>() : null;
  if (!userMsg) fail(409, 'The prompt for this answer was replaced, so it cannot be regenerated.', 'bad_target');
  await ensureNotBusy(c, m.conversation_id);
  // The old answer and anything after it are replaced. A plan edit that was already applied stays applied.
  await c.env.DB.prepare('UPDATE chat_messages SET superseded = 1, updated_at = ? WHERE conversation_id = ? AND superseded = 0 AND (created_at > ? OR id = ?)').bind(now(), m.conversation_id, m.created_at, m.id).run();
  return streamSSE(c, (stream) => assistantTurn(c, stream, project, m.conversation_id, userMsg));
});

chat.post('/messages/:id/:decision{apply|reject}', async (c) => {
  const u = c.get('user');
  const { m, project } = await messageAccess(c, c.req.param('id'));
  if (m.action !== 'edit_proposed' || !m.proposal || m.superseded) fail(409, 'There is no open change proposal on this message.', 'bad_target');
  const proposal = safeJson<Proposal | null>(m.proposal, null);
  if (!proposal) fail(409, 'This proposal could not be read.', 'bad_target');
  if (c.req.param('decision') === 'reject') {
    await c.env.DB.prepare("UPDATE chat_messages SET action = 'edit_rejected', updated_at = ? WHERE id = ?").bind(now(), m.id).run();
    return c.json({ ok: true });
  }
  const plan = await getPlan(c, project.id);
  if (!plan) fail(409, 'There is no film plan to change.', 'no_plan');
  if (plan.locked) fail(423, 'The film plan is locked. Unlock it first to change it.', 'locked');
  if (plan.version !== proposal.basedOn) fail(409, 'The plan changed after this proposal was made, so it was not applied. Ask the assistant again.', 'stale');
  const valid = parsePlan(proposal.plan);
  if (!valid) fail(409, 'This proposal is no longer a valid plan.', 'bad_target');
  const upd = await c.env.DB.prepare("UPDATE film_plans SET data = ?, version = version + 1, status = 'draft', updated_by = ?, updated_at = ? WHERE id = ? AND version = ?")
    .bind(JSON.stringify(valid), u.id, now(), plan.id, plan.version).run();
  if (!upd.meta.changes) fail(409, 'The plan changed at the same moment. Ask the assistant again.', 'stale');
  await snapshot(c.env, project.id, 'film_plan', plan.id, plan.version + 1, valid, u.id, proposal.summary || 'assistant edit');
  await c.env.DB.prepare("UPDATE chat_messages SET action = 'edit_applied', updated_at = ? WHERE id = ?").bind(now(), m.id).run();
  await touchProject(c.env, project.id);
  await audit(c.env, u.id, project.id, 'film_plan.edit', 'film_plan', plan.id, describeChanges(proposal.changes));
  return c.json({ ok: true, plan: planToClient(await getPlan(c, project.id)), changes: proposal.changes });
});

/** Direct edits to the plan (scene cards, settings). The version guards against overwriting someone else's change. */
chat.put('/projects/:id/plan', async (c) => {
  const u = c.get('user');
  const { project } = await projectAccess(c, c.req.param('id'), 'edit_story');
  const input = parse(z.object({ plan: z.unknown(), version: z.number().int().min(0) }), await body(c.req));
  const valid = parsePlan(input.plan);
  if (!valid) fail(400, 'The plan is missing required parts: a title and at least one scene with a title and description.', 'validation');
  const plan = await getPlan(c, project.id);
  if (!plan) {
    if (input.version !== 0) fail(409, 'The plan was deleted or never existed. Reload the page.', 'stale');
    const pid = newId('fpl_');
    await c.env.DB.prepare("INSERT INTO film_plans (id, project_id, data, version, status, locked, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, 1, 'draft', 0, ?, ?, ?, ?)").bind(pid, project.id, JSON.stringify(valid), u.id, u.id, now(), now()).run();
    await snapshot(c.env, project.id, 'film_plan', pid, 1, valid, u.id, 'created by hand');
  } else {
    if (plan.locked) fail(423, 'The film plan is locked. Unlock it first to change it.', 'locked');
    if (plan.version !== input.version) fail(409, 'Someone changed the plan since you loaded it. Reload to see the latest version.', 'stale');
    const upd = await c.env.DB.prepare("UPDATE film_plans SET data = ?, version = version + 1, status = 'draft', updated_by = ?, updated_at = ? WHERE id = ? AND version = ?").bind(JSON.stringify(valid), u.id, now(), plan.id, plan.version).run();
    if (!upd.meta.changes) fail(409, 'Someone changed the plan at the same moment. Reload to see the latest version.', 'stale');
    await snapshot(c.env, project.id, 'film_plan', plan.id, plan.version + 1, valid, u.id, 'edited');
  }
  await touchProject(c.env, project.id);
  return c.json({ ok: true, plan: planToClient(await getPlan(c, project.id)) });
});

/**
 * Writes the plan into the project's screenplay (episode 1) so the existing pipeline takes over:
 * story validation, casting, pre-production, storyboard approval, rendering and export.
 */
chat.post('/projects/:id/plan/screenplay', async (c) => {
  const u = c.get('user');
  const { project } = await projectAccess(c, c.req.param('id'), 'edit_story');
  const plan = await getPlan(c, project.id);
  const data = plan ? parsePlan(safeJson(plan.data, null)) : null;
  if (!plan || !data) fail(409, 'There is no film plan yet. Describe your film in the chat first.', 'no_plan');
  const ep = await c.env.DB.prepare('SELECT * FROM episodes WHERE project_id = ? ORDER BY number LIMIT 1').bind(project.id).first<EpisodeRow>();
  const sp = ep ? await c.env.DB.prepare('SELECT * FROM screenplays WHERE episode_id = ?').bind(ep.id).first<ScreenplayRow>() : null;
  if (!ep || !sp) fail(409, 'This project has no screenplay to write to.', 'no_screenplay');
  const r = await saveScreenplayVersion(c.env, { project, ep, sp, body: planToFountain(data), userId: u.id, username: u.username, note: `From film plan v${plan.version}` });
  // The plan's look drives the AI pictures. Films from the assistant use the 3D storybook renderer
  // when AI pictures are available, unless someone already picked a renderer by hand.
  const settings = safeJson<Record<string, unknown>>(project.settings, {});
  const next = { ...settings, ...(data.visualStyle ? { visualStyle: data.visualStyle.slice(0, 400) } : {}), ...(!settings.rendererChosen && settings.renderer !== 'video' && imagesConfigured(c.env) ? { renderer: 'storybook' } : {}) };
  if (JSON.stringify(next) !== JSON.stringify(settings)) await c.env.DB.prepare('UPDATE projects SET settings = ?, updated_at = ? WHERE id = ?').bind(JSON.stringify(next), now(), project.id).run();
  await audit(c.env, u.id, project.id, 'film_plan.to_screenplay', 'film_plan', plan.id, `v${plan.version} -> ${r.scenes} scenes`);
  return c.json({ ok: true, episodeId: ep.id, unchanged: r.unchanged, version: r.version, scenes: r.scenes, characters: r.characters, conflicts: r.conflicts });
});
