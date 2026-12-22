# AI FILM STUDIO

A free, open-source AI film production system. You write (or paste) a screenplay, or let the AI Writer draft one; a team of production departments casts it, plans every scene, directs the performances, scores and mixes it, and a render worker on your own computer turns it into a finished film with subtitles, dual-language audio, posters, trailers and credits. Every step can be approved, rejected, edited, regenerated, locked and restored.

- Design documents (architecture, department diagram, schema, API, model and licence register, hardware matrix, infrastructure report, testing strategy, security plan, roadmap): [docs/DESIGN.md](docs/DESIGN.md)
- Deploy guide (free tiers) and render worker setup: [docs/DEPLOY.md](docs/DEPLOY.md)
- Security notes: [docs/SECURITY.md](docs/SECURITY.md)

## What works today

| Area | Highlights |
| --- | --- |
| Story intelligence | Fountain/plain screenplay import, AI Writer, 3-act structure, character arcs, twists, flashbacks, foreshadowing, cliffhangers, plot-hole and continuity checks before anything renders, issues you can fix or dismiss |
| Production departments | Casting, Assistant Director (schedule), Acting Director, Cinematographer, Production Designer, Costume Designer, Music & Sound, Film Editor, all reporting to the Film Director; plans are versioned and lockable. The departments are rule-based code; the language model (NVIDIA API) is used by the AI Writer, the AI script review, AI casting and dialogue translation |
| Performance | Eyes, blinking, brows, mouth, breathing, hands, head, posture, walking, sit/stand, reactions, pauses, crying, laughter, shock, nervous gestures, per-character acting styles, listener reactions, scene-level performance controller |
| Continuity | Character identity database (approved designs are never silently replaced), costumes, locations, props, cross-scene continuity checks |
| Approvals | Approve, reject, edit, regenerate, lock, restore any version; locks are enforced by the API (HTTP 423); storyboard approval is required before rendering |
| Renderers | **3D storybook**: one AI picture per shot from NVIDIA's hosted FLUX image models (same server-side key, counts against the AI fair-use limit, cached on the worker so re-renders are free), moved with the cinematographer's planned camera (push-in, pull-out, pan, tilt, crane, drift) and cut to the editor's timeline. **Animatic**: 2D characters drawn in code, works offline |
| Audio | Dialogue (espeak-ng, Kokoro, Piper; XTTS only with recorded voice consent), generated music, ambience and foley, sidechain ducking, EBU R128 loudness, true-peak limiting, stems, subtitles, dual-language tracks |
| Export | MP4, MKV, WebM; 16:9, 9:16, 1:1, 4:3, custom; 24/25/30/60 fps; 720p/1080p+; posters, thumbnails, trailers, credits, title cards, soft or burned subtitles, platform presets, stems zip, manifest with AI disclosure |
| Quality control | 14 checks on real measurements (ffprobe, black/freeze/silence detection, loudness). Checks that could not run are shown as "not run", and a scene never shows "pass" unless every check actually ran |
| Collaboration | Roles (owner, director, screenwriter, editor, character designer, voice editor, viewer), invitations, comments, version history, approval history, audit log |
| Production | Job queue with pause and resume, real-time progress, retries with backoff, notifications |
| Model Centre | Licence register, hardware detection, models start disabled until an administrator verifies the licence; commercial projects only use commercially licensed models; nothing large downloads without approval |
| Legal and privacy | Likeness and voice-cloning consents, copyright and content reports with appeals, data export, account deletion, retention settings; the platform never claims ownership of your films |
| Community (optional) | Public project pages, creator pages, playlists, moderation |
| Admin | Users, workers, infrastructure and fair-use monitoring, analytics from real database events only, database backup export |
| Accessibility | English and Hindi interface (independent of the film's language), font sizes, high contrast, reduced motion, keyboard navigation, captions |

Basic functionality is free and never requires payment.

## Honest limits

- The **3D storybook** renderer moves the camera over AI stills: characters do not walk or move their lips. Character looks come from text descriptions, so faces can drift a little between shots. It needs NVIDIA_API_KEY on the server and a worker of this version; some free NVIDIA accounts cannot use FLUX.2, and the server then falls back to FLUX.1 [schnell] (square pictures, cropped). If no picture can be made, the scene is rendered as an animatic and the render says so.
- The **animatic** renderer draws 2D characters on a designed set, cut by the editor's decisions, with real audio. Real motion needs an AI video model (see the Model Centre and the hardware matrix in the design document).
- There is no AI video model runner yet. Wan 2.2 and LTX-Video are listed in the Model Centre licence register only, and the "AI video" renderer option stays unavailable until a worker reports a real video runner. A GPU alone does not make a worker a video generator.
- Without an R2 bucket, files over 1.8 MB stay on the render worker's disk and cannot be downloaded from the app.
- Lip-sync accuracy is not measured by the built-in renderer, so QC reports it as "not run" and the scene shows "incomplete" rather than "pass".
- For natural voices install Kokoro on the render worker (`pip install kokoro soundfile`); without it the worker falls back to espeak-ng, which sounds robotic.
- AI writing, validation, translation and storybook pictures use the NVIDIA API (free key). Without a key the rule-based departments still work and AI features say they are unavailable.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars        # your NVIDIA key + a setup code (never commit this file)
npm run build
npm run dev:api                       # API + built site on http://localhost:8788
npm run dev                           # optional: Vite hot reload on :5173, proxies /api to :8788
```

Render worker (needs Node 20+ and ffmpeg; espeak-ng recommended):

```bash
AFS_API=http://localhost:8788/api AFS_WORKER_TOKEN=<token from Admin > Workers> npm run worker
```

## Tests

```bash
npm run check                         # schema embed check + TypeScript
npm run test:unit                     # film engines (story, casting, performance, QC, ...)
npm run test:worker                   # real renders and exports with ffmpeg
npm run test:stub &                   # local fake NVIDIA server (tests only)
# with NVIDIA_BASE_URL=http://127.0.0.1:9911/v1 in .dev.vars:
npm run db:reset:local && npm run dev:api &
npm test                              # end-to-end: 12 scenarios incl. concurrent workers and a real render
```

If you change `migrations/*.sql`, run `npm run gen:schema` and commit `server/schema.generated.ts`.

## Project layout

```
functions/api/[[path]].ts   Pages Function entry, hands /api/* to the Hono app
server/film/                Film engines: story, casting, performance, continuity, departments, director, QC, policy
server/routes/              API: auth, film, worker, admin, legal, community, account
migrations/                 D1 schema (SQL)
worker/                     Render worker: hardware probe, animatic renderer, TTS, mixing, measurement, export
src/                        React + TypeScript + Tailwind UI
tests/                      Unit, worker and end-to-end tests, local NVIDIA stub
docs/                       Design, deploy and security documents
```

## Licence

MIT. Films you make are yours. Third-party AI models keep their own licences; the Model Centre records them.
