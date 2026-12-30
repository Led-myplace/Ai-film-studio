import { removeVideo } from './files.ts';
import { log, now, type Env, type User } from './util.ts';

export const LEASE = 3 * 60_000, MAX_ATTEMPTS = 3, ONLINE = 45_000;
export interface Job {
  id: string; user_id: string; thread_id: string; parent_id: string | null; prompt: string; brief: string; plan: string | null; options: string; title: string; status: string; stage: string; progress: number; message: string;
  error: string | null; cost: number; refunded: number; attempts: number; worker_id: string | null; lease_until: number | null; created_at: number; started_at: number | null;
  finished_at: number | null; result: string | null; file_size: number; chunk_size: number; file_state: string; expires_at: number | null;
}

/** Ends a job without a video and gives its credits back, once, in one transaction. */
export async function endWithoutVideo(db: D1Database, job: Job, status: 'failed' | 'cancelled', error: string) {
  const t = now(), open = "EXISTS (SELECT 1 FROM jobs WHERE id = ?2 AND refunded = 0 AND status IN ('queued','running'))";
  await db.batch([
    db.prepare(`UPDATE users SET credits = credits + ?1 WHERE id = ?3 AND ${open}`).bind(job.cost, job.id, job.user_id),
    db.prepare(`INSERT INTO ledger (user_id, job_id, delta, reason, created_at) SELECT ?3, ?2, ?1, ?4, ?5 WHERE ${open}`)
      .bind(job.cost, job.id, job.user_id, status === 'failed' ? 'Refund: the video failed' : 'Refund: cancelled', t),
    db.prepare("UPDATE jobs SET status = ?, error = ?, refunded = 1, finished_at = ?, lease_until = NULL WHERE id = ? AND status IN ('queued','running')").bind(status, error, t, job.id),
    log(db, job.id, status === 'failed' ? 'error' : 'info', error),
  ]);
}

/** Jobs whose PC went quiet go back in the queue, or fail after too many tries. */
export async function sweep(env: Env) {
  const t = now();
  const { results } = await env.DB.prepare("SELECT * FROM jobs WHERE status = 'running' AND lease_until < ? LIMIT 5").bind(t).all<Job>();
  for (const j of results) {
    if (j.attempts >= MAX_ATTEMPTS) await endWithoutVideo(env.DB, j, 'failed', 'The AI computer stopped answering three times while making this video.');
    else await env.DB.batch([
      env.DB.prepare("UPDATE jobs SET status = 'queued', stage = '', progress = 0, message = 'Waiting for the AI computer to come back', worker_id = NULL, lease_until = NULL WHERE id = ? AND status = 'running' AND lease_until < ?").bind(j.id, t),
      log(env.DB, j.id, 'warn', 'The AI computer went quiet, so the job went back in the queue.'),
    ]);
  }
}

export async function expireFiles(env: Env, limit = 5) {
  const { results } = await env.DB.prepare("SELECT * FROM jobs WHERE file_state IN ('stored','uploading') AND expires_at < ? LIMIT ?").bind(now(), limit).all<Job>();
  for (const j of results) await dropFile(env, j);
}
export async function dropFile(env: Env, j: Job) {
  await removeVideo(env, j.id, j.file_size, j.chunk_size);
  await env.DB.prepare("UPDATE jobs SET file_state = 'expired', file_size = 0 WHERE id = ?").bind(j.id).run();
}

export async function serverStatus(db: D1Database) {
  const { results } = await db.prepare('SELECT * FROM workers ORDER BY last_seen_at DESC LIMIT 5').all<{ id: string; name: string; info: string; last_seen_at: number }>();
  const list = results.map((w) => ({ id: w.id, name: w.name, lastSeen: w.last_seen_at, online: now() - w.last_seen_at < ONLINE, info: JSON.parse(w.info) as Record<string, unknown> }));
  return { online: list.some((w) => w.online), ready: list.some((w) => w.online && w.info.ready === true), motion: list.some((w) => w.info.motion === true), workers: list };
}

export function view(j: Job, user?: User) {
  return {
    id: j.id, thread: j.thread_id, prompt: j.prompt, plan: j.plan ? JSON.parse(j.plan) : null, options: JSON.parse(j.options), title: j.title, status: j.status, stage: j.stage, progress: j.progress, message: j.message,
    error: j.error, cost: j.cost, refunded: !!j.refunded, createdAt: j.created_at, startedAt: j.started_at, finishedAt: j.finished_at,
    result: j.result ? JSON.parse(j.result) : null, video: j.file_state === 'stored', expired: j.file_state === 'expired', size: j.file_size, expiresAt: j.expires_at,
    ...(user?.role === 'admin' ? { userId: j.user_id, attempts: j.attempts } : {}),
  };
}
