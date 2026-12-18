# AI Film Studio: system design (pre-implementation)

Status: draft 1, 18 Dec 2026. Covers the "Additional master requirements" (sections 1 to 20).
This document answers section 20's ten pre-implementation deliverables. Every statement about
what the software does is a design target until the matching module ships with tests; the
roadmap (section 10) says which module delivers it.

---

## 0. Ground truth and constraints

These constraints shape every later section, so they come first.

1. **The project must stay free for basic use** (requirement 15: never require payment to unlock
   basic functionality). The control plane therefore uses the same free-tier stack as
   My AI Workspace: Cloudflare Pages + Pages Functions (Hono API), Cloudflare D1 (SQLite),
   optional R2, and the NVIDIA API (free tier) for language-model work.
2. **Cloudflare cannot run GPU video models.** Pages Functions have no GPU, a CPU-time cap per
   request, and a 128 MB memory cap. Photoreal human performance (lip-sync, facial animation,
   body motion) needs open-weight video models on a GPU with 12 to 80 GB of VRAM.
3. Therefore the system is split into a **control plane** (web app, database, AI departments,
   approvals, continuity, QC bookkeeping) and **render workers** (separate processes that pull
   jobs, run models, and upload results). A worker can run on the owner's own Windows PC with
   an NVIDIA GPU, on a rented GPU, or in CPU-only mode.
4. **CPU-only mode always works.** With no GPU, the worker renders an *animatic*: storyboard
   frames with camera moves (pan, zoom, push-in), synthesized dialogue (TTS), music/ambience
   stems, burned-in or sidecar subtitles, titles and credits, encoded with ffmpeg. This gives
   a real, downloadable MP4 for every production even on free infrastructure.
5. **Honesty rules carried over from My AI Workspace:** never fabricate AI output, analytics,
   QC results or licence status. If a model is missing, the app says so. A QC check that did
   not run is reported as `not_run`, never as `pass` (requirement 13).
6. **No silent large downloads** (requirement 12): a worker lists required model files and
   sizes, and downloads only after the owner/admin approves in the Model Management Centre.

---

## 1. Complete system architecture

```
                         ┌──────────────────────────── Browser (React + Vite + Tailwind) ──────────────────────────┐
                         │ Studio: Projects, Story, Screenplay, Casting, Characters, Locations & Props, Storyboard, │
                         │ Shots, Performance, Audio, QC, Export, Review/Approvals, Versions, Notifications,       │
                         │ Community, Model Centre, Infrastructure, Analytics, Legal, Settings  (i18n + a11y)      │
                         └───────────────▲─────────────────────────────────────────────────────────────────────────┘
                                         │ HTTPS JSON + SSE (job progress)       session cookie + CSRF
┌────────────────────────────────────────┴────── Control plane: Cloudflare Pages Functions (Hono) ─────────────────────┐
│ Auth & RBAC │ Projects & collaboration │ Versioning & approvals │ Notifications │ Community & moderation │ Legal      │
│──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────│
│                    AI FILM DIRECTOR (orchestrator: state machine over the Production Data Model)                     │
│   Writer/Story Intelligence · Casting · Assistant Director · Acting Director · Cinematographer · Production Design ·  │
│   Costume · Music & Sound · Editor · Quality Control      (LLM calls via NVIDIA API, deterministic validators)       │
│──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────│
│ Continuity engine (characters, props, environment state) │ Story validator │ Job queue (D1) │ Model registry │ Audit │
└───────────────▲───────────────────────────────────────────────────────────────▲──────────────────────────────────────┘
                │ D1 (SQLite)  R2/D1 blobs                                       │ Worker API (HTTPS, per-worker token,
                │                                                                │ lease/heartbeat/complete/fail)
┌───────────────┴───────────────────┐                     ┌──────────────────────┴────────────────────────────────────┐
│ Shared Production Data Model      │                     │ Render workers (Node 20+ process, isolated per job)       │
│ (projects, episodes, scenes,      │                     │  hardware probe → capability report                       │
│  shots, characters, props, ...)   │                     │  pipelines: tts, music/sfx, storyboard-frame, animatic,   │
└───────────────────────────────────┘                     │  video-gen (GPU), lip-sync (GPU), mix/master, export      │
                                                          │  tools: ffmpeg, optional Python model runners             │
                                                          └───────────────────────────────────────────────────────────┘
```

