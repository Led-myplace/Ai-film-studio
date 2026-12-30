// The website makes its own tables on the first visit, so that putting it online needs no command line.
// It keeps the same list as `wrangler d1 migrations apply`, so either can go first.
import first from '../migrations/0001_init.sql';

const MIGRATIONS: [string, string][] = [['0001_init.sql', first]];
/** Migration files hold plain statements: no semicolons inside text or comments, and no triggers. */
const statements = (sql: string) => sql.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);

async function missing(db: D1Database) {
  const { results } = await db.prepare('SELECT name FROM d1_migrations').all<{ name: string }>();
  const done = new Set(results.map((r) => r.name));
  return MIGRATIONS.filter(([name]) => !done.has(name));
}
async function migrate(db: D1Database) {
  await db.prepare('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)').run();
  for (const [name, sql] of await missing(db)) {
    try {
      // One transaction: a migration is there completely or not at all.
      await db.batch([db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(name), ...statements(sql).map((s) => db.prepare(s))]);
    } catch (e) {
      // Two first visitors at the same moment: the other one did it.
      if ((await missing(db)).some(([n]) => n === name)) throw e;
    }
  }
}

let ready: Promise<void> | undefined;
export function prepare(db: D1Database): Promise<void> {
  return ready ??= migrate(db).catch((e) => { ready = undefined; throw e; });
}
