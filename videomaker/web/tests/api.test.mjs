// Runs the real API in Cloudflare's local runtime (D1 and KV included) with a stand-in for the PC program.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { readPrompt } from '../server/shared.ts';

const PORT = 8790 + Math.floor(Math.random() * 100), BASE = `http://localhost:${PORT}/api`, CODE = 'test-setup-code';
const state = mkdtempSync(join(tmpdir(), 'pr-')), W = 'node_modules/wrangler/bin/wrangler.js';
let proc, TOKEN, first;
before(async () => {
  mkdirSync('dist', { recursive: true });
  proc = spawn('node', [W, 'dev', '--port', String(PORT), '--persist-to', state, '--var', `SETUP_CODE:${CODE}`], { stdio: 'pipe', detached: process.platform !== 'win32' });
  let out = ''; proc.stdout.on('data', (d) => (out += d)); proc.stderr.on('data', (d) => (out += d));
  for (let i = 0; i < 90; i++) { try { if ((await fetch(`http://localhost:${PORT}/`)).status) { first = Promise.all(Array.from({ length: 8 }, () => fetch(`${BASE}/me`))); await first; return; } } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }
  throw new Error(`The local site did not start\n${out}`);
}, { timeout: 60000 });
after(() => {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { stdio: 'ignore' });
    else process.kill(-proc.pid);
  } catch { /* gone */ }
});

class Person {
  cookie = ''; csrf = '';
  async call(method, path, body, headers = {}) {
    const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', cookie: this.cookie, 'x-csrf': this.csrf, ...headers }, body: body && JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) this.cookie = set.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null), headers: r.headers };
  }
  async me() { const r = await this.call('GET', '/me'); this.csrf = r.data.csrf; return r.data; }
  async join(email) { const r = await this.call('POST', '/auth/register', { email, password: 'long-enough-1' }); await this.me(); return r; }
}
const agent = async (method, path, body, o = {}) => {
  const raw = body instanceof Uint8Array;
  const r = await fetch(`${BASE}/agent${path}`, { method, headers: { authorization: `Bearer ${o.token ?? TOKEN}`, 'x-worker': o.worker ?? 'pc', ...(raw ? {} : { 'content-type': 'application/json' }) }, body: raw ? body : JSON.stringify(body ?? {}) });
  return { status: r.status, data: await r.json() };
};
const poll = (worker = 'pc', wantJob = true) => agent('POST', '/poll', { workerId: worker, name: worker, info: { ready: true }, wantJob });
const order = (key, extra = {}) => ({ prompt: 'A 15-second video of a brave little lighthouse in a storm', requestKey: key, ...extra });
async function finish(id, bytes) {
  const { data } = await agent('POST', `/jobs/${id}/upload`, { size: bytes.length });
  for (let n = 0; n * data.chunkSize < bytes.length; n++) assert.equal((await agent('PUT', `/jobs/${id}/file/${n}`, bytes.subarray(n * data.chunkSize, (n + 1) * data.chunkSize))).status, 200);
  await agent('PUT', `/jobs/${id}/file/poster`, new Uint8Array([255, 216, 255]));
  return agent('POST', `/jobs/${id}/complete`, { result: { seconds: 15 } });
}

const owner = new Person(), ann = new Person(), bob = new Person();