**Key design choices**

- **One shared data model.** Every department reads and writes the same tables (section 3).
  Departments never call each other directly; they write *proposals* to the model, and the
  Director advances the production state machine. This satisfies "do not create disconnected
  modules" and makes every decision versioned and approvable.
- **Departments are deterministic functions around an LLM call.** Each department has: an input
  selector (what it reads), a JSON schema for its output, an LLM prompt, a validator, and a
  writer. If the LLM is unavailable, the department fails loudly and the job is retried; it
  never fills in made-up output.
- **Production state machine** (per scene): `draft → story_validated → preproduced →
  storyboard_approved → queued → rendering → rendered → qc_done → approved → locked`. Episodes
  and films roll up from scenes. Pause/resume is a flag on the production that the job queue
  honours.
- **Jobs are durable rows in D1**, leased by workers with a heartbeat and a lease timeout.
  Failed jobs retry with exponential backoff up to a limit, then notify the owner.
- **Locks are enforced in the data layer**, not just the UI: any write to a locked entity is
  rejected unless the request unlocks it first (requirement 7).

---

## 2. AI department interaction diagram

```
 User approvals ──────────────────────────────────────────────────────────────────────────────┐
   (story, screenplay, cast, voices, expressions, storyboards, camera, scenes, episodes, film) │
                                                                                               ▼
 ┌────────────┐   screenplay   ┌────────────────┐  validated  ┌──────────────────────────────────┐
 │ AI Writer  │──────────────▶│ Story          │────────────▶│        AI FILM DIRECTOR          │
 │ (story,    │◀──────────────│ Intelligence   │  issues     │  owns production state machine   │
 │ screenplay)│   fix requests │ (3-act, arcs,  │             │  dispatches, collects, resolves  │
 └────────────┘                │ plot holes)    │             │  conflicts, requests approvals   │
                               └────────────────┘             └──┬───┬───┬───┬───┬───┬───┬───┬───┘
       ┌─────────────────────────────────────────────────────────┘   │   │   │   │   │   │   │
       ▼                       ▼                 ▼                   ▼   ▼   ▼   ▼   ▼   ▼   ▼
 ┌───────────┐         ┌──────────────┐   ┌──────────────┐  ┌──────────┐ ┌──────────┐ ┌─────────┐
 │ Casting   │ cast →  │ Costume      │   │ Production   │  │ Assistant│ │ Acting   │ │ Cinema- │
 │ Director  │────────▶│ Designer     │   │ Designer     │  │ Director │ │ Director │ │ tographer│
 └───────────┘         └──────────────┘   └──────────────┘  └──────────┘ └──────────┘ └─────────┘
       │ identity records     │ costume per scene   │ location/prop states  │ schedule   │ performance │ shots
       ▼                      ▼                     ▼                      ▼            ▼             ▼
 ┌───────────────────────────────────── SHARED PRODUCTION DATA MODEL ──────────────────────────────────┐
 │ characters · costumes · locations · props · env_states · scenes · beats · shots · performances ·    │
 │ audio_cues · storyboards · jobs · renders · qc_reports · versions · approvals · locks               │
 └─────────────────────────────────────────────────────────────────────────────────────────────────────┘
       ▲                      ▲                     ▲                      ▲
 ┌───────────┐         ┌──────────────┐   ┌──────────────┐  ┌───────────────────┐
 │ Music &   │         │ Render       │   │ Film Editor  │  │ Quality Control   │
 │ Sound Dir.│         │ workers      │   │ (cuts, pace, │  │ (14 checks, 4     │
 │ (cues,    │         │ (emotion,    │   │ transitions) │  │ severities, regen │
 │ stems)    │         │ animation,   │   └──────────────┘  │ requests)         │
 └───────────┘         │ dubbing)     │                     └───────────────────┘
                       └──────────────┘
```

Order of operations for one scene (Assistant Director builds the schedule, Director executes it):

1. Story Intelligence validates the screenplay (blocking issues stop production; user may fix).
2. Casting assigns or reuses characters (locked identities are reused verbatim).
3. Production Designer resolves the location and the *incoming* environment/prop state.
4. Costume Designer picks each character's costume for the scene (continuity with previous scene).
5. Acting Director writes the performance plan: per line, speaker delivery + every listener's
   reaction, gaze targets, gestures, breathing, pauses; emotional state carried from previous beat.
