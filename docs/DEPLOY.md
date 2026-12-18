# Deploying MY AI WORKSPACE (free)

Everything here uses free plans. Nothing needs a credit card. You'll end up with a URL like `https://my-ai-workspace.pages.dev` that redeploys automatically whenever `main` changes on GitHub.

Time needed: about 15 minutes.

## 1. Get a free NVIDIA API key

1. Go to <https://build.nvidia.com> and sign in or create a free account.
2. Open any model page and choose **Get API Key**. It starts with `nvapi-`.
3. Keep it somewhere safe. **Do not paste it into chat, GitHub, or any file in this repo.** You'll put it into Cloudflare in step 4.

## 2. Create the database (Cloudflare D1)

1. Sign in to <https://dash.cloudflare.com> (free account).
2. Go to **Storage & Databases → D1 SQL Database → Create**.
3. Name it `my-ai-workspace-db` and create it.
4. Copy the **Database ID** shown on the database page (a long ID like `1a2b3c4d-...`). It is not a secret.
5. Put it into `wrangler.toml` in GitHub: open the file on github.com, click the pencil, replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` with your ID, and commit to `main`. (Or send the ID to Claude and it will commit it.)

You do **not** need to create tables. The app creates them on its first request.

## 3. Connect the GitHub repo to Cloudflare Pages

1. In the Cloudflare dashboard go to **Workers & Pages → Create** and choose the **Pages** option, then **Import an existing Git repository** (wording may vary slightly).
2. Connect GitHub and pick `my-ai-workspace`.
3. Build settings:
   - Production branch: `main`
   - Framework preset: `None` (or Vite)
   - Build command: `npm run build`
   - Build output directory: `dist`
4. Save and deploy. The first build takes 1 to 2 minutes.

Bindings (the `DB` database, the default model) come from `wrangler.toml`, so you don't set them in the dashboard.

## 4. Add the two secrets

In **Workers & Pages → my-ai-workspace → Settings → Variables and Secrets**, for **Production**, add as type **Secret** (encrypted):

| Name | Value |
| --- | --- |
| `NVIDIA_API_KEY` | your `nvapi-...` key |
| `SETUP_CODE` | a long random phrase you choose (needed once, to create your owner account) |

Then go to **Deployments** and **Retry deployment** (secrets apply to new deployments).

## 5. First run

1. Open `https://my-ai-workspace.pages.dev` (or the URL Cloudflare shows).
2. Enter your `SETUP_CODE`, choose a username and a password (at least 10 characters, with letters and numbers).
3. Save the recovery codes it shows you.
4. Go to **Settings → AI → Test connection** to confirm NVIDIA works.
5. Optional: **Settings → Security** to turn on an authenticator app.

After the owner account exists, the setup screen is closed for good. You may delete the `SETUP_CODE` secret.

## Optional: R2 for larger files

Without R2, photos and uploaded files are stored in D1 (up to about 1.8 MB each). R2 gives 10 GB free but Cloudflare asks for a payment method to enable it. If you choose to, create bucket `my-ai-workspace-files`, uncomment the `[[r2_buckets]]` block in `wrangler.toml`, and push.

## Free-tier limits (checked December 2026)

- Pages Functions / Workers free: 100,000 requests a day, 10 ms CPU per request.
- D1 free: 5 million rows read and 100,000 rows written a day, 5 GB storage; resets 00:00 UTC.
- Pages free: 500 builds a month.
- NVIDIA free access: limited starter credits and about 40 requests a minute per model. When they run out, the app shows a clear "AI unavailable" message.
- No uptime guarantee. Free plans can change their terms.

## Troubleshooting

| Message in the app | Fix |
| --- | --- |
| "The database is not connected" | `wrangler.toml` still has the placeholder ID, or the build ran before you changed it. Fix the ID and redeploy. |
| "AI is not connected" banner | `NVIDIA_API_KEY` secret is missing, or you didn't redeploy after adding it. |
| "NVIDIA has retired the model" |  NVIDIA retired it (HTTP 410). The app normally switches to a working model by itself; if every candidate fails, choose another model in Settings → AI. |
| "NVIDIA rejected the API key" | Key typo or revoked. Create a new key and update the secret. |
| "SETUP_CODE secret is not set" | Add the `SETUP_CODE` secret and redeploy. |
| Locked out, forgot password | Use a recovery code on the login screen ("Forgot password? Use a recovery code"). |
