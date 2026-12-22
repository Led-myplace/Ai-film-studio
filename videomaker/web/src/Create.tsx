import { useEffect, useRef, useState } from 'react';
import { ASPECTS, CAPTIONS, DEFAULTS, DURATIONS, MAX_PROMPT, MAX_SCRIPT, MOTION, MUSIC, RESOLUTIONS, STYLES, VOICES, price, scriptSeconds, type Options } from '../server/shared.ts';
import { api, go, setCsrf, span, type Job, type Me } from './api.ts';

const IDEAS = [
  'A small red fox finds a lantern that shows the way home to anyone who is lost',
  'Three surprising facts about why the sea is salty',
  'A calm advert for warm LED lights that make a cold kitchen feel like home',
  'The true story of the lighthouse keeper’s daughter who rowed into a storm',
];
type Draft = { mode: 'prompt' | 'script'; prompt: string; script: string; o: Options };
const saved = (): Draft => {
  const base: Draft = { mode: 'prompt', prompt: '', script: '', o: DEFAULTS };
  try { const d = JSON.parse(localStorage.getItem('draft') ?? '{}'); return { ...base, ...d, o: { ...DEFAULTS, ...d.o } }; } catch { return base; }
};

export function Create({ me, reload }: { me: Me; reload: () => Promise<void> }) {
  const [d, setD] = useState(saved), [busy, setBusy] = useState(false), [error, setError] = useState(''), key = useRef('');
  useEffect(() => { try { localStorage.setItem('draft', JSON.stringify(d)); } catch { /* private window */ } }, [d]);
  const set = <K extends keyof Options>(k: K, v: Options[K]) => setD((x) => ({ ...x, o: { ...x.o, [k]: v } }));
  const text = d.mode === 'prompt' ? d.prompt : d.script, setText = (v: string) => setD((x) => ({ ...x, [x.mode]: v }));
  const longest = me.site.maxSeconds, seconds = d.mode === 'script' ? scriptSeconds(d.script) : Math.min(d.o.seconds, Math.max(...DURATIONS.filter((s) => s <= longest)));
  const res = me.site.allow1080p ? d.o.resolution : '720p', cost = price(seconds, res), credits = me.user?.credits ?? me.site.guestCredits;
  const tooLong = seconds > longest, short = credits < cost;

  async function generate() {
    setBusy(true); setError('');
    // The same key is sent again if the first answer got lost, so one press can never make two videos.
    key.current ||= crypto.randomUUID();
    try {
      if (!me.user) { await api('POST', '/auth/guest'); const m = await api<Me>('GET', '/me'); setCsrf(m.csrf); }
      const { job } = await api<{ job: Job }>('POST', '/jobs', { mode: d.mode, prompt: text, options: { ...d.o, seconds, resolution: res }, requestKey: key.current });
      key.current = ''; setD((x) => ({ ...x, [x.mode]: '' }));
      await reload(); go(`/video/${job.id}`);
    } catch (e) { setError((e as Error).message); key.current = ''; void reload(); } finally { setBusy(false); }
  }

  return (
    <main className="create">
      <form onSubmit={(e) => { e.preventDefault(); void generate(); }}>
        <h1>What should your video be about?</h1>
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={d.mode === 'prompt'} onClick={() => setD({ ...d, mode: 'prompt' })}>From an idea</button>
          <button type="button" role="tab" aria-selected={d.mode === 'script'} onClick={() => setD({ ...d, mode: 'script' })}>From my script</button>
        </div>
        <div className="box">
          <label className="hide" htmlFor="text">{d.mode === 'prompt' ? 'Your idea' : 'Your script'}</label>
          <textarea id="text" value={text} onChange={(e) => setText(e.target.value)} maxLength={d.mode === 'prompt' ? MAX_PROMPT : MAX_SCRIPT} rows={d.mode === 'prompt' ? 4 : 8}
            placeholder={d.mode === 'prompt' ? 'Describe the story, the topic or the product. The script, pictures, voice, captions and music are made for you.' : 'Paste the words you want spoken. They are read exactly as you write them.'} />
          <div className="go">
            <span className={short || tooLong ? 'bad' : ''}>{tooLong ? `About ${span(seconds)}. The longest video is ${span(longest)}.` : `${d.mode === 'script' ? `About ${span(seconds)}, ` : ''}${cost} of your ${credits} credits`}</span>
            <button className="btn" disabled={busy || text.trim().length < 8 || tooLong || short || me.site.paused}>{busy ? 'Starting' : 'Generate video'}</button>
          </div>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {d.mode === 'prompt' && !d.prompt && <div className="ideas">{IDEAS.map((i) => <button type="button" key={i} onClick={() => setText(i)}>{i}</button>)}</div>}

        <fieldset><legend>Look</legend><div className="styles">
          {Object.entries(STYLES).map(([k, v]) => <label key={k}><input type="radio" name="style" checked={d.o.style === k} onChange={() => set('style', k as Options['style'])} /><img src={`/styles/${k}.jpg`} alt="" width={160} height={160} loading="lazy" /><span>{v}</span></label>)}
        </div></fieldset>
        <div className="row">
          <fieldset><legend>Shape</legend><div className="pills">
            {Object.entries(ASPECTS).map(([k, v]) => <label key={k}><input type="radio" name="aspect" checked={d.o.aspect === k} onChange={() => set('aspect', k as Options['aspect'])} /><span><i style={{ aspectRatio: k.replace(':', '/') }} />{v} {k}</span></label>)}
          </div></fieldset>
          {d.mode === 'prompt' && <fieldset><legend>Length</legend><div className="pills">
            {DURATIONS.filter((s) => s <= longest).map((s) => <label key={s}><input type="radio" name="seconds" checked={seconds === s} onChange={() => set('seconds', s)} /><span>{s} s</span></label>)}
          </div></fieldset>}
        </div>
        <div className="row fields">
          {me.server.motion && <Select id="motion" label="Movement" from={MOTION} value={d.o.motion} set={(v) => set('motion', v)} />}
          <Select id="voice" label="Voice" from={VOICES} value={d.o.voice} set={(v) => set('voice', v)} />
          <Select id="music" label="Music" from={MUSIC} value={d.o.music} set={(v) => set('music', v)} />
          <Select id="captions" label="Captions" from={CAPTIONS} value={d.o.captions} set={(v) => set('captions', v)} />
          {me.site.allow1080p && <Select id="resolution" label="Quality" from={RESOLUTIONS} value={d.o.resolution} set={(v) => set('resolution', v)} />}
        </div>
      </form>
      <aside><div className="phone"><video src="/sample.mp4" poster="/sample.jpg" controls playsInline preload="none" /></div><p>Made with this tool from one sentence: “A small red fox finds a lantern that shows the way home to anyone who is lost”.</p></aside>
    </main>
  );
}

function Select<T extends string>({ id, label, from, value, set }: { id: string; label: string; from: Record<T, string>; value: T; set: (v: T) => void }) {
  return <label className="field" htmlFor={id}>{label}<select id={id} value={value} onChange={(e) => set(e.target.value as T)}>{(Object.entries(from) as [T, string][]).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>;
}