6. Cinematographer writes the shot list (angle, size, movement, lens/DoF, lighting key).
7. Music & Sound Director writes audio cues (music, ambience, foley, SFX with sync points).
8. Pre-production pack + storyboard is assembled → **user approval gate**.
9. Render jobs are queued to workers; results stored as renders.
10. Editor assembles the cut (shot selection, pacing, transitions, alternates).
11. QC runs every check; report saved; selected issues can trigger regeneration (per user setting).
12. **User approval gate** for the scene; episode and film gates roll up.

---

## 3. Database schema (D1 / SQLite)

All ids are text (`crypto.randomUUID()`), timestamps are epoch ms. JSON columns are validated
by zod schemas in `server/film/schemas.ts`. Tables marked (v) are versioned through
`entity_versions`. Every project-scoped table carries `project_id` and is filtered by the
caller's project membership (section 9).

**Identity, collaboration, legal**
- `users` (existing) + `user_profile_ext(user_id, ui_language, high_contrast, reduce_motion, community_opt_in)`
- `projects(id, owner_id, title, logline, genre, film_language, secondary_language, format[film|series], visibility[private|unlisted|public], status, paused, created_at, updated_at)`
- `project_members(project_id, user_id, role[director|screenwriter|editor|character_designer|voice_editor|viewer], invited_by, accepted_at)`
- `invitations(id, project_id, email_hash, role, token_hash, expires_at, accepted_at)`
- `consents(id, user_id, kind[privacy|tos|voice_clone|likeness|ai_disclosure], subject, evidence_key, granted_at, revoked_at)`
- `content_reports(id, reporter_id, target_kind, target_id, reason, details, status, resolution, created_at, resolved_at)`
- `copyright_claims(id, claimant_name, claimant_contact, target_kind, target_id, statement, status, counter_notice, created_at, resolved_at)`
- `appeals(id, user_id, subject_kind, subject_id, statement, status, decided_by, decided_at)`
- `account_actions(id, user_id, action[warn|restrict|suspend|reinstate], reason, actor_id, created_at, expires_at)`
- `audit_log(id, actor_id, project_id, action, target_kind, target_id, detail, ip_hash, created_at)`

**Story and screenplay**
- `episodes(v)(id, project_id, number, title, synopsis, act_structure JSON, cliffhanger, is_finale, status)`
- `story_arcs(id, project_id, kind[main|secondary|character], title, description, beats JSON)`
- `screenplays(v)(id, project_id, episode_id, body_fountain, parsed JSON, validated_at, validation JSON)`
- `scenes(v)(id, project_id, episode_id, number, heading, location_id, time_of_day, weather, synopsis, act, purpose, is_flashback, foreshadows JSON, status, locked)`
- `beats(id, scene_id, idx, kind[dialogue|action|pause|reaction], character_id, text, parenthetical, emotion, intensity, duration_ms)`
- `story_issues(id, project_id, screenplay_id, scene_id, severity, kind, message, evidence JSON, status[open|fixed|dismissed])`

**Characters and continuity**
- `characters(v)(id, project_id, code, name, role_type, face_ref_key, hair, hairstyle, skin, visual_traits, height_cm, body, age_appearance, voice_profile JSON, personality JSON, acting_style JSON, emotional_traits JSON, history, story_status, locked)`
- `character_relationships(character_id, other_id, kind, description)`
- `costumes(v)(id, character_id, name, description, accessories JSON, ref_key, approved, locked)`
- `character_scene_state(scene_id, character_id, costume_id, emotion_in, emotion_out, injuries, props_held JSON, position)`
- `reference_sheets(id, character_id, kind[turnaround|expressions|costume], asset_key, approved)`
- `locations(v)(id, project_id, name, kind[room|building|exterior|vehicle], description, ref_key, locked)`
- `props(id, project_id, name, kind[vehicle|furniture|weapon|accessory|object], description, ref_key, restricted)`
- `env_states(id, scene_id, location_id, lighting, weather, time_of_day, objects JSON)`  objects = `[{prop_id, present, holder, position, condition}]`
- `prop_events(id, scene_id, beat_id, prop_id, change[enters|exits|moves|breaks|handed], to_holder, explained_by)`

