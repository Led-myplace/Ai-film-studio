# MY AI WORKSPACE

**Your Personal AI-Powered Productivity & Marketing Hub.** A private, single-owner web app that runs on free tiers: Cloudflare Pages + Pages Functions (API), Cloudflare D1 (database), and the NVIDIA API (AI models).

- Deploy guide: [docs/DEPLOY.md](docs/DEPLOY.md)
- Security notes: [docs/SECURITY.md](docs/SECURITY.md)
- Feature guide: [docs/FEATURES.md](docs/FEATURES.md)

## What's inside

| Area | Highlights |
| --- | --- |
| Account | First-run owner setup protected by a setup code, login with lockout, optional authenticator-app (TOTP) step and single-use recovery codes, session list and sign-out-everywhere |
| Profile | Name, title, bio, photo upload with crop/zoom/rotate, replace and remove |
| Dashboard | Editable welcome text, sections you can add, hide, rename and drag, 6+ quick actions, shortcuts, column layout, preview and reset |
| AI Assistant | Chat with history, copy, regenerate, clear, voice input, suggested prompts, memory, and routing chips that open the right module |
| Marketing | Content Studio, Content Calendar (month/week/day, drag to reschedule), SEO Assistant, Ads Assistant, Analytics (CSV import, manual entry, labelled demo data, charts, AI insights) |
| Personal | Tasks with Plan My Day, Email Assistant, Documents (PDF/DOCX/TXT summarize and ask), AI Memory with history, Research (live web retrieval with sources) |
| AI Studio | Custom AI modules (builder, runner, pin to sidebar), Prompt Studio (playground, compare, evaluate, library with versions, optimizer, 5 worked examples, JSON and intent tools, workflows), Saved Drafts |
| Customization | Sidebar order, labels, icons, groups, visibility; theme, accent colour, font size |
| Settings | Profile, appearance, AI (model list, test connection, temperature, length, system prompt), security, data export/import/delete, limits |

## Honesty rules built into the app

- If the NVIDIA API is not configured, rate-limited or down, the app says so. It never invents a reply.
- SEO and Ads tools never invent search volume, difficulty, rankings, backlinks or traffic. Output is labelled AI-generated, live-retrieved, user-provided or demo.
- Demo analytics data is labelled DEMO DATA everywhere it appears.
- The app does not post or schedule to social networks. The calendar is a planner.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars        # put your own NVIDIA key + a setup code here (never commit)
npm run build
npm run dev:api                       # API + built site on http://localhost:8788
npm run dev                           # optional: Vite hot reload on :5173, proxies /api to :8788
```

The database tables are created automatically on first request. `npm run db:migrate:local` does the same with wrangler.

## Tests

```bash
npm run check                         # schema embed check + TypeScript
npm run test:stub &                   # local fake NVIDIA server (tests only)
# set NVIDIA_BASE_URL=http://127.0.0.1:9911/v1 in .dev.vars, then:
npm run dev:api &
npm test                              # end-to-end API tests
```

If you change `migrations/*.sql`, run `npm run gen:schema` and commit `server/schema.generated.ts`.

## Project layout

```
functions/api/[[path]].ts   Pages Function entry, hands /api/* to the Hono app
server/                     API: auth, routes, NVIDIA client, storage, web retrieval
migrations/                 D1 schema (SQL)
src/                        React + TypeScript + Tailwind UI
tests/                      API tests and the local NVIDIA stub
public/_headers             Security headers (CSP etc.) for the static site
```
