import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';
import { bodyLimit } from 'hono/body-limit';
import { ensureSchema } from './migrate';
import type { AppEnv } from './env';
import { requireAuth } from './auth';
import { auth } from './routes/auth';
import { profile } from './routes/profile';
import { account } from './routes/account';
import { film } from './routes/film';
import { worker } from './routes/worker';
import { admin } from './routes/admin';
import { legal, TERMS } from './routes/legal';
import { community } from './routes/community';
import { chat } from './routes/chat';

export const app = new Hono<AppEnv>().basePath('/api');

app.use('*', secureHeaders({ crossOriginResourcePolicy: 'same-origin', referrerPolicy: 'same-origin' }));
app.use('*', async (c, next) => {
  await next();
  c.header('cache-control', c.res.headers.get('cache-control') ?? 'no-store');
});

// Reject oversized request bodies early (largest legit upload is ~20 MB of document text + file).
app.use('*', bodyLimit({ maxSize: 100 * 1024 * 1024, onError: (c) => c.json({ error: 'That request is too large (max 100 MB).', code: 'too_large' }, 413) }));

app.use('*', async (c, next) => {
  if (!c.env.DB) return c.json({ error: 'The database is not connected. Add a D1 binding named DB (see docs/DEPLOY.md).', code: 'db_not_configured' }, 503);
  try { await ensureSchema(c.env); } catch (e) {
    console.error('Schema setup failed', e);
    return c.json({ error: 'The database could not be prepared. Check the D1 binding and try again.', code: 'db_error' }, 503);
  }
  await next();
});

app.get('/health', (c) => c.json({ ok: true, time: new Date().toISOString() }));
app.get('/terms', (c) => c.json(TERMS)); // public: shown before sign-up
app.route('/auth', auth);
// Render workers use their own bearer tokens (not browser sessions).
app.route('/worker', worker);

// Everything below requires a signed-in session (+ CSRF token for writes).
app.use('/me/*', requireAuth);
app.use('/film/*', requireAuth);
app.use('/admin/*', requireAuth);
app.use('/legal/*', requireAuth);
app.use('/community/*', requireAuth);
app.use('/account/*', requireAuth);
app.use('/chat/*', requireAuth);

app.route('/me', profile);
app.route('/film', film);
app.route('/admin', admin);
app.route('/legal', legal);
app.route('/community', community);
app.route('/account', account);
app.route('/chat', chat);

app.notFound((c) => c.json({ error: 'Not found', code: 'not_found' }, 404));
app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  console.error('Unhandled error', err);
  return c.json({ error: 'Something went wrong on the server. Please try again.', code: 'server_error' }, 500);
});
