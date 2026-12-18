// End-to-end API tests. Run against `wrangler pages dev` with the NVIDIA stub:
//   node tests/nvidia-stub.mjs &  npx wrangler pages dev dist --port 8788 &  BASE=http://localhost:8788 node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.BASE || 'http://localhost:8788';
const STUB = process.env.STUB || 'http://127.0.0.1:9911';
const SETUP_CODE = process.env.SETUP_CODE || 'local-setup-code-123';
const PW = 'Sup3rSecretPass!';
let cookie = '';
let csrf = '';

async function api(path, { method = 'GET', json, form, raw, headers = {}, noCsrf } = {}) {
  const h = { ...headers };
  if (cookie) h.cookie = cookie;
  if (method !== 'GET' && csrf && !noCsrf) h['x-csrf-token'] = csrf;
  let bodyInit;
  if (json !== undefined) { h['content-type'] = 'application/json'; bodyInit = JSON.stringify(json); }
  if (form) bodyInit = form;
  if (raw !== undefined) bodyInit = raw;
  const res = await fetch(BASE + '/api' + path, { method, headers: h, body: bodyInit });
  const sc = res.headers.get('set-cookie');
  if (sc) {
    const m = /maw_session=([^;]*)/.exec(sc);
    if (m) cookie = m[1] ? `maw_session=${m[1]}` : '';
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.arrayBuffer();
  return { status: res.status, data, headers: res.headers };
}

const PNG = Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D49444154789C6360000002000154A24F5D0000000049454E44AE426082', 'hex');

test('setup, auth and security', async () => {
  let r = await api('/auth/status');
  assert.equal(r.status, 200);
  assert.equal(r.data.setupRequired, true);
  r = await api('/data/tasks');
  assert.equal(r.status, 401, 'protected route requires auth');
  r = await api('/auth/setup', { method: 'POST', json: { username: 'owner', password: PW, displayName: 'Owner', setupCode: 'wrong' } });
  assert.equal(r.status, 403, 'wrong setup code rejected');
  r = await api('/auth/setup', { method: 'POST', json: { username: 'owner', password: 'short', displayName: 'Owner', setupCode: SETUP_CODE } });
  assert.equal(r.status, 400, 'weak password rejected');
  r = await api('/auth/setup', { method: 'POST', json: { username: 'owner', password: PW, displayName: 'Owner', setupCode: SETUP_CODE } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.recoveryCodes.length, 8);
  globalThis.recovery = r.data.recoveryCodes;
  csrf = r.data.csrf;
  r = await api('/auth/setup', { method: 'POST', json: { username: 'xx2', password: PW, displayName: 'X', setupCode: SETUP_CODE } });
  assert.equal(r.status, 409, 'second owner cannot be created');
  r = await api('/auth/me');
  assert.equal(r.data.user.username, 'owner');
  // CSRF required on writes
  r = await api('/data/tasks', { method: 'POST', json: { title: 'x' }, noCsrf: true });
  assert.equal(r.status, 403);
  // Cross-origin blocked
  r = await api('/data/tasks', { method: 'POST', json: { title: 'x' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  // Logout then login
  r = await api('/auth/logout', { method: 'POST' });
  r = await api('/auth/me');
  assert.equal(r.status, 401);
  r = await api('/auth/login', { method: 'POST', json: { username: 'owner', password: 'wrong-password1' } });
  assert.equal(r.status, 401);
  r = await api('/auth/login', { method: 'POST', json: { username: 'OWNER', password: PW } });
  assert.equal(r.status, 200);
  csrf = r.data.csrf;
});

test('profile, avatar and settings persist', async () => {
  let r = await api('/me/profile', { method: 'PUT', json: { displayName: 'Manish', title: 'Digital Marketer', bio: 'Hello' } });
  assert.equal(r.status, 200);
  const fd = new FormData();
  fd.append('file', new Blob([PNG], { type: 'image/png' }), 'a.png');
  r = await api('/me/profile/avatar', { method: 'POST', form: fd });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('/me/profile/avatar');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  // Reject fake image
  const bad = new FormData();
  bad.append('file', new Blob([Buffer.from('<svg></svg>')], { type: 'image/png' }), 'evil.png');
  r = await api('/me/profile/avatar', { method: 'POST', form: bad });
  assert.equal(r.status, 415);
  r = await api('/me/profile/avatar', { method: 'DELETE' });
  assert.equal(r.status, 200);
  r = await api('/auth/me');
  assert.equal(r.data.user.avatarUrl, null);
  assert.equal(r.data.user.displayName, 'Manish');

  r = await api('/me/settings', { method: 'PUT', json: { theme: 'light', ai: { temperature: 0.2 } } });
  assert.equal(r.status, 200);
  r = await api('/me/settings');
  assert.equal(r.data.settings.theme, 'light');
  assert.equal(r.data.settings.ai.temperature, 0.2);
  assert.equal(r.data.settings.ai.memoryEnabled, true);
  r = await api('/me/layout', { method: 'PUT', json: { version: 1, sections: [{ id: 'x', title: 'Custom' }] } });
  assert.equal(r.status, 200);
  r = await api('/me/settings');
  assert.equal(r.data.layout.sections[0].title, 'Custom');
});

test('CRUD: tasks, drafts, calendar, memories, modules, prompts', async () => {
  let r = await api('/data/tasks', { method: 'POST', json: { title: 'Write blog', priority: 'high', dueDate: '2026-12-20' } });
  assert.equal(r.status, 201);
  const id = r.data.item.id;
  r = await api(`/data/tasks/${id}`, { method: 'PUT', json: { status: 'done' } });
  assert.equal(r.data.item.status, 'done');
  assert.ok(r.data.item.completedAt);
  r = await api('/data/tasks?q=blog');
  assert.equal(r.data.items.length, 1);
  r = await api('/data/tasks', { method: 'POST', json: { title: '' } });
  assert.equal(r.status, 400);
  r = await api('/data/drafts', { method: 'POST', json: { kind: 'social', platform: 'LinkedIn', title: 't', content: 'c' } });
  assert.equal(r.status, 201);
  r = await api('/data/calendar', { method: 'POST', json: { title: 'Post', date: '2026-12-22', platform: 'Instagram' } });
  assert.equal(r.status, 201);
  r = await api('/data/calendar?from=2026-12-01&to=2026-12-31');
  assert.equal(r.data.items.length, 1);
  r = await api('/data/memories', { method: 'POST', json: { kind: 'preference', title: 'Brand voice', content: 'Friendly brand voice for marketing posts' } });
  assert.equal(r.status, 201);
  r = await api('/data/memories', { method: 'POST', json: { title: 'key', content: 'my api_key = abc' } });
  assert.equal(r.status, 400, 'secrets refused in memory');
  r = await api('/memory-history'.replace('/', '/data/'));
  assert.ok(r.data.items.length >= 1);
  r = await api('/data/modules', {
    method: 'POST',
    json: { name: 'Business Research Assistant', instructions: 'Research business topics and give recommendations.', fields: [{ key: 'topic', label: 'Topic', type: 'text', required: true }] },
  });
  assert.equal(r.status, 201);
  globalThis.moduleId = r.data.item.id;
  r = await api('/data/prompts', { method: 'POST', json: { name: 'P', content: 'v1' } });
  const pid = r.data.item.id;
  await api(`/data/prompts/${pid}`, { method: 'PUT', json: { content: 'v2' } });
  r = await api(`/data/prompts/${pid}/versions`);
  assert.equal(r.data.items.length, 2);
});

test('AI endpoints via NVIDIA proxy', async () => {
  let r = await api('/ai/chat', { method: 'POST', json: { message: 'Write an email about marketing posts' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.message.content, /STUB REPLY/);
  assert.equal(r.data.message.meta.route.id, 'email');
  assert.ok(r.data.message.meta.usedMemories.length >= 1, 'memory retrieved');
  const conv = r.data.conversationId;
  r = await api('/ai/chat', { method: 'POST', json: { conversationId: conv, regenerate: true } });
  assert.equal(r.status, 200);
  r = await api(`/data/conversations/${conv}`);
  assert.equal(r.data.messages.length, 2);
  r = await api('/ai/tool/social', { method: 'POST', json: { action: 'post', platform: 'LinkedIn', topic: 'AI' } });
  assert.equal(r.status, 200);
  r = await api('/ai/tool/calendar_suggest', { method: 'POST', json: { month: '2027-01', platforms: ['Instagram'] } });
  assert.equal(r.data.output.items[0].date, '2027-01-05');
  r = await api('/ai/tool/nope', { method: 'POST', json: {} });
  assert.equal(r.status, 400);
  r = await api(`/ai/modules/${globalThis.moduleId}/run`, { method: 'POST', json: {} });
  assert.equal(r.status, 400, 'required field enforced');
  r = await api(`/ai/modules/${globalThis.moduleId}/run`, { method: 'POST', json: { topic: 'EV market' } });
  assert.equal(r.status, 200);
  r = await api('/ai/classify', { method: 'POST', json: { text: 'email my boss' } });
  assert.equal(r.data.route.id, 'email');
  r = await api('/ai/prompt/optimize', { method: 'POST', json: { prompt: 'write post' } });
  assert.equal(r.data.optimizedPrompt, 'Better prompt');
  r = await api('/ai/workflow/run', { method: 'POST', json: { input: 'x', steps: [{ name: 'a', prompt: '{{input}}' }, { name: 'b', prompt: 'prev {{previous}}' }] } });
  assert.equal(r.data.completed, true);
  assert.match(r.data.steps[1].prompt, /STUB REPLY/);
  r = await api('/ai/models');
  assert.ok(r.data.models.includes('stub/model'));
  // Error mapping: upstream 429 surfaces as a real error, not a fake success
  await fetch(STUB + '/__mode', { method: 'POST', body: '429' });
  r = await api('/ai/chat', { method: 'POST', json: { message: 'hello' } });
  assert.equal(r.status, 429);
  assert.equal(r.data.code, 'ai_rate_limited');
  await fetch(STUB + '/__mode', { method: 'POST', body: '500' });
  r = await api('/ai/tool/rewrite', { method: 'POST', json: { text: 'hi' } });
  assert.equal(r.status, 502);
  await fetch(STUB + '/__mode', { method: 'POST', body: 'ok' });

  // Retired model (HTTP 410): the app switches to a working model and says so; it never fakes a reply.
  r = await api('/me/settings', { method: 'PUT', json: { ai: { model: 'meta/llama-3.3-70b-instruct' } } });
  assert.equal(r.status, 200);
  r = await api('/ai/test', { method: 'POST', json: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.model, 'openai/gpt-oss-120b');
  assert.equal(r.data.requestedModel, 'meta/llama-3.3-70b-instruct');
  assert.match(r.data.notice, /unavailable.*end of life/i);
  r = await api('/ai/models');
  assert.ok(!r.data.models.includes('meta/llama-3.3-70b-instruct'), 'retired model hidden from picker');
  r = await api('/ai/status');
  assert.ok(r.data.retiredModels.some((m) => m.id === 'meta/llama-3.3-70b-instruct'));
  // Every model retired: a clear error naming the real cause.
  await fetch(STUB + '/__mode', { method: 'POST', body: 'all410' });
  r = await api('/ai/tool/rewrite', { method: 'POST', json: { text: 'hi' } });
  assert.equal(r.status, 502);
  assert.equal(r.data.code, 'ai_model_retired');
  assert.match(r.data.error, /retired.*HTTP 410/);
  await fetch(STUB + '/__mode', { method: 'POST', body: 'ok' });
  r = await api('/me/settings', { method: 'PUT', json: { ai: { model: '' } } });
  r = await api('/ai/tool/rewrite', { method: 'POST', json: { text: 'hi' } });
  assert.equal(r.status, 200, 'recovers once NVIDIA serves the model again');
});

test('documents and analytics', async () => {
  const fd = new FormData();
  fd.append('file', new Blob(['Meeting notes. Action: send proposal by Friday.'], { type: 'text/plain' }), 'notes.txt');
  fd.append('text', 'Meeting notes. Action: send proposal by Friday.');
  let r = await api('/documents', { method: 'POST', form: fd });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const did = r.data.id;
  r = await api('/documents/search?q=proposal');
  assert.equal(r.data.items.length, 1);
  r = await api(`/documents/${did}/ai`, { method: 'POST', json: { action: 'actions' } });
  assert.equal(r.status, 200);
  r = await api(`/documents/${did}/file`);
  assert.equal(r.status, 200);
  const fake = new FormData();
  fake.append('file', new Blob(['not a pdf'], { type: 'application/pdf' }), 'x.pdf');
  fake.append('text', 'x');
  r = await api('/documents', { method: 'POST', form: fake });
  assert.equal(r.status, 415);

  r = await api('/analytics/datasets/demo', { method: 'POST' });
  assert.equal(r.status, 201);
  r = await api('/analytics/datasets');
  assert.equal(r.data.items[0].source, 'demo');
  r = await api('/analytics/datasets', { method: 'POST', json: { name: 'CSV', source: 'csv', rows: [{ date: '2026-12-01', channel: 'IG', impressions: '100', clicks: 5 }] } });
  assert.equal(r.status, 201);
  r = await api(`/analytics/datasets/${r.data.id}/insights`, { method: 'POST', json: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.dataSource, 'csv');
});

test('research URL guard', async () => {
  let r = await api('/research/page', { method: 'POST', json: { url: 'http://127.0.0.1/admin' } });
  assert.equal(r.status, 400);
  r = await api('/research/page', { method: 'POST', json: { url: 'file:///etc/passwd' } });
  assert.equal(r.status, 400);
});

test('export, import, password change, recovery, TOTP', async () => {
  let r = await api('/account/export');
  assert.equal(r.status, 200);
  const exported = r.data;
  assert.ok(!JSON.stringify(exported).includes('password_hash'), 'no password hash in export');
  r = await api('/account/import', { method: 'POST', raw: JSON.stringify(exported), headers: { 'content-type': 'application/json' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.imported.tasks, 1);
  r = await api('/auth/otp/setup', { method: 'POST' });
  assert.match(r.data.uri, /^otpauth:/);
  r = await api('/auth/otp/enable', { method: 'POST', json: { code: '000000' } });
  assert.equal(r.status, 400);
  r = await api('/auth/password', { method: 'POST', json: { currentPassword: PW, newPassword: 'An0therGoodPass' } });
  assert.equal(r.status, 200);
  await api('/auth/logout', { method: 'POST' });
  r = await api('/auth/recover', { method: 'POST', json: { username: 'owner', recoveryCode: globalThis.recovery[0], newPassword: 'Recovered123pass' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.remainingCodes, 7);
  r = await api('/auth/recover', { method: 'POST', json: { username: 'owner', recoveryCode: globalThis.recovery[0], newPassword: 'Recovered123pass' } });
  assert.equal(r.status, 401, 'recovery code single use');
  r = await api('/auth/login', { method: 'POST', json: { username: 'owner', password: 'Recovered123pass' } });
  assert.equal(r.status, 200);
  csrf = r.data.csrf;
});
