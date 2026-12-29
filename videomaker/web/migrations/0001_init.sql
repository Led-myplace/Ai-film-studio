CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  name TEXT NOT NULL,
  password TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  guest INTEGER NOT NULL DEFAULT 0,
  credits INTEGER NOT NULL DEFAULT 0 CHECK (credits >= 0),
  blocked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,               -- SHA-256 of the cookie, never the cookie itself
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,         -- made by the browser once per press of Generate, so a double press is one job
  thread_id TEXT NOT NULL,           -- the first video of the chat; a video that changes an earlier one shares it
  parent_id TEXT,                    -- the video that this one changes
  prompt TEXT NOT NULL,              -- what the person typed
  brief TEXT NOT NULL,               -- the first request with every change asked for since, which is what the PC works from
  plan TEXT,                         -- title, story, cast and screenplay, as soon as the PC has written them
  options TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed','cancelled')),
  stage TEXT NOT NULL DEFAULT '',
  progress INTEGER NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  error TEXT,
  cost INTEGER NOT NULL,
  refunded INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  worker_id TEXT,
  lease_until INTEGER,
  not_before INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  result TEXT,
  file_size INTEGER NOT NULL DEFAULT 0,
  chunk_size INTEGER NOT NULL DEFAULT 0,
  file_state TEXT NOT NULL DEFAULT 'none' CHECK (file_state IN ('none','uploading','stored','expired')),
  expires_at INTEGER
);
CREATE UNIQUE INDEX jobs_request ON jobs(user_id, request_key);
CREATE INDEX jobs_thread ON jobs(thread_id, created_at);
CREATE INDEX jobs_queue ON jobs(status, created_at);
CREATE INDEX jobs_user ON jobs(user_id, created_at);
CREATE INDEX jobs_files ON jobs(file_state, expires_at);
CREATE TABLE ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id TEXT,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX ledger_user ON ledger(user_id, id);
CREATE TABLE workers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  info TEXT NOT NULL DEFAULT '{}',
  last_seen_at INTEGER NOT NULL
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE rate (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL);
CREATE TABLE logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX logs_job ON logs(job_id, id);
