import type { Env } from './env';
import { SCHEMA_STATEMENTS } from './schema.generated';

// Creates any missing tables/indexes once per Worker isolate. Every statement
// is "IF NOT EXISTS", so this is safe to run against an existing database and
// alongside `wrangler d1 migrations apply`. The check lists one table from each
// migration, so a database created before a newer additive migration gets its
// new tables on the first request after deploy.
const CHECK_TABLES = ['users', 'projects', 'playlists', 'film_plans'];
let ready: Promise<void> | null = null;

export function ensureSchema(env: Env): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const missing = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN (${CHECK_TABLES.map((t) => `'${t}'`).join(',')})`,
      ).first<{ n: number }>();
      if ((missing?.n ?? 0) >= CHECK_TABLES.length) return;
      await env.DB.batch(SCHEMA_STATEMENTS.map((s) => env.DB.prepare(s)));
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}