test('length, shape and the rest come from the prompt, and nothing is needed', () => {
  const read = (t) => { const o = readPrompt(t, 60, true); return [o.seconds, o.aspect]; };
  for (const [text, want] of [
    ['a small fox finds a lantern', [30, '9:16']],
    ['Make a 15 second video about tea', [15, '9:16']],
    ['15-second cinematic advert for my kitchen shop, 16:9', [15, '16:9']],
    ['a short film of 45 seconds about rain', [45, '9:16']],
    ['1 minute story of two brothers, square video', [60, '1:1']],
    ['Video Title: Dream Kitchen!\nDuration: 20 Seconds\nScene 1 (0–4 sec): search\nScene 2 (4–8 sec): find\nFormat: Vertical 9:16', [20, '9:16']],
    ['Scene 1 (0–4 sec): search\nScene 2 (4–8 sec): find\nScene 3 (8–12 sec): the end', [12, '9:16']],
    ['A man has 10 seconds to defuse the bomb in Times Square', [30, '9:16']],
    ['He is 25 m tall and lives in a landscape of ice', [30, '9:16']],
    ['a 5 minute documentary film', [60, '9:16']],
    ['a 3 second clip', [10, '9:16']],
  ]) assert.deepEqual(read(text), want, text);
  const was = readPrompt('a 20 second film of a lake, no music', 60, true), next = (t) => { const o = readPrompt(t, 60, true, was); return [o.seconds, o.aspect, o.music]; };
  assert.deepEqual(next('make the ending happier'), [20, '9:16', 'none']);
  assert.deepEqual(next('make it 40 seconds and landscape'), [40, '16:9', 'none']);
  assert.deepEqual(next('shorter please, and add music'), [12, '9:16', 'auto']);
  const o = readPrompt('a quiet lake, no music and no captions, 1080p', 60, true);
  assert.deepEqual([o.music, o.captions, o.resolution], ['none', 'none', '1080p']);
});

test('a brand-new website makes its own tables, also when several visitors come first', async () => {
  for (const r of await first) assert.equal(r.status, 200);
});

test('owner account needs the setup code and can be made once', async () => {
  assert.equal((await owner.me()).site.needsSetup, true);
  assert.equal((await owner.call('POST', '/auth/setup', { code: 'nope', email: 'o@x.co', password: 'long-enough-1' })).status, 403);
  assert.equal((await owner.call('POST', '/auth/setup', { code: CODE, email: 'o@x.co', password: 'long-enough-1' })).status, 200);
  assert.equal((await owner.me()).user.role, 'admin');
  assert.equal((await bob.call('POST', '/auth/setup', { code: CODE, email: 'b@x.co', password: 'long-enough-1' })).status, 409);
});

test('the owner connects a PC with a code; a new code replaces the old one', async () => {
  const make = async () => { const r = await owner.call('POST', '/admin/pc-code'); return new URL(r.data.code); };
  assert.equal((await agent('POST', '/poll', {}, { token: '' })).status, 401);
  const old = (await make()).hash.slice(1), now = await make();
  assert.equal(`${now.origin}/api`, BASE);
  TOKEN = now.hash.slice(1); assert.ok(TOKEN.length >= 40);
  assert.equal((await agent('POST', '/poll', {}, { token: old })).status, 401);
  assert.equal((await agent('POST', '/jobs/none/progress', {})).status, 410, 'let in, but it holds no such job');
  assert.ok(!JSON.stringify((await owner.call('GET', '/admin/overview')).data).includes('agentToken'));
});

