#!/usr/bin/env node
// AI Film Studio render worker. Runs on any computer with Node 20+ and ffmpeg (CPU tier), or on a
// GPU machine. It registers its hardware, leases jobs it can run, reports progress (and honours
// pause), uploads results (or keeps them locally when the server's storage is too small), and
// sends resource samples for the infrastructure dashboard.
//
//   AFS_API=https://your-site.pages.dev/api AFS_WORKER_TOKEN=... node worker/index.mjs
//
// Options (env): AFS_DATA_DIR (default ./worker-data), AFS_CONCURRENCY (default 1),
// AFS_KEEP_LOCAL=1 (never upload media, keep it on this computer), AFS_ONCE=1 (exit when idle).
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { detectHardware, sampleResources } from './probe.mjs';
import { renderScene } from './render.mjs';
import { runExport } from './export.mjs';
import { speak } from './audio.mjs';
import { measureFile } from './measure.mjs';

export const VERSION = '1.0.0';
const NEEDS_DOWNLOAD = new Set(['kokoro', 'whisper', 'xtts']); // engines that fetch model weights on first use

class PausedError extends Error {}

export function createWorker({ api, token, dataDir = './worker-data', concurrency = 1, keepLocal = false, log = console.log, fetchImpl = fetch }) {
  const base = api.replace(/\/$/, '');
  dataDir = resolve(dataDir);
  let hardware = null;
  let stopping = false;

  async function call(path, { method = 'GET', body, raw, headers = {} } = {}) {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    if (!res.ok) {
      let msg = `${res.status}`;
      try { const j = await res.json(); msg = j.error ?? msg; } catch { /* not json */ }
      const e = new Error(msg);
      e.status = res.status;
      throw e;
    }
    const ct = res.headers.get('content-type') ?? '';
    return ct.includes('json') ? res.json() : Buffer.from(await res.arrayBuffer());
  }

  /** Model weights are fetched only after an administrator approved the download (Model Centre). */
  async function approvedOnly(models) {
    const out = [];
    for (const m of models) {
      const engine = m?.config?.engine;
      if (!NEEDS_DOWNLOAD.has(engine)) { out.push(m); continue; }
      const marker = join(dataDir, 'approved-models', `${m.id}.ok`);
      if (existsSync(marker)) { out.push(m); continue; }
      try {
        const st = await call(`/worker/models/${encodeURIComponent(m.id)}/download-status`);
        if (st.status === 'approved' || st.status === 'done') {
          await mkdir(join(dataDir, 'approved-models'), { recursive: true });
          await writeFile(marker, new Date().toISOString());
          out.push(m);
        } else if (st.status === 'none' || st.status === 'denied') {
          if (st.status === 'none') { await call(`/worker/models/${encodeURIComponent(m.id)}/download-request`, { method: 'POST', body: {} }); log(`Requested administrator approval to download ${m.name}; using fallbacks meanwhile.`); }
        }
      } catch (e) { log(`Model approval check failed for ${m.id}: ${e.message}`); }
    }
    return out;
  }

  function context(job) {
    let lastBeat = 0;
    const ctx = {
      dataDir,
      hardware,
      approvedOnly,
      api: (path, opts) => call(path, opts),
      async progress(p, message = '') {
        if (Date.now() - lastBeat < 3000 && p < 1) return;
        lastBeat = Date.now();
        let r = await call(`/worker/jobs/${job.id}/heartbeat`, { method: 'POST', body: { progress: Math.max(0, Math.min(1, p)), message: message.slice(0, 300) } });
        // Pause: keep the lease alive and wait until the project is resumed.
        while (r.paused && !stopping) {
          log(`Job ${job.id} paused by the project; waiting.`);
          await new Promise((s) => setTimeout(s, 10_000));
          r = await call(`/worker/jobs/${job.id}/heartbeat`, { method: 'POST', body: { progress: Math.max(0, Math.min(1, p)), message: 'Paused' } });
        }
        if (stopping) throw new PausedError('Worker shutting down');
      },
      /** Uploads a result; if the server's storage cannot hold it, keeps it here and reports the path. */
      async store(jobId, name, file, mime) {
        const size = (await stat(file)).size;
        if (!keepLocal) {
          try {
            const r = await call(`/worker/jobs/${jobId}/assets/${encodeURIComponent(name)}`, { method: 'PUT', raw: await readFile(file), headers: { 'content-type': mime, 'content-length': String(size) } });
            return { key: r.key, bytes: size };
          } catch (e) {
            if (e.status !== 413) throw e;
            log(`${name} (${(size / 1e6).toFixed(1)} MB) is larger than the server storage allows; kept on this worker.`);
          }
        }
        return { workerPath: file, bytes: size };
      },
      async download(key, dest) {
        const buf = await call(`/worker/assets?key=${encodeURIComponent(key)}`);
        await writeFile(dest, buf);
        return dest;
      },
    };
    return ctx;
  }

  async function modelTest(job, data, ctx) {
    const m = data.testModel;
    const dir = join(dataDir, 'tests', job.id);
    await mkdir(dir, { recursive: true });
    if (m.task !== 'tts') throw Object.assign(new Error(`This worker can test text-to-speech models; ${m.task} tests need a GPU worker with that model installed.`), { retryable: false });
    if (!(await approvedOnly([m])).length) throw Object.assign(new Error('The model download has not been approved yet (Admin > Models > Downloads).'), { retryable: false });
    const out = join(dir, 'sample.wav');
    const started = Date.now();
    await speak({ engineModel: m, voice: m.config?.defaultVoice ? { voice: m.config.defaultVoice } : null, text: data.payload.prompt, language: data.project.filmLanguage || 'en', vocal: null, outFile: out, tmpDir: dir });
    const meas = await measureFile(out);
    const ref = await ctx.store(job.id, 'sample.wav', out, 'audio/wav');
    return { outputs: [{ kind: 'model_test', ...ref, meta: { modelId: m.id, durationMs: meas.durationMs, lufs: meas.integratedLufs ?? null, synthMs: Date.now() - started } }], processingMs: Date.now() - started };
  }

  async function runJob(job, data) {
    const ctx = context(job);
    log(`Job ${job.id}: ${job.kind}`);
    const t0 = Date.now();
    try {
      await ctx.progress(0.01, 'Started');
      const result = job.kind === 'render_scene' ? await renderScene(job, data, ctx)
        : job.kind === 'export' ? await runExport(job, data, ctx)
          : job.kind === 'model_test' ? await modelTest(job, data, ctx)
            : (() => { throw Object.assign(new Error(`Unknown job kind ${job.kind}`), { retryable: false }); })();
      const res = await call(`/worker/jobs/${job.id}/complete`, { method: 'POST', body: { outputs: result.outputs, measurements: result.measurements, processingMs: result.processingMs ?? Date.now() - t0 } });
      log(`Job ${job.id} done${res.qc ? ` (QC: ${res.qc.overall})` : ''}.`);
      return res;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log(`Job ${job.id} failed: ${msg}`);
      await call(`/worker/jobs/${job.id}/fail`, { method: 'POST', body: { error: msg.slice(0, 2000), retryable: e.retryable !== false } }).catch(() => {});
      return { error: msg };
    }
  }

  async function hello() {
    await mkdir(dataDir, { recursive: true });
    hardware = await detectHardware(dataDir);
    const r = await call('/worker/hello', { method: 'POST', body: { hardware, version: VERSION } });
    log(`Registered as "${r.name}" (tier ${r.tier}); capabilities: ${r.capabilities.join(', ') || 'none (install ffmpeg)'}`);
    return r;
  }

  /** Leases and runs jobs until idle (once) or stopped. */
  async function loop({ once = false, idleMs = 5000 } = {}) {
    await hello();
    let lastSample = 0;
    const running = new Set();
    while (!stopping) {
      if (Date.now() - lastSample > 60_000) {
        lastSample = Date.now();
        sampleResources(dataDir).then((s) => call('/worker/samples', { method: 'POST', body: s })).catch(() => {});
      }
      if (running.size < concurrency) {
        let leased = null;
        try { leased = await call('/worker/lease', { method: 'POST', body: {} }); } catch (e) { log(`Lease failed: ${e.message}`); }
        if (leased?.job) {
          const p = runJob(leased.job, leased.payload).finally(() => running.delete(p));
          running.add(p);
          continue;
        }
        if (once && running.size === 0) break;
      }
      await Promise.race([new Promise((s) => setTimeout(s, idleMs)), ...running]);
    }
    await Promise.all(running);
  }

  return { hello, loop, runJob, call, stop: () => { stopping = true; } };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  const api = process.env.AFS_API;
  const token = process.env.AFS_WORKER_TOKEN;
  if (!api || !token) {
    console.error('Set AFS_API (e.g. https://your-site.pages.dev/api) and AFS_WORKER_TOKEN (Admin > Workers > Add worker).');
    process.exit(1);
  }
  const w = createWorker({ api, token, dataDir: process.env.AFS_DATA_DIR ?? './worker-data', concurrency: Number(process.env.AFS_CONCURRENCY ?? 1), keepLocal: process.env.AFS_KEEP_LOCAL === '1' });
  process.on('SIGINT', () => { console.log('Stopping after current jobs...'); w.stop(); });
  w.loop({ once: process.env.AFS_ONCE === '1' }).catch((e) => { console.error(e); process.exit(1); });
}