**Pre-production, performance, shots**
- `preproduction(v)(scene_id, breakdown JSON, requirements JSON, status)`
- `storyboards(v)(id, scene_id, panels JSON, status[pending|approved|rejected], notes)`
- `shots(v)(id, scene_id, idx, beat_from, beat_to, size, angle, movement, lens_mm, dof, composition, lighting JSON, duration_ms, notes)`
- `performances(v)(scene_id, plan JSON)` plan = per beat, per character: `{expression, eyebrows, gaze_target, blink_rate, head, shoulders, hands, body, locomotion, breathing, pause_ms, vocal{pace, pitch, volume, emotion}}`
- `audio_cues(id, scene_id, track[dialogue|music|sfx|ambience|foley], start_ms, end_ms, description, asset_key, licence_id, gain_db, sync_beat_id)`

**Production, rendering, QC, export**
- `jobs(id, project_id, scene_id, kind, payload JSON, status[queued|leased|done|failed|cancelled|paused], priority, attempts, max_attempts, lease_owner, lease_expires_at, progress, message, created_at, started_at, finished_at)`
- `workers(id, name, token_hash, capabilities JSON, hardware JSON, last_seen_at, status, isolated)`
- `renders(id, job_id, scene_id, shot_id, kind, asset_key, duration_ms, width, height, fps, meta JSON, created_at)`
- `qc_reports(id, scene_id, render_id, checks JSON, overall[pass|fail|needs_review|incomplete], created_at)` checks = `[{check, status[pass|fail|not_run], severity, message, evidence}]`
- `exports(id, project_id, scope[scene|episode|film|trailer], format, aspect, width, height, fps, audio_tracks JSON, subtitle_langs JSON, asset_key, status)`
- `marketing_assets(id, project_id, kind[poster|thumbnail|title_card|opening_credits|end_credits|trailer], asset_key, status)`

**Versioning, approvals, comments, notifications**
- `entity_versions(id, entity_kind, entity_id, version, data JSON, author_id, note, created_at)`
- `approvals(id, project_id, entity_kind, entity_id, version, decision[approve|reject|request_changes|lock|unlock|restore], actor_id, note, created_at)`
- `comments(id, project_id, entity_kind, entity_id, author_id, body, resolved, created_at)`
- `notifications(id, user_id, project_id, kind, title, body, link, read_at, created_at)`

**Models, infrastructure, analytics, community**
- `ai_models(id, name, task[llm|tts|music|sfx|image|video|lipsync|asr|upscale], version, source_url, licence, licence_url, commercial_use[yes|no|conditional|unknown], licence_verified_by, licence_verified_at, min_vram_gb, min_ram_gb, size_gb, enabled, fallback_id, config JSON)`
- `model_evaluations(id, model_id, prompt, output_key, score, reviewer_id, notes, created_at)`
- `model_downloads(id, model_id, worker_id, approved_by, approved_at, status, bytes)`
- `resource_samples(id, worker_id, ts, gpu_util, gpu_mem_used, cpu_util, ram_used, disk_free, net_tx, net_rx)`
- `quotas(user_id, renders_per_day, storage_bytes, gpu_seconds_per_day)` (transparent, shown on the Settings page)
- `production_events(id, project_id, scene_id, kind, data JSON, created_at)` — **the only source for analytics** (requirement 19)
- `creator_profiles(user_id, handle, bio, avatar_key, visibility)`, `follows(follower_id, creator_id)`, `likes(user_id, target_kind, target_id)`, `public_comments(id, target_kind, target_id, author_id, body, status)`, `playlists(id, owner_id, title, visibility)`, `playlist_items(playlist_id, project_id, idx)`

---

## 4. API specifications

All endpoints under `/api`, JSON in/out, session cookie + `x-csrf-token` header on writes.
Errors: `{ error: string, code: string }` with a matching HTTP status. Role checks use the
permission matrix in section 9. Lists accept `?limit&cursor`.

