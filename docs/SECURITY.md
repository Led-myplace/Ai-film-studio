# Security notes

See section 9 of [DESIGN.md](DESIGN.md) for the full plan. What the code enforces today:

- **Secrets live only in Cloudflare.** `NVIDIA_API_KEY` and `SETUP_CODE` are Cloudflare secrets. They are never sent to the browser, stored in the database or committed. `.dev.vars` is git-ignored. Worker tokens are shown once and only their SHA-256 hash is stored.
- **Access control.** Every project route checks membership and role permission on the server. Non-members get 404 (a private project's existence is not revealed). Viewers cannot edit; only owners can delete or manage the team. Admin routes require an administrator, and the last administrator cannot be removed or suspended.
- **Passwords** are hashed with PBKDF2-SHA256 with a per-user salt. Recovery codes are hashed and single-use. Optional TOTP second step.
- **Sessions** use an HttpOnly, Secure, SameSite=Strict cookie holding a random token; only its hash is stored. Suspending a user deletes their sessions.
- **CSRF**: every write needs the `x-csrf-token` header and a matching `Origin`.
- **Rate limiting**: login lockout per IP, limits on setup, registration, AI calls, comments and reports; daily fair-use quotas on renders and exports per user. Request bodies have size limits.
- **Uploads** are checked by file signature (magic bytes), never by name or declared type, with size limits. Worker outputs are checked the same way. Reference photos of real people require a recorded likeness consent.
- **Worker isolation**: workers authenticate with their own token, can only touch jobs they leased, and leases are taken with an atomic conditional update, so one job never runs on two workers. Expired leases return to the queue.
- **Model safety**: models are disabled until an administrator verifies the licence; large downloads need administrator approval; voice cloning needs recorded voice consent.
- **Audit log** of approvals, locks, role changes, admin actions, exports and backups.
- **Content Security Policy** (`public/_headers`) blocks the page from contacting other hosts and from being framed.
- **Backups**: Admin > Audit & backup exports the database as JSON (passwords, TOTP secrets and session tokens excluded). `wrangler d1 export` gives a full SQL backup (see DEPLOY.md). Backups are never published to the public repository.

Report a vulnerability by opening a private security advisory on the GitHub repository.
