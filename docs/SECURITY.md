# Security notes

- **Secrets live only in Cloudflare.** `NVIDIA_API_KEY` and `SETUP_CODE` are Cloudflare secrets read by the server function. They are never sent to the browser, stored in the database, or committed. `.dev.vars` is git-ignored.
- **All AI calls go through the server.** The browser talks only to `/api/*` on the same origin. The CSP (`public/_headers`) blocks the page from contacting any other host.
- **Passwords** are hashed with PBKDF2-SHA256 (100,000 iterations, per-user salt). Recovery codes are hashed and single-use.
- **Sessions** use an HttpOnly, Secure, SameSite=Strict cookie holding a random token; only its SHA-256 hash is stored. Sessions expire after 14 days of inactivity and can be revoked in Settings.
- **CSRF**: every write needs the `x-csrf-token` header and a matching `Origin`.
- **Brute force**: 5 failed logins lock that IP for 15 minutes. AI and research endpoints are rate-limited.
- **Owner setup** requires the `SETUP_CODE` and only works while no account exists.
- **Optional 2-step login** with any authenticator app (TOTP).
- **Memory** refuses entries that look like passwords, API keys or tokens.
- **Custom modules and prompts** are only ever sent to the NVIDIA model as text. No user-supplied code runs on the server.
- **Web retrieval** only fetches public http(s) URLs; private, local and metadata addresses are blocked.
- **Uploads** are checked by file signature (images, PDF, DOCX, TXT) and size; request bodies over 25 MB are rejected.
- **No public data endpoints.** Every route except health, setup status and login requires a session.