**Projects and collaboration**
| Method | Path | Purpose | Min role |
|---|---|---|---|
| GET/POST | `/film/projects` | list mine / create | any user |
| GET/PATCH/DELETE | `/film/projects/:id` | read / update / delete | viewer / director / owner |
| POST | `/film/projects/:id/pause`, `/resume` | pause or resume production | director |
| GET/POST/DELETE | `/film/projects/:id/members` | list / invite / remove | viewer / director / director |
| POST | `/film/invitations/:token/accept` | accept invite | invitee |

**Story and screenplay**
| POST | `/film/projects/:id/story/generate` | Writer drafts story bible + arcs | screenwriter |
| PUT | `/film/projects/:id/screenplay` | save screenplay (Fountain text) → parse into scenes/beats | screenwriter |
| POST | `/film/projects/:id/screenplay/validate` | run Story Intelligence, return issues | screenwriter |
| PATCH | `/film/story-issues/:id` | mark fixed / dismissed | screenwriter |

**Departments (each writes a proposal version; nothing auto-approves)**
| POST | `/film/projects/:id/casting/run` | Casting Director | director |
| POST | `/film/scenes/:id/preproduce` | Director runs AD, Production Design, Costume, Acting, Camera, Sound for the scene | director |
| GET | `/film/scenes/:id/preproduction` | breakdown, shot list, requirements, performance, audio | viewer |
| POST | `/film/scenes/:id/storyboard/regenerate` | new storyboard version | director |
| POST | `/film/scenes/:id/render` | queue render jobs (blocked unless storyboard approved) | director |
| POST | `/film/scenes/:id/edit` | Editor assembles cut + alternates | editor |
| POST | `/film/scenes/:id/qc` | run QC on latest render | editor |
| GET | `/film/projects/:id/schedule` | AD schedule, progress, missing scenes | viewer |

**Characters, continuity**
| GET/POST | `/film/projects/:id/characters` | list / create | viewer / character_designer |
| PATCH | `/film/characters/:id` | edit (rejected if locked) | character_designer |
| GET/POST | `/film/characters/:id/costumes` | | character_designer |
| GET | `/film/projects/:id/continuity` | continuity report across scenes/episodes | viewer |
| GET/POST | `/film/projects/:id/locations`, `/props` | | character_designer / director |

**Approvals, versions, comments**
| POST | `/film/approvals` | `{entity_kind, entity_id, decision, note}` approve/reject/lock/unlock | role per entity |
| GET | `/film/versions/:kind/:id` | version history | viewer |
| POST | `/film/versions/:kind/:id/restore` | `{version}` restore (creates new version) | role per entity |
| GET/POST | `/film/comments?kind&id` | comments + production notes | viewer / editor |

**Jobs, workers, notifications**
| GET | `/film/projects/:id/jobs` | jobs + progress | viewer |
| GET | `/film/projects/:id/events` | SSE stream of job progress | viewer |
| POST | `/worker/register` | admin-issued token → worker record + hardware report | worker token |
| POST | `/worker/lease` | lease next job matching capabilities | worker |
| POST | `/worker/jobs/:id/heartbeat` `/progress` `/complete` `/fail` | | worker (lease owner only) |
| PUT | `/worker/assets/:key` | upload render output (size + mime checked) | worker (lease owner) |
| GET/PATCH | `/film/notifications` | list / mark read | self |

**Audio and export**
| GET | `/film/scenes/:id/audio` | tracks + cues | viewer |
| POST | `/film/projects/:id/exports` | `{scope, format, aspect, resolution, fps, audio_tracks, subtitles}` | editor |
| GET | `/film/exports/:id/download`, `/stems` | MP4/MKV + stems zip | viewer |
| POST | `/film/projects/:id/assets/:kind` | poster, thumbnail, trailer, credits, title cards | editor |

**Admin: models, infrastructure, analytics, moderation, legal**
| GET/POST/PATCH | `/admin/models` | register, version, enable/disable, fallback, licence verification | admin |
| POST | `/admin/models/:id/test` | queue a test job; `/compare` for side-by-side | admin |
| POST | `/admin/models/:id/download-approval` | approve a worker download | admin |
| GET | `/admin/infrastructure` | workers, hardware, queues, failures, storage | admin |
| GET | `/admin/analytics/:category` | production, director, infrastructure, community | admin |
| GET/PATCH | `/admin/reports`, `/admin/claims`, `/admin/appeals` | moderation + legal queues | admin |
| POST | `/me/consents`, DELETE `/me/account` | consent records, account deletion | self |

