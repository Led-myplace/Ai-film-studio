-- Chat workspace: one conversation per project with the film assistant, and the structured film plan
-- the assistant builds from the user's description. Additive only: no existing table is changed.

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  author_id TEXT,                                -- the person for user turns; NULL for the assistant
  role TEXT NOT NULL,                            -- user | assistant
  content TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'complete',       -- pending | complete | stopped | error
  action TEXT NOT NULL DEFAULT 'none',           -- none | plan_created | edit_proposed | edit_applied | edit_rejected | question
  proposal TEXT,                                 -- JSON: proposed plan + summary, for edit_proposed
  plan_version INTEGER,                          -- plan version this turn was based on (or created)
  reply_to TEXT,                                 -- assistant turn: the user turn it answers
  superseded INTEGER NOT NULL DEFAULT 0,         -- 1 when replaced by an edited prompt or a regenerated answer
  model TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_conv ON chat_messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS film_plans (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  data TEXT NOT NULL,                            -- JSON FilmPlan (server/film/planner.ts)
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft',          -- draft | approved
  locked INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  updated_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
