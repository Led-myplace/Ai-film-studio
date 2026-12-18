// Local stand-in for the NVIDIA API, used ONLY by automated tests (NVIDIA_BASE_URL in .dev.vars).
// It lets the test suite verify request/response plumbing without spending real credits.
import http from 'node:http';

const port = Number(process.env.STUB_PORT || 9911);
let mode = 'ok';
// Mirrors NVIDIA's real behaviour for retired models (HTTP 410 with an end-of-life message).
const RETIRED = new Set(['meta/llama-3.3-70b-instruct']);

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
      const sys = p.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
      let content = `STUB REPLY to: ${last.slice(0, 80)}`;
      if (sys.includes('ONLY valid JSON')) {
        if (last.includes('"items"')) content = JSON.stringify({ items: [{ date: last.match(/(\d{4}-\d{2})/)[1] + '-05', title: 'Stub idea', platform: 'Instagram', category: 'Tips', notes: 'n' }] });
        else if (last.includes('optimizedPrompt')) content = JSON.stringify({ optimizedPrompt: 'Better prompt', changes: ['a'], rationale: 'r' });
        else if (last.includes('"scores"')) content = JSON.stringify({ scores: [{ criterion: 'Clarity', score: 8, reason: 'ok' }], overall: 8, summary: 's', improvements: [] });
        else if (last.includes('"intent"')) content = '```json\n' + JSON.stringify({ intent: 'write_email', category: 'content_creation', module: 'email', confidence: 0.9, entities: {}, reasoning: 'r' }) + '\n```';
        else content = JSON.stringify({ ok: true });
      } else if (sys.includes('<<route:')) {
        content += '\n<<route:email>>';
      }
      return send(200, { model: p.model, choices: [{ message: { role: 'assistant', content } }], usage: { total_tokens: 10 } });
    }
    send(404, { detail: 'not found' });
  })
  .listen(port, () => console.log('stub on', port));