**Community (opt-in)**
`/community/profiles/:handle`, `/community/feed`, `/community/projects/:id/like`,
`/community/projects/:id/comments`, `/community/follow/:userId`, `/community/playlists`,
`/community/report`.

---

## 5. AI model and licensing register

Licences change; every entry starts as `licence_verified = false` in the Model Management
Centre and **cannot be enabled for render jobs until an admin confirms the licence text** at the
source URL. The table below is the starting register; the "status" column is what the app
seeds, and the admin must re-check before enabling. Commercial-use flags matter because LMP and
BMP are businesses.

| Task | Model (candidate) | Where it runs | Licence as understood on 18 Dec 2026 | Commercial use | Notes |
|---|---|---|---|---|---|
| Screenplay, departments | NVIDIA-hosted LLMs (gpt-oss-120b, Nemotron family) | NVIDIA API free tier | Per-model terms on build.nvidia.com; gpt-oss is Apache-2.0 | conditional (API terms) | already used by My AI Workspace, auto-fallback on retired models |
| Video generation | Wan 2.x (Alibaba) | GPU worker ≥ 12 GB (1.3B/5B), ≥ 24 GB (14B) | Apache-2.0 (verify per version) | yes, verify | image-to-video from storyboard frame keeps identity |
| Video generation | LTX-Video / LTX-2 (Lightricks) | GPU worker ≥ 12 GB | LTXV open-weights licence (revenue threshold clauses) | conditional | verify threshold terms before enabling |
| Video generation | HunyuanVideo (Tencent) | GPU ≥ 24 GB | Tencent Hunyuan community licence; territory exclusions | conditional | check territory clause for India use |
| Lip-sync | LatentSync (ByteDance) | GPU ≥ 8 GB | Apache-2.0 (code); verify weights | verify | |
| Lip-sync | MuseTalk | GPU ≥ 6 GB | MIT code; weights and its sub-models have their own terms | verify | |
| TTS | Kokoro-82M | CPU or GPU | Apache-2.0 | yes | default voice engine, multilingual incl. Hindi voices; no cloning |
| TTS (voice cloning) | XTTS-v2 (Coqui) | GPU preferred | Coqui Public Model Licence (non-commercial) | **no** | disabled by default; requires voice-clone consent record |
| TTS | Piper | CPU | MIT engine; each voice has its own licence | per voice | lightweight fallback |
| ASR / subtitle timing | Whisper (OpenAI) | CPU or GPU | MIT | yes | used for subtitle sync + dialogue-accuracy QC |
| Music | MusicGen (Meta) | GPU ≥ 8 GB | Code MIT, **weights CC-BY-NC-4.0** | **no** | disabled for commercial projects |
| Music/SFX | User-uploaded or CC0 libraries | n/a | per asset, licence recorded on upload | per asset | music licensing verification (req. 16) |
| Image (storyboard, ref sheets) | FLUX.1-schnell | GPU ≥ 12 GB | Apache-2.0 | yes | storyboard frames, character turnarounds |
| Image (CPU) | procedural SVG storyboard renderer (built in) | CPU | project's own code | yes | always-available fallback |
| Face/identity QC | InsightFace / ArcFace | GPU or CPU | code MIT; **pretrained weights non-commercial** | **no** without licence | QC check reports `not_run` if not enabled |
| Encoding | FFmpeg | CPU | LGPL-2.1 (GPL if built with GPL parts) | yes | use an LGPL build when distributing |

Rules enforced in code: a job never selects a model whose licence is unverified, disabled, or
`commercial_use = no` when the project is flagged commercial; generated audio/video assets record
the model id + licence id that produced them, so exports carry an attribution manifest.

---

## 6. Hardware compatibility matrix

The worker's hardware probe (`nvidia-smi`, `os.cpus()`, `os.totalmem()`, `statfs`) produces a
tier; the Director only dispatches jobs that the tier supports.

