// Automatic hardware detection: GPU model + memory (nvidia-smi), CPU, RAM, free disk, installed tools.
import os from 'node:os';
import { statfs } from 'node:fs/promises';
import { has, run, FFMPEG, FFPROBE } from './util.mjs';

export async function detectHardware(outDir) {
  const gpus = [];
  try {
    const { out } = await run('nvidia-smi', ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits'], { timeoutMs: 15000 });
    for (const line of out.trim().split('\n')) {
      const [name, mem, driver] = line.split(',').map((s) => s.trim());
      if (name) gpus.push({ name, vramGb: Math.round((Number(mem) / 1024) * 10) / 10, driver });
    }
  } catch { /* no NVIDIA GPU or driver */ }
  let diskFreeGb = 0;
  try { const s = await statfs(outDir); diskFreeGb = Math.round(((s.bavail * s.bsize) / 1e9) * 10) / 10; } catch { /* unknown */ }
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const tools = {
    ffmpeg: await has(FFMPEG, ['-version']),
    ffprobe: await has(FFPROBE, ['-version']),
    espeak: (await has('espeak-ng', ['--version'])) || (await has('espeak', ['--version'])),
    piper: await has('piper', ['--help']),
    kokoro: await has(python, ['-c', 'import kokoro, soundfile']),
    whisper: await has('whisper', ['--help']),
    python: await has(python, ['--version']),
  };
  // This worker version can render the 3D storybook look (AI pictures from the server + camera motion).
  tools.storybook = tools.ffmpeg && tools.ffprobe;
  return {
    gpus,
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    cpuCores: os.cpus().length,
    ramGb: Math.round((os.totalmem() / 1e9) * 10) / 10,
    diskFreeGb,
    os: `${os.platform()} ${os.release()}`,
    tools,
  };
}

export async function sampleResources(outDir) {
  const cpus = os.cpus();
  const load = os.loadavg()[0];
  const cpu = process.platform === 'win32' ? 0 : Math.min(100, (load / cpus.length) * 100);
  const gpus = [];
  try {
    const { out } = await run('nvidia-smi', ['--query-gpu=utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], { timeoutMs: 10000 });
    for (const l of out.trim().split('\n')) { const [u, used, total] = l.split(',').map((x) => Number(x.trim())); gpus.push({ util: u, memUsedGb: used / 1024, memTotalGb: total / 1024 }); }
  } catch { /* none */ }
  let diskFreeGb = 0;
  try { const s = await statfs(outDir); diskFreeGb = (s.bavail * s.bsize) / 1e9; } catch { /* unknown */ }
  return { cpu, ramUsedGb: (os.totalmem() - os.freemem()) / 1e9, ramTotalGb: os.totalmem() / 1e9, diskFreeGb, gpus };
}
