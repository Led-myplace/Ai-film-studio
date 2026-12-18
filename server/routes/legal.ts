/**
 * Legal, copyright and privacy: terms and rights explanation, consent records (privacy, AI
 * disclosure, voice cloning, likeness), content reports and copyright complaints, appeals.
 * Terms text is a template for review by a qualified lawyer before public launch.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { rateLimit } from '../auth';
import { body, fail, newId, now, parse } from '../util';
import { audit } from '../film/repo';

export const legal = new Hono<AppEnv>();
export const TERMS_VERSION = '2026-12-18';

export const TERMS = {
  version: TERMS_VERSION,
  ownership: [
    'You own the stories, screenplays, characters and films you create here. The platform does not claim ownership of your work.',
    'You give the platform only the limited permission it needs to store, process and (if you choose to publish) display your work. This permission ends when you delete the work or your account, except for copies in backups, which expire under the retention policy.',
    'Your rights are subject to third-party licences: AI models, voices, fonts and audio each have their own licence terms, recorded in the Model Register and attached to every export as an attribution manifest. Some models do not allow commercial use; the app blocks them for projects marked commercial.',
    'AI-generated material may not be protected by copyright in every country, and may resemble existing works. You are responsible for checking that your film does not infringe others’ rights before you publish or sell it.',
  ],
  aiDisclosure: 'Films made here contain AI-generated images, video, voices and music. Exports carry an "AI-generated content" note in their metadata and credits. Please keep this disclosure when you publish.',
  consentKinds: {
    terms: 'I accept the terms of use.',
    privacy: 'I agree to the privacy policy: my account data and projects are stored to provide the service, are never sold, and I can export or delete them at any time.',
    ai_disclosure: 'I will disclose that my published films contain AI-generated content.',
    voice_clone: 'I am the person whose voice will be cloned, or I hold their written permission, and they agree to their voice being synthesised for this project.',
    likeness: 'I am the person in this image, or I hold their written permission to use their likeness for an AI character.',
    community: 'I want to join the optional creator community and agree to the community guidelines.',
  },
  privacy: {
    controller: 'The operator of this installation (see Settings > About).',
    data: ['Account: username, display name, password hash, optional 2-step secret', 'Projects you create and the files generated for them', 'Comments, approvals and audit records needed for collaboration and security', 'Technical logs: IP address for rate limiting and sign-in protection'],
    rights: 'Access and export your data (Settings > Data), correct it, delete it (Settings > Delete account), withdraw consents (Legal > Consents), and complain to the grievance officer. These follow India’s Digital Personal Data Protection Act, 2023 and comparable laws.',
  },
  retention: [
    { data: 'Projects and renders', period: 'Until you delete them. Projects idle for 180 days are archived (not deleted) and can be restored.' },
    { data: 'Deleted projects and accounts', period: 'Removed immediately from the live database; removed from backups within 30 days.' },
    { data: 'Sessions', period: '14 days after last use.' },
    { data: 'Worker resource samples', period: '7 days.' },
    { data: 'Audit log and moderation records', period: '3 years, for security and legal obligations (personal details minimised).' },
  ],
  grievance: 'Grievances and copyright complaints: use Legal > Report or the report button on any public page. We acknowledge within 24 hours and resolve within 15 days, as required for intermediaries under India’s IT Rules, 2021.',
  community: ['No sexual content involving minors, no non-consensual intimate imagery, no deepfakes of real people without consent, no hate or harassment, no content inciting violence, no copyright infringement.', 'Community participation is optional; private projects are never shown publicly.'],
};

legal.get('/terms', (c) => c.json(TERMS));

legal.get('/consents', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM consents WHERE user_id = ? ORDER BY granted_at DESC').bind(c.get('user').id).all();
  return c.json({ consents: results, version: TERMS_VERSION });
});

legal.post('/consents', async (c) => {
  const u = c.get('user');
  const input = parse(z.object({ kind: z.enum(['terms', 'privacy', 'ai_disclosure', 'voice_clone', 'likeness', 'community']), subject: z.string().trim().max(120).default(''), statement: z.string().trim().max(2000).default(''), agree: z.literal(true) }), await body(c.req));
  if ((input.kind === 'voice_clone' || input.kind === 'likeness') && !input.subject) fail(400, 'Name the person whose voice or likeness this consent covers.', 'validation');
  const id = newId('cns_');
  await c.env.DB.prepare('INSERT INTO consents (id, user_id, kind, subject, statement, doc_version, granted_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, u.id, input.kind, input.subject, input.statement || TERMS.consentKinds[input.kind], TERMS_VERSION, now()).run();
  await audit(c.env, u.id, null, 'consent.grant', input.kind, id, input.subject);
  return c.json({ id });
});

legal.delete('/consents/:id', async (c) => {
  const u = c.get('user');
  const r = await c.env.DB.prepare('UPDATE consents SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').bind(now(), c.req.param('id'), u.id).run();
  if (!r.meta.changes) fail(404, 'Consent not found.', 'not_found');
  await audit(c.env, u.id, null, 'consent.revoke', 'consent', c.req.param('id'));
  return c.json({ ok: true, note: 'Withdrawn. Characters that depend on this consent can no longer be rendered with the cloned voice or likeness.' });
});

legal.post('/reports', async (c) => {
  const u = c.get('user');
  const rl = await rateLimit(c.env, `report:${u.id}`, 20, 3600_000);
  if (!rl.ok) fail(429, 'Too many reports in a short time.', 'rate_limited');
  const input = parse(z.object({
    kind: z.enum(['inappropriate', 'copyright', 'privacy', 'other']), targetKind: z.enum(['project', 'public_comment', 'user', 'playlist']), targetId: z.string().max(60),
    reason: z.string().trim().min(3).max(200), details: z.string().trim().max(5000).default(''), claimantContact: z.string().trim().max(300).default(''),
    goodFaith: z.boolean().optional(),
  }), await body(c.req));
  if (input.kind === 'copyright' && (!input.claimantContact || !input.goodFaith)) fail(400, 'Copyright complaints need your contact details and a good-faith statement.', 'validation');
  const id = newId('rep_');
  await c.env.DB.prepare('INSERT INTO content_reports (id, reporter_id, kind, target_kind, target_id, reason, details, claimant_contact, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, u.id, input.kind, input.targetKind, input.targetId, input.reason, input.details, input.claimantContact, now()).run();
  const admins = await c.env.DB.prepare('SELECT id FROM users WHERE is_admin = 1').all<{ id: string }>();
  for (const a of admins.results) await c.env.DB.prepare('INSERT INTO notifications (id, user_id, kind, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(newId('ntf_'), a.id, 'report', `New ${input.kind} report`, input.reason, '/admin/moderation', now()).run();
  return c.json({ id, message: 'Thank you. The report was received and will be reviewed.' });
});

legal.get('/appeals', async (c) => {
  const u = c.get('user');
  const { results } = await c.env.DB.prepare('SELECT * FROM appeals WHERE user_id = ? ORDER BY created_at DESC').bind(u.id).all();
  const { results: actions } = await c.env.DB.prepare('SELECT action, reason, created_at, expires_at FROM account_actions WHERE user_id = ? ORDER BY created_at DESC').bind(u.id).all();
  return c.json({ appeals: results, accountActions: actions });
});

legal.post('/appeals', async (c) => {
  const u = c.get('user');
  const input = parse(z.object({ subjectKind: z.enum(['account', 'project', 'public_comment']), subjectId: z.string().max(60), statement: z.string().trim().min(10).max(5000) }), await body(c.req));
  const open = await c.env.DB.prepare("SELECT id FROM appeals WHERE user_id = ? AND subject_id = ? AND status = 'open'").bind(u.id, input.subjectId).first();
  if (open) fail(409, 'You already have an open appeal for this.', 'exists');
  const id = newId('apl_');
  await c.env.DB.prepare('INSERT INTO appeals (id, user_id, subject_kind, subject_id, statement, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, u.id, input.subjectKind, input.subjectId, input.statement, now()).run();
  return c.json({ id });
});