| Tier | Example hardware | Storyboard frames | TTS | Music/SFX | Video gen | Lip-sync | Max export |
|---|---|---|---|---|---|---|---|
| T0 CPU-only | any 4-core, 8 GB RAM | procedural SVG | Kokoro / Piper (slow, ok) | library assets only | animatic only | none (mouth shapes in 2D animatic) | 1080p animatic |
| T1 entry GPU | GTX 1660 / RTX 3050, 6 to 8 GB | SDXL-turbo-class 512px | Kokoro (fast) | library + MusicGen-small* | none / very short 480p | MuseTalk | 1080p |
| T2 mid GPU | RTX 3060 12 GB / 4070 | FLUX-schnell fp8 | all | MusicGen-medium* | Wan 1.3B/5B, LTX 480p to 720p | LatentSync | 1080p |
| T3 high GPU | RTX 3090/4090/5090 24 to 32 GB | FLUX full | all | all | Wan 14B 720p, LTX 720p+ | all | 1080p, 4K upscale |
| T4 datacentre | A100/H100 40 to 80 GB | all | all | all | all, faster | all | 4K |

`*` only for non-commercial projects (licence). Requirements: NVIDIA driver with CUDA 12+,
storage of 20 to 150 GB for model weights depending on tier, 16 GB+ system RAM for T2+.

---

## 7. Infrastructure feasibility report

**What is feasible at zero cost**
- Control plane on Cloudflare free tier: 100k Function requests/day, D1 5 GB, 5M rows read/day.
  Ample for a single company with collaborators.
- LLM department work on NVIDIA's free API tier (rate-limited; the app reports limits honestly).
- CPU-only worker on any office PC: animatic MP4s with TTS dialogue, subtitles, music from CC0
  or uploaded libraries, posters/thumbnails/title cards rendered from storyboard frames.

**What needs hardware or money**
- Photoreal human video with lip-sync needs a T2+ GPU. One RTX 3060 12 GB produces roughly
  a few seconds of 480p to 720p video per minute of compute; a 10-minute film is many GPU-hours.
  A rented 24 GB GPU costs roughly USD 0.3 to 1 per hour on community clouds (varies; check
  current prices). This is optional and never required for basic functionality.
- Storage: D1 blob fallback caps files at 1.8 MB, which is too small for video. Renders and
  exports need R2 (free tier 10 GB, but Cloudflare requires a payment method on file) **or** the
  worker keeps renders on its own disk and serves downloads through the app. The design
  supports both: `asset_key` resolves to R2 when bound, otherwise to "held by worker X".
- Real-time progress: Pages Functions can stream SSE for short windows; the UI falls back to
  polling every 3 s, which fits the free request budget for a small team.

**Risks**
- NVIDIA retires hosted models often: handled by the existing auto-fallback.
- Open-model licences change between versions: handled by the licence gate in section 5.
- Character identity consistency in open video models is imperfect: mitigated with locked
  reference images, image-to-video from approved storyboard frames, and the QC identity check;
  the report says when identity checking could not run.
- "Human-like performance" in requirement 2 is achievable as a *directed plan* on every tier,
  and as *rendered motion* only on GPU tiers. The app is explicit about which one a render has.

---

## 8. Testing strategy

| Layer | Tooling | What is tested |
|---|---|---|
| Unit | `node:test` + TypeScript | screenplay parser, story validator rules, continuity engine, permission matrix, lock enforcement, QC aggregation, audio mix plan (ducking, loudness targets), export presets, hardware tiering, model eligibility |
| Department contracts | `node:test` with LLM stub | each department's prompt → JSON → validator → writer path, including malformed/empty LLM output (must fail, not invent) |
| API | `node:test` against `wrangler pages dev` + NVIDIA stub | every endpoint: auth, CSRF, role checks (viewer cannot write, outsiders get 404), lock rejects, approval flow, version restore |
| Worker | `node:test` + real ffmpeg | lease/heartbeat/complete, retry with backoff, animatic render produces a valid MP4 (ffprobe verified duration, streams, fps, resolution), stems export, subtitles |
| Concurrency/load | script firing N simultaneous render requests + 3 workers | no double-leasing, quotas respected, queue drains, failed jobs retried (requirement 17) |
| Security | tests + checklist | IDOR on every project route, upload type/size/magic-byte checks, rate limits, worker token scope, secrets never returned |
| Accessibility | axe-core in Playwright (later phase) | keyboard navigation, labels, contrast |

