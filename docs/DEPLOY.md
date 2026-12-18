# Deploying AI FILM STUDIO (free)

The website and API run on Cloudflare's free plans. Rendering runs on a computer you control (your PC, a spare laptop or a GPU server), so heavy video work costs nothing on Cloudflare. About 20 minutes.

## 1. Get a free NVIDIA API key

1. Go to <https://build.nvidia.com>, sign in, open any model page and choose **Get API Key** (starts with `nvapi-`).
2. Keep it private. **Never paste it into chat, GitHub or any file in this repo.** It goes into Cloudflare in step 4.

## 2. Create the database (Cloudflare D1)

1. Sign in to <https://dash.cloudflare.com>.
2. **Storage & Databases → D1 SQL Database → Create**, name it `ai-film-studio-db`.
3. Copy its **Database ID** (not a secret) and put it into `wrangler.toml` in place of `REPLACE_WITH_YOUR_D1_DATABASE_ID`. Commit to `main`.

Tables are created automatically on the first request.

## 3. Connect the GitHub repo to Cloudflare Pages

1. **Workers & Pages → Create → Pages → Import an existing Git repository**, pick `ai-film-studio`.
2. Production branch `main`, build command `npm run build`, output directory `dist`.
3. Save and deploy.

## 4. Add the secrets

In **Workers & Pages → ai-film-studio → Settings → Variables and Secrets** (Production, type **Secret**):

| Name | Value |
| --- | --- |
| `NVIDIA_API_KEY` | your `nvapi-...` key |
| `SETUP_CODE` | a long random phrase, needed once to create the administrator account |

Then **Deployments → Retry deployment**.

## 5. First run

1. Open your `*.pages.dev` URL, enter the `SETUP_CODE`, choose a username and password, save the recovery codes. This first account is the administrator.
2. **Administration → Model Centre → Seed register.** Every model starts disabled. Read each licence, press **Verify licence**, then **Enable** the ones you want. Start with `espeak-ng`, `builtin-synth` and `ffmpeg` (all free and commercial-safe).
3. **Administration → Workers → Add worker.** Copy the token (shown once).

## 6. Run a render worker

Requirements: Node.js 20+, ffmpeg. Recommended: espeak-ng. Optional: Python 3 with `kokoro` for better voices, Piper, Whisper, an NVIDIA GPU.

Linux (Debian/Ubuntu):

```bash
sudo apt install ffmpeg espeak-ng
git clone https://github.com/Led-myplace/ai-film-studio && cd ai-film-studio && npm install
AFS_API=https://<your-site>.pages.dev/api AFS_WORKER_TOKEN=<token> npm run worker
```

Windows (PowerShell, with ffmpeg and espeak-ng installed via `winget install ffmpeg` and the espeak-ng installer):

```powershell
$env:AFS_API="https://<your-site>.pages.dev/api"; $env:AFS_WORKER_TOKEN="<token>"; npm run worker
```

The worker reports its hardware (GPU, RAM, disk, installed tools) to the Model Centre. Options: `AFS_CONCURRENCY` (parallel jobs), `AFS_DATA_DIR`, `AFS_KEEP_LOCAL=1` (never upload media; files stay on the worker), `AFS_ONCE=1` (exit when the queue is empty).

Model files (for example Kokoro) are downloaded only after an administrator approves the download in the Model Centre.

## 7. Storage for renders

Without R2, finished files are stored in D1 (about 1.8 MB per file); larger files stay on the worker and the app tells you where. For full-length films enable R2 (10 GB free; Cloudflare asks for a payment method on the account): create bucket `ai-film-studio-files`, uncomment the `[[r2_buckets]]` block in `wrangler.toml`, push.

## 8. Backups

- **Administration → Audit & backup → Download backup** saves the database as JSON straight to your computer (passwords, TOTP secrets and session tokens are left out).
- Full SQL export from your own computer: `npx wrangler d1 export ai-film-studio-db --remote --output backup.sql` (after `npx wrangler login`). Keep backups private; do not commit them to this public repository.

## Free-tier limits (checked December 2026)

- Pages Functions / Workers free: 100,000 requests a day, 10 ms CPU per request.
- D1 free: 5 million rows read and 100,000 rows written a day, 5 GB storage.
- NVIDIA free access: limited starter credits and about 40 requests a minute per model. When they run out the app says AI is unavailable; rule-based departments keep working.
- The app's own fair-use limits (renders, exports and AI calls per day/hour) are in `server/film/policy.ts`.

## Troubleshooting

| Message | Fix |
| --- | --- |
| "The database is not connected" | `wrangler.toml` still has the placeholder ID. Fix it and redeploy. |
| "AI is not connected" | `NVIDIA_API_KEY` missing, or no redeploy after adding it. |
| Scenes stay "queued" | No worker is running, the project is paused, or the worker has no enabled text-to-speech model. Check Administration → Workers. |
| "Enable requires a verified licence" | Verify the model's licence in the Model Centre first. |
| QC shows "incomplete" | A check could not run (for example lip-sync on the animatic renderer). The app never shows "pass" for checks that did not run. |
