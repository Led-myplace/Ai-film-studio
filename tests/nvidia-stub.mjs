// Local stand-in for the NVIDIA API, used ONLY by automated tests (NVIDIA_BASE_URL in .dev.vars).
// It lets the test suite verify request/response plumbing without spending real credits.
import http from 'node:http';

const port = Number(process.env.STUB_PORT || 9911);
let mode = 'ok';
// Mirrors NVIDIA's real behaviour for retired models (HTTP 410 with an end-of-life message).
const RETIRED = new Set(['meta/llama-3.3-70b-instruct']);

// ---- Film assistant (chat workspace) ----
// Clearly fake plans for tests. Replies stream as Server-Sent Events like NVIDIA's stream:true.
const MARK = '<<<ACTION>>>';
const STUB_PLAN = (vertical) => ({
  title: 'STUB Perfume Night', concept: 'Test plan from the local stub (not AI-generated).', genre: 'advertisement', durationSec: 24,
  aspectRatio: vertical ? '9:16' : '16:9', visualStyle: 'golden, cinematic (stub)',
  characters: [{ name: 'MAYA', description: 'late 20s, elegant (stub)' }], voiceover: { enabled: true, voice: 'warm female narrator' }, music: 'slow strings (stub)',
  scenes: [1, 2, 3].map((n) => ({ number: n, title: `Stub scene ${n}`, durationSec: 8, setting: 'EXT', location: 'PARIS STREET', timeOfDay: 'NIGHT',
    description: `Stub description for scene ${n}.`, cameraAngle: 'wide', cameraMovement: 'slow push-in', lighting: 'golden street lamps',
    characters: ['MAYA'], dialogue: n === 2 ? [{ character: 'MAYA', line: 'Tonight is mine.' }] : [], voiceover: n === 3 ? 'Some nights stay with you.' : '', soundEffects: ['footsteps'], music: '' })),
  assumptions: ['Stub: 24 seconds because no length was given'],
});
function filmAssistant(p, last, res) {
  const ctx = p.messages.find((m) => m.role === 'system' && m.content.startsWith('Current film plan (JSON):'));
  const plan = ctx ? JSON.parse(ctx.content.slice(ctx.content.indexOf('\n') + 1)) : null;
  let reply = 'STUB: I can help with that.';
  let action = { action: 'none' };
  if (/STUB_INVALID/.test(last)) { reply = 'STUB: here is a broken plan.'; action = { action: 'create_plan', plan: { title: '' } }; }
  else if (!plan && last.length < 15) { reply = 'STUB: what is the film about?'; action = { action: 'question', question: 'What is the film about?' }; }
  else if (!plan) { reply = 'STUB: here is a three-scene plan.'; action = { action: 'create_plan', plan: STUB_PLAN(/vertical/i.test(last)) }; }
  else if (/vertical/i.test(last)) { reply = 'STUB: switching to vertical.'; action = { action: 'edit_plan', summary: 'Vertical 9:16', plan: { ...plan, aspectRatio: '9:16' } }; }
  else if (/scene 2/i.test(last)) {
    reply = 'STUB: scene 2 is darker now.';
    action = { action: 'edit_plan', summary: 'Darker lighting in scene 2', plan: { ...plan, scenes: plan.scenes.map((s) => (s.number === 2 ? { ...s, lighting: 'dark, single candle' } : s)) } };
  }
  const text = `${reply}\n${MARK}\n${JSON.stringify(action)}`;
  const slow = /STUB_SLOW/.test(last);
  if (!p.stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ model: p.model, choices: [{ message: { role: 'assistant', content: text } }] })); }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const parts = slow ? Array.from({ length: 200 }, (_, i) => `word${i} `) : text.match(/[\s\S]{1,9}/g);
  let i = 0;
  const tick = () => {
    if (res.destroyed) return;
    if (i < parts.length) { res.write(`data: ${JSON.stringify({ model: p.model, choices: [{ delta: { content: parts[i++] } }] })}\n\n`); return setTimeout(tick, slow ? 100 : 2); }
    res.write(`data: ${JSON.stringify({ model: p.model, choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  };
  tick();
}

http
  .createServer(async (req, res) => {
    let body = '';
    for await (const ch of req) body += ch;
    const send = (status, obj) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.url === '/__mode') { mode = body || 'ok'; return send(200, { mode }); }
    if (req.headers.authorization !== 'Bearer test-key-local') return send(401, { detail: 'Unauthorized' });
    if (req.url === '/v1/models') return send(200, { data: [{ id: 'meta/llama-3.3-70b-instruct' }, { id: 'nvidia/nv-embedqa-e5-v5' }, { id: 'openai/gpt-oss-120b' }, { id: 'stub/model' }] });
    if (req.url === '/v1/chat/completions') {
      if (mode === '429') return send(429, { detail: 'rate limited' });
      if (mode === '500') return send(500, { detail: 'boom' });
      const p = JSON.parse(body);
      if (mode === 'all410' || RETIRED.has(p.model)) return send(410, { status: 410, detail: `The model '${p.model}' has reached its end of life on 2026-08-26T09:00:00Z` });
      // Reasoning models: thinking goes to reasoning_content; a tiny token budget would leave the answer empty.
      if (p.model.includes('gpt-oss') && p.max_tokens < 2048) return send(200, { model: p.model, choices: [{ finish_reason: 'length', message: { role: 'assistant', content: null, reasoning_content: 'thinking...' } }] });
      const last = p.messages[p.messages.length - 1].content;
      if (p.messages.some((m) => m.role === 'system' && m.content.includes('film assistant of AI Film Studio'))) return filmAssistant(p, last, res);
      const sys = p.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
      let content = `STUB REPLY to: ${last.slice(0, 80)}`;
      if (sys.includes('Translate film dialogue')) {
        const { lines } = JSON.parse(last);
        content = JSON.stringify({ lines: lines.map((l) => ({ id: l.id, text: `अनुवाद ${l.text}` })) });
      } else if (sys.includes('script editor')) {
        content = JSON.stringify({ issues: [{ severity: 'minor', kind: 'pacing', message: 'Stub review: scene 2 could be tighter.', scene: 2 }] });
      } else if (sys.includes('casting director')) {
        content = JSON.stringify({ characters: [] });
      } else if (sys.includes('AI Writer')) {
        content = 'INT. STUB ROOM - DAY\n\nANNA (30s, a teacher) reads a note.\n\nANNA\nIt was here all along.\n';
      } else if (sys.includes('ONLY valid JSON')) content = JSON.stringify({ ok: true });
      return send(200, { model: p.model, choices: [{ message: { role: 'assistant', content } }], usage: { total_tokens: 10 } });
    }
    send(404, { detail: 'not found' });
  })
  .listen(port, () => console.log('stub on', port));