CI: GitHub Actions runs check + unit + API + worker tests on every push.

---

## 9. Security plan

- **Authentication:** reuse My AI Workspace auth (PBKDF2 hashes, session cookies, TOTP,
  recovery codes, lockout). Collaborators get real accounts via invite tokens (hashed, expiring).
- **Authorisation:** every `/film/*` route resolves `project_members` for the caller and checks
  the permission matrix below. Non-members get 404 (not 403) so private projects are not
  discoverable.

| Permission | director | screenwriter | editor | character_designer | voice_editor | viewer |
|---|---|---|---|---|---|---|
| read project | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| comment | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| edit story/screenplay | ✓ | ✓ | | | | |
| edit characters/costumes/locations | ✓ | | | ✓ | | |
| edit voices/dialogue audio | ✓ | | | | ✓ | |
| storyboards, shots, render | ✓ | | | | | |
| edit cut, QC, export | ✓ | | ✓ | | | |
| approve/lock/unlock | ✓ | own domain | own domain | own domain | own domain | |
| manage members, delete | owner + director | | | | | |

- **Locks:** enforced in the repository layer (`assertUnlocked`) for every write path, including
  department writers, so a model run can never overwrite a locked character or scene.
- **Workers:** per-worker random token (hashed at rest), scoped to `/worker/*`, may only touch
  jobs it currently leases; jobs run in a temp directory per job, deleted after upload; model
  runners are spawned as child processes with no app secrets in their environment.
- **Uploads:** size caps, MIME allow-list, magic-byte sniffing, image re-encode, filename
  discarded (keys are random), no SVG upload (XSS), audio/video probed with ffprobe on worker.
- **Rate limiting & abuse:** per-user and per-IP limits on auth, AI calls, render requests,
  community posting; daily quotas visible to the user.
- **Secrets:** Cloudflare encrypted secrets only (`wrangler pages secret put`); never in git,
  never returned by the API.
- **Audit trail:** approvals, locks, role changes, deletions, moderation actions, consent
  changes and model enable/disable are written to `audit_log`.
- **Privacy & law:** consent records for privacy policy, voice cloning and likeness; account
  deletion removes personal data and owned projects (with export first); data-retention
  defaults documented; India's DPDP Act 2023 and IT Rules intermediary obligations (grievance
  contact, takedown handling) inform the reporting/claims/appeals flows. Legal text is a
  template and must be reviewed by a lawyer before public launch.
- **Backups & DR:** D1 Time Travel (point-in-time restore, 30 days on paid, 7 days on free) plus
  a scheduled export of the database to the owner's storage; documented restore runbook.

---

## 10. Development roadmap

Each phase ships working, tested code; nothing is a mockup.

| Phase | Delivers | Requirements covered |
|---|---|---|
| P1 Core data model | migrations, repositories, versions, approvals, locks, roles, audit | 4, 5, 7, 10 (data), 17 (access control) |
| P2 Story intelligence | Fountain screenplay parser, validator (contradictions, unexplained changes, missing setups, arcs, act balance), LLM-assisted analysis | 3 |
| P3 AI departments + Director | Casting, AD, Acting, Cinematographer, Production/Costume design, Music & Sound, Editor, orchestrator state machine | 1, 2 (performance plan), 6 |
| P4 Continuity engine | character/costume/prop/environment continuity checks across scenes/episodes | 4, 5 |
| P5 Job queue + worker | lease/retry/pause/resume, hardware probe, CPU animatic renderer, TTS, mix plan, export presets | 8, 9, 11, 12 (detection), 15 |
| P6 QC department | 14 checks with honest `not_run`, severities, regeneration requests | 13 |
| P7 Studio UI | screens for every step with approval controls, i18n (English, Hindi first), a11y | 6, 7, 11, 18 |
| P8 Model Centre + infra | registry, licence gate, download approval, resource samples, quotas | 12, 15 |
| P9 Collaboration + notifications | invites, comments, notes, notifications | 10, 11 |
| P10 Legal + community + analytics | consents, reports, claims, appeals, community opt-in, event-based analytics | 14, 16, 19 |
| P11 GPU pipelines | Wan/LTX image-to-video, lip-sync, FLUX frames on T2+ workers | 2 (rendered motion) |
