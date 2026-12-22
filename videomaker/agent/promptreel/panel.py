"""A small control page for the owner at http://127.0.0.1:7870. It is not reachable from other computers."""
import html

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse

from . import agent, config, hardware, models

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
PORT = 7870


@app.middleware('http')
async def local_only(request: Request, call_next):
    # Stops web pages in this computer's browser from reaching the panel under another name.
    if request.headers.get('host', '').split(':')[0] not in ('127.0.0.1', 'localhost'):
        return HTMLResponse('Not here', 403)
    if request.method != 'GET' and request.headers.get('x-panel') != '1':
        return HTMLResponse('Refused', 403)
    return await call_next(request)


@app.get('/state')
def state() -> dict:
    return {**agent.state, 'hardware': hardware.look(), 'missing': agent.readiness(), 'log': list(agent.recent)[-60:], 'site': config.load().get('site'), 'folder': str(config.OUT),
            'models': [{'id': k, 'title': m['title'], 'job': m['job'], 'licence': m['licence'], 'gb': round(sum(f['size'] for f in m['files']) / 1e9, 1), 'installed': models.installed(k)} for k, m in models.CATALOG.items()]}


@app.post('/pause')
def pause() -> dict:
    agent.state['paused'] = not agent.state['paused']
    return {'paused': agent.state['paused']}


@app.delete('/models/{name}')
def remove(name: str) -> dict:
    if name not in models.CATALOG:
        raise HTTPException(404)
    if agent.state['job']:
        raise HTTPException(409, 'Wait until the current video is finished.')
    models.remove(name)
    return {'ok': True}


@app.get('/', response_class=HTMLResponse)
def page() -> str:
    return PAGE.replace('{site}', html.escape(config.load().get('site') or ''))


PAGE = '''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Promptreel on this computer</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#fff;color:#15130f}main{max-width:860px;margin:auto;padding:28px 20px}h1{font-size:26px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 8px}
.now{background:#ffd60a;border-radius:14px;padding:18px 20px;margin-top:18px}.bar{height:10px;background:#0002;border-radius:9px;overflow:hidden;margin-top:10px}.bar i{display:block;height:100%;background:#15130f}
table{width:100%;border-collapse:collapse}td{padding:8px 8px 8px 0;border-top:1px solid #ddd;vertical-align:top}pre{background:#15130f;color:#fff;padding:14px;border-radius:12px;overflow:auto;max-height:320px;font-size:13px;white-space:pre-wrap}
button{font:inherit;padding:8px 16px;border-radius:9px;border:1px solid #15130f;background:#fff;cursor:pointer}</style>
<main><h1>Promptreel on this computer</h1><a href="{site}" target="_blank" rel="noreferrer">{site}</a>
<div class="now"><b id="note"></b><div id="job"></div><div class="bar"><i id="bar"></i></div></div><p><button id="pause"></button></p>
<h2>This computer</h2><div id="hw"></div><h2>AI models</h2><table id="models"></table><h2>What it has been doing</h2><pre id="log"></pre></main>
<script>const $=i=>document.getElementById(i);const post=(m,u)=>fetch(u,{method:m,headers:{'x-panel':'1'}}).then(async r=>{if(!r.ok)alert((await r.json()).detail);load()});
async function load(){let s;try{s=await(await fetch('/state')).json()}catch{$('note').textContent='Promptreel has stopped';return}
$('note').textContent=(s.online?'Connected. ':'Not connected. ')+s.note;$('job').textContent=s.job?`${s.job.title}: ${s.job.message}`:`${s.made} made, ${s.failed} failed since it started. Copies are in ${s.folder}`;$('bar').style.width=(s.job?.progress??0)+'%';
$('pause').textContent=s.paused?'Start taking videos again':'Pause after this video';const h=s.hardware,g=h.gpu;
$('hw').textContent=`${g?`${g.name}, ${g.vramGb} GB`:'No graphics card found'} · ${h.cores} cores · ${h.ramFreeGb} of ${h.ramGb} GB memory free · ${h.diskFreeGb} GB disk free`;
$('models').replaceChildren(...s.models.map(m=>{const r=document.createElement('tr');for(const t of [m.title,m.job,m.licence,m.gb+' GB']){const d=document.createElement('td');d.textContent=t;r.append(d)}
const d=document.createElement('td');if(m.installed){const b=document.createElement('button');b.textContent='Remove';b.onclick=()=>confirm('Remove '+m.title+'? The installer can download it again.')&&post('DELETE','/models/'+m.id);d.append(b)}else d.textContent='Not installed';r.append(d);return r}));
$('log').textContent=s.log.join('\\n')}$('pause').onclick=()=>post('POST','/pause');load();setInterval(load,3000)</script></html>'''
