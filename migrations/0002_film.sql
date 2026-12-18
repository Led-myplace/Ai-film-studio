-- AI FILM STUDIO production schema: the shared production data model.
-- All departments (writer, casting, AD, acting, camera, design, costume, sound, editor, QC)
-- read and write these tables. JSON columns are validated in server/film/*.

-- ---------- Projects and collaboration ----------
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  logline TEXT NOT NULL DEFAULT '',
  genre TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT 'film',              -- film | series
  film_language TEXT NOT NULL DEFAULT 'en',
  secondary_language TEXT,                          -- dual-audio / second subtitle language
  era TEXT NOT NULL DEFAULT 'contemporary',
  commercial INTEGER NOT NULL DEFAULT 1,            -- 1 = business use; blocks non-commercial models
  visibility TEXT NOT NULL DEFAULT 'private',       -- private | unlisted | public
  status TEXT NOT NULL DEFAULT 'development',       -- development | preproduction | production | post | complete | failed
  paused INTEGER NOT NULL DEFAULT 0,
  settings TEXT NOT NULL DEFAULT '{}',              -- auto-regenerate policy, export defaults
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_id);

CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                               -- director | screenwriter | editor | character_designer | voice_editor | viewer
  invited_by TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_members_user ON project_members(user_id);

CREATE TABLE IF NOT EXISTS invitations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL DEFAULT '',
  invited_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  accepted_by TEXT,
  accepted_at INTEGER,
  created_at INTEGER NOT NULL
);

-- ---------- Story and screenplay ----------
CREATE TABLE IF NOT EXISTS episodes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  synopsis TEXT NOT NULL DEFAULT '',
  is_finale INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft',
  locked INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, number)
);

CREATE TABLE IF NOT EXISTS screenplays (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '',                    -- Fountain screenplay text
  story_bible TEXT NOT NULL DEFAULT '{}',           -- arcs, storylines, themes (JSON)
  validation TEXT,                                  -- last validation result (JSON)
  validated_at INTEGER,
  status TEXT NOT NULL DEFAULT 'draft',             -- draft | approved | rejected
  locked INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (episode_id)
);

CREATE TABLE IF NOT EXISTS scenes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  heading TEXT NOT NULL,
  location_id TEXT,
  data TEXT NOT NULL DEFAULT '{}',                  -- parsed scene: beats, characters, flags (JSON)
  status TEXT NOT NULL DEFAULT 'draft',             -- see server/film/director.ts SCENE_STATES
  locked INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (episode_id, number)
);
CREATE INDEX IF NOT EXISTS idx_scenes_project ON scenes(project_id);

CREATE TABLE IF NOT EXISTS story_issues (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  episode_id TEXT,
  scene_number INTEGER,
  severity TEXT NOT NULL,                           -- critical | major | minor | info
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'rules',             -- rules | ai
  status TEXT NOT NULL DEFAULT 'open',              -- open | fixed | dismissed
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_issues_project ON story_issues(project_id, status);

-- ---------- Characters, costumes, locations, props ----------
CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  code TEXT NOT NULL,                               -- stable character ID shown to users, e.g. CHR-001
  name TEXT NOT NULL,                               -- screenplay cue name (upper case)
  identity TEXT NOT NULL DEFAULT '{}',              -- face ref, hair, skin, height, body, age, voice, personality, acting style... (JSON)
  status TEXT NOT NULL DEFAULT 'proposed',          -- proposed | approved | rejected
  locked INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'rules',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, name)
);

CREATE TABLE IF NOT EXISTS costumes (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',                  -- top, bottom, colours, accessories (JSON)
  status TEXT NOT NULL DEFAULT 'proposed',
  locked INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_costumes_char ON costumes(character_id);

CREATE TABLE IF NOT EXISTS locations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',                  -- kind, interior, palette, set dressing, standing props (JSON)
  status TEXT NOT NULL DEFAULT 'proposed',
  locked INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, name)
);

CREATE TABLE IF NOT EXISTS props (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',                  -- kind, description, restricted flag (JSON)
  created_at INTEGER NOT NULL,
  UNIQUE (project_id, name)
);

-- ---------- Department outputs per scene (pre-production pack) ----------
-- department: breakdown | casting | design | costume | performance | camera | sound | storyboard | edit
CREATE TABLE IF NOT EXISTS scene_plans (
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  department TEXT NOT NULL,
  project_id TEXT NOT NULL,
  data TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'rules',             -- rules | ai | user
  status TEXT NOT NULL DEFAULT 'proposed',          -- proposed | approved | rejected
  locked INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scene_id, department)
);

-- ---------- Versions, approvals, comments, notifications, audit ----------
CREATE TABLE IF NOT EXISTS entity_versions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  author_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_versions_entity ON entity_versions(entity_kind, entity_id, version);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  decision TEXT NOT NULL,                           -- approve | reject | lock | unlock | restore | edit | regenerate
  actor_id TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_approvals_project ON approvals(project_id, created_at);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'comment',             -- comment | production_note
  body TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_entity ON comments(entity_kind, entity_id);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, created_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  project_id TEXT,
  action TEXT NOT NULL,
  target_kind TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_project ON audit_log(project_id, created_at);

-- Analytics are computed ONLY from these real events (no sample data).
CREATE TABLE IF NOT EXISTS production_events (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  scene_id TEXT,
  user_id TEXT,
  kind TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_kind ON production_events(kind, created_at);

-- ---------- Jobs, workers, renders, QC, exports ----------
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scene_id TEXT,
  kind TEXT NOT NULL,                               -- render_scene | export | marketing | model_test | model_download
  payload TEXT NOT NULL DEFAULT '{}',
  requires TEXT NOT NULL DEFAULT '[]',              -- capabilities a worker must have (JSON)
  status TEXT NOT NULL DEFAULT 'queued',            -- queued | leased | done | failed | cancelled
  priority INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  run_after INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_expires_at INTEGER,
  progress REAL NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  result TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_jobs_queue ON jobs(status, priority, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_project ON jobs(project_id, created_at);

CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL,
  hardware TEXT NOT NULL DEFAULT '{}',
  capabilities TEXT NOT NULL DEFAULT '[]',
  tier TEXT NOT NULL DEFAULT 'unknown',
  status TEXT NOT NULL DEFAULT 'registered',        -- registered | online | offline | disabled
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS renders (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scene_id TEXT,
  job_id TEXT,
  kind TEXT NOT NULL,                               -- scene_animatic | scene_video | export | stem | subtitle | poster | thumbnail | trailer | credits | title_card
  asset_key TEXT,                                   -- stored in R2/D1 when it fits
  worker_id TEXT,
  worker_path TEXT,                                 -- full-size file kept on the worker when storage cannot hold it
  bytes INTEGER NOT NULL DEFAULT 0,
  meta TEXT NOT NULL DEFAULT '{}',                  -- duration, width, height, fps, streams, models used + licences
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_renders_scene ON renders(scene_id, created_at);

CREATE TABLE IF NOT EXISTS qc_reports (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL,
  render_id TEXT,
  checks TEXT NOT NULL,                             -- [{check, status: pass|fail|not_run, severity, message}]
  overall TEXT NOT NULL,                            -- pass | fail | incomplete
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS exports (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,                              -- scene | episode | film | trailer | poster | thumbnail
  scope_id TEXT,
  settings TEXT NOT NULL,                           -- format, aspect, resolution, fps, audio tracks, subtitles (JSON)
  job_id TEXT,
  render_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  created_by TEXT,
  created_at INTEGER NOT NULL
);

-- ---------- AI model management and infrastructure ----------
CREATE TABLE IF NOT EXISTS ai_models (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  task TEXT NOT NULL,                               -- llm | tts | music | sfx | image | video | lipsync | asr | face_qc | encoder
  version TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  licence TEXT NOT NULL DEFAULT '',
  licence_url TEXT NOT NULL DEFAULT '',
  commercial_use TEXT NOT NULL DEFAULT 'unknown',   -- yes | no | conditional | unknown
  licence_verified_by TEXT,
  licence_verified_at INTEGER,
  min_vram_gb REAL NOT NULL DEFAULT 0,
  min_ram_gb REAL NOT NULL DEFAULT 0,
  size_gb REAL NOT NULL DEFAULT 0,
  runs_on TEXT NOT NULL DEFAULT 'worker',           -- api | worker
  enabled INTEGER NOT NULL DEFAULT 0,
  fallback_id TEXT,
  config TEXT NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS model_evaluations (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES ai_models(id) ON DELETE CASCADE,
  job_id TEXT,
  prompt TEXT NOT NULL DEFAULT '',
  score REAL,
  reviewer_id TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS model_downloads (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES ai_models(id) ON DELETE CASCADE,
  worker_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested',         -- requested | approved | denied | done | failed
  approved_by TEXT,
  approved_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS resource_samples (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL,
  data TEXT NOT NULL,                               -- gpu util/mem, cpu, ram, disk, net (JSON)
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_samples_worker ON resource_samples(worker_id, created_at);

-- ---------- Legal, privacy, moderation ----------
CREATE TABLE IF NOT EXISTS consents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                               -- terms | privacy | ai_disclosure | voice_clone | likeness | community
  subject TEXT NOT NULL DEFAULT '',                 -- e.g. the person whose voice/likeness is used
  statement TEXT NOT NULL DEFAULT '',
  doc_version TEXT NOT NULL DEFAULT '1',
  granted_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_consents_user ON consents(user_id, kind);

CREATE TABLE IF NOT EXISTS content_reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT,
  kind TEXT NOT NULL DEFAULT 'inappropriate',       -- inappropriate | copyright | privacy | other
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  claimant_contact TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',              -- open | actioned | rejected
  resolution TEXT NOT NULL DEFAULT '',
  resolved_by TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE TABLE IF NOT EXISTS appeals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  statement TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',              -- open | upheld | overturned
  decided_by TEXT,
  decided_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS account_actions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,                             -- warn | restrict | suspend | reinstate
  reason TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);

-- ---------- Community (optional, opt-in) ----------
CREATE TABLE IF NOT EXISTS creator_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  handle TEXT NOT NULL UNIQUE,
  bio TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'public',        -- public | hidden
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (follower_id, creator_id)
);

CREATE TABLE IF NOT EXISTS likes (
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, project_id)
);

CREATE TABLE IF NOT EXISTS public_comments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'visible',           -- visible | hidden
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS project_views (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, day)
);

CREATE TABLE IF NOT EXISTS playlists (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'public',
  items TEXT NOT NULL DEFAULT '[]',                 -- project ids in order
  created_at INTEGER NOT NULL
)
;