test('new people get 50 credits; bad input, wrong passwords and other sites are refused', async () => {
  assert.equal((await ann.join('ann@x.co')).status, 200);
  assert.equal((await ann.me()).user.credits, 50);
  assert.equal((await bob.join('ann@x.co')).status, 409);
  assert.equal((await bob.join('not-an-email')).status, 400);
  assert.equal((await bob.join('bob@x.co')).status, 200);
  const x = new Person();
  assert.equal((await x.call('POST', '/auth/login', { email: 'ann@x.co', password: 'wrong-password' })).status, 401);
  assert.equal((await x.call('POST', '/auth/login', { email: 'ann@x.co', password: 'long-enough-1' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await ann.call('GET', '/admin/overview')).status, 403);
  assert.equal((await new Person().call('GET', '/jobs')).status, 401);
});

test('with the PC offline the job waits, and pressing Generate twice makes one job', async () => {
  assert.equal((await ann.me()).server.online, false);
  const [a, b] = await Promise.all([ann.call('POST', '/jobs', order('k1')), ann.call('POST', '/jobs', order('k1'))]);
  assert.equal(a.data.job.id, b.data.job.id);
  assert.equal((await ann.me()).user.credits, 47);
  assert.equal((await ann.call('GET', `/jobs/${a.data.job.id}`)).data.job.status, 'queued');
});

test('the PC takes the job, reports progress and delivers a video that plays and downloads', async () => {
  assert.equal((await agent('POST', '/poll', {}, { token: 'x'.repeat(40) })).status, 401);
  const { data } = await poll(), id = data.job.id;
  assert.equal(data.job.options.seconds, 15);
  assert.equal((await poll('pc2')).data.job, null);
  assert.equal((await agent('POST', `/jobs/${id}/progress`, { stage: 'images', progress: 40, message: 'Picture 2 of 4', title: 'The Lighthouse', plan: { title: 'The Lighthouse', story: 'A lamp is lit.', characters: [], scenes: [] } })).status, 200);
  const mid = (await ann.call('GET', `/jobs/${id}`)).data;
  assert.deepEqual([mid.job.progress, mid.job.title, mid.job.plan.story, mid.server.online], [40, 'The Lighthouse', 'A lamp is lit.', true]);
  const bytes = new Uint8Array(9_000_000).map((_, i) => i % 251); // two pieces
  assert.equal((await agent('PUT', `/jobs/${id}/file/0`, bytes.subarray(0, 10))).status, 400);
  assert.equal((await finish(id, bytes)).status, 200);
  const get = (who, h = {}) => fetch(`${BASE}/jobs/${id}/video?download=1`, { headers: { cookie: who.cookie, ...h } });
  const full = await get(ann); assert.match(full.headers.get('content-disposition'), /The Lighthouse\.mp4/);
  assert.deepEqual(Buffer.compare(Buffer.from(await full.arrayBuffer()), Buffer.from(bytes)), 0);
  const part = await get(ann, { range: 'bytes=8388600-' });
  assert.equal(part.status, 206); assert.equal(part.headers.get('content-range'), 'bytes 8388600-8388607/9000000');
  const part2 = await get(ann, { range: 'bytes=8388608-8388611' });
  assert.deepEqual([...new Uint8Array(await part2.arrayBuffer())], [...bytes.subarray(8388608, 8388612)]);
  assert.equal((await get(bob)).status, 404); assert.equal((await get(new Person())).status, 401);
});

test('a change stays in the chat and gives the PC the earlier story', async () => {
  const first = (await ann.call('GET', '/jobs')).data.jobs.find((j) => j.video), credits = (await ann.me()).user.credits;
  assert.equal((await bob.call('POST', '/jobs', { prompt: 'happier', change: first.id, requestKey: 'x1' })).status, 404, 'only your own videos');
  const { data } = await ann.call('POST', '/jobs', { prompt: 'make the ending happier', change: first.id, requestKey: 'x2' }), id = data.job.id;
  assert.deepEqual([data.job.thread, data.job.options.seconds, data.job.title], [first.thread, 15, 'The Lighthouse']);
  const job = (await poll()).data.job;
  assert.equal(job.before.story, 'A lamp is lit.'); assert.match(job.prompt, /lighthouse in a storm[^]*make the ending happier/);
  assert.deepEqual((await ann.call('GET', `/jobs/${id}`)).data.thread.map((j) => j.id), [first.id, id]);
  await ann.call('POST', `/jobs/${id}/cancel`); assert.equal((await ann.me()).user.credits, credits);
});

test('failures retry, then give the credits back; cancelling refunds once', async () => {
  const id = (await bob.call('POST', '/jobs', order('b1'))).data.job.id;
  await poll(); assert.equal((await agent('POST', `/jobs/${id}/fail`, { error: 'Picture maker crashed', retry: true })).data.requeued, true);
  assert.equal((await poll()).data.job, null, 'waits before the next try');
  const id2 = (await bob.call('POST', '/jobs', order('b2'))).data.job.id;
  assert.equal((await bob.me()).user.credits, 44);
  assert.equal((await bob.call('POST', '/jobs', order('b3'))).status, 429, 'two at a time');
  assert.equal((await poll()).data.job.id, id2);
  assert.equal((await agent('POST', `/jobs/${id2}/fail`, { error: 'Not enough memory', retry: false })).data.requeued, false);
  assert.equal((await bob.me()).user.credits, 47);
  await Promise.all([bob.call('POST', `/jobs/${id}/cancel`), bob.call('POST', `/jobs/${id}/cancel`)]);
  assert.equal((await bob.me()).user.credits, 50);
  assert.equal((await agent('POST', `/jobs/${id}/progress`, { progress: 5 })).status, 410, 'the PC drops a cancelled job');
});

test('a PC that restarts gets its job back, but not for ever', async () => {
  const id = (await bob.call('POST', '/jobs', order('r1'))).data.job.id;
  for (const n of [1, 2, 3]) assert.deepEqual([(await poll()).data.job.id, n], [id, n]);
  assert.equal((await poll()).data.job, null);
  const j = (await bob.call('GET', `/jobs/${id}`)).data.job; assert.deepEqual([j.status, j.refunded], ['failed', true]);
  assert.equal((await bob.me()).user.credits, 50);
});

test('credits, limits and blocked words are enforced', async () => {
  const uid = (await owner.call('GET', '/admin/users?q=bob')).data.users[0].id;
  assert.equal((await owner.call('PATCH', `/admin/users/${uid}`, { credits: 2 })).status, 200);
  assert.equal((await bob.call('POST', '/jobs', order('c1'))).status, 402);
  assert.equal((await ann.call('POST', '/jobs', order('c2', { prompt: 'a nude person dancing' }))).status, 400);
  assert.equal((await ann.call('POST', '/jobs', order('c5'), { 'x-csrf': 'wrong' })).status, 403);
  assert.equal((await owner.call('PUT', '/admin/settings', { paused: true, pauseNote: 'Back at 6' })).status, 200);
  const r = await ann.call('POST', '/jobs', order('c6')); assert.deepEqual([r.status, r.data.error], [503, 'Back at 6']);
  assert.equal((await owner.call('PUT', '/admin/settings', { paused: false, nonsense: 1 })).status, 400);
  await owner.call('PUT', '/admin/settings', { paused: false });
  await owner.call('PATCH', `/admin/users/${uid}`, { blocked: true });
  assert.equal((await bob.call('GET', '/jobs')).status, 401);
});

test('a guest can try it, then sign up and keep the video and credits', async () => {
  const g = new Person(); await g.call('POST', '/auth/guest'); let me = await g.me();
  assert.deepEqual([me.user.guest, me.user.credits], [true, 12]);
  const id = (await g.call('POST', '/jobs', order('g1'))).data.job.id;
  await g.join('guest@x.co'); me = await g.me();
  assert.deepEqual([me.user.guest, me.user.credits], [false, 47]);
  assert.equal((await g.call('GET', '/jobs')).data.jobs[0].id, id);
  await g.call('POST', `/jobs/${id}/cancel`);
});

test('old videos make room when storage is full', async () => {
  const before = (await ann.call('GET', '/jobs')).data.jobs.find((j) => j.video);
  await owner.call('PUT', '/admin/settings', { storageMb: 10 });
  const id = (await ann.call('POST', '/jobs', order('s1'))).data.job.id;
  assert.equal((await poll()).data.job.id, id); await finish(id, new Uint8Array(3_000_000));
  const jobs = (await ann.call('GET', '/jobs')).data.jobs;
  assert.deepEqual([jobs.find((j) => j.id === before.id).expired, jobs.find((j) => j.id === id).video], [true, true]);
  assert.equal((await ann.call('GET', `/jobs/${before.id}/video`)).status, 410);
  const o = (await owner.call('GET', '/admin/overview')).data; assert.equal(o.storage.bytes, 3_000_000); assert.equal(o.jobs.done, 2);
  assert.equal((await ann.call('DELETE', `/jobs/${id}`)).status, 200);
});
