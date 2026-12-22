"""Puts the website on your own Cloudflare account: database, video storage, secrets and pages, with one sign-in."""
import json
import os
import re
import secrets
import subprocess
import time
import zipfile
from collections.abc import Callable
from pathlib import Path

import httpx

from . import config, models

WEB = Path(os.environ.get('PROMPTREEL_WEB') or Path(__file__).parents[2] / 'web')
NODE = 'v22.21.1'


def node() -> Path:
    """The folder with node and npm: the installed one if it is new enough, or a private copy."""
    try:
        v = subprocess.run(['node', '--version'], capture_output=True, text=True, check=True).stdout
        if int(re.match(r'v(\d+)', v)[1]) >= 22:
            import shutil
            return Path(shutil.which('node')).parent
    except (OSError, subprocess.SubprocessError, TypeError):
        pass
    if not config.WINDOWS:
        raise RuntimeError('Please install Node.js 22 or newer.')
    folder = config.APPS / f'node-{NODE}-win-x64'
    if not folder.exists():
        sums = httpx.get(f'https://nodejs.org/dist/{NODE}/SHASUMS256.txt', timeout=30, follow_redirects=True).raise_for_status().text
        name = f'node-{NODE}-win-x64.zip'
        sha = next(x.split()[0] for x in sums.splitlines() if x.endswith(name))
        z = models.download(f'https://nodejs.org/dist/{NODE}/{name}', config.HOME / 'downloads' / name, sha)
        with zipfile.ZipFile(z) as f:
            f.extractall(config.APPS)
        z.unlink()
    return folder


def _short(out: str) -> str:
    """The start and end of a long message: the reason is usually near one of them."""
    out = re.sub(r'\x1b\[[0-9;]*m', '', out).strip()
    return out if len(out) < 2000 else f'{out[:1200]}\n...\n{out[-600:]}'


class Tools:
    def __init__(self) -> None:
        folder = node()
        self.node = str(folder / ('node.exe' if config.WINDOWS else 'node'))
        self.npm = str(folder / ('npm.cmd' if config.WINDOWS else 'npm'))
        self.env = {**os.environ, 'PATH': f'{folder}{os.pathsep}{os.environ["PATH"]}', 'WRANGLER_SEND_METRICS': 'false'}

    def run(self, cmd: list[str], show: bool = False, **kw) -> str:
        r = subprocess.run(cmd, cwd=WEB, env={**self.env, **kw.pop('env', {})}, text=True, encoding='utf-8', errors='replace', stdout=None if show else subprocess.PIPE, stderr=None if show else subprocess.STDOUT, **kw)
        if r.returncode:
            raise RuntimeError(f"{' '.join(Path(c).name for c in cmd[1:5])} failed:\n{_short(r.stdout or '')}")
        return r.stdout or ''

    def wrangler(self, *args: str, **kw) -> str:
        return self.run([self.node, str(WEB / 'node_modules/wrangler/bin/wrangler.js'), *args], **kw)


def _list(text: str) -> list[dict]:
    """The JSON list in wrangler's answer, which may have notices around it."""
    m = re.search(r'\[\s*(\{.*\})?\s*\]', text, re.S)
    return json.loads(m[0]) if m else []


def deploy(line: Callable[[str], None]) -> None:
    t, c = Tools(), config.load()
    line('  Preparing the website')
    t.run([t.npm, 'ci', '--no-audit', '--no-fund'])
    t.run([t.npm, 'run', 'build'])
    try:
        signed_in = 'not authenticated' not in t.wrangler('whoami').lower()
    except RuntimeError:
        signed_in = False
    if not signed_in:
        line('  Your browser will open Cloudflare. Sign in there and press Allow. A free account is enough.')
        t.wrangler('login', show=True)
    # Someone may have a Pages project of this name already, so each install gets its own.
    name = c.get('project') or f'promptreel-{secrets.token_hex(2)}'
    config.save(project=name)

    line('  Database')
    find_db = lambda: next((d['uuid'] for d in _list(t.wrangler('d1', 'list', '--json')) if d['name'] == f'{name}-db'), None)  # noqa: E731
    db = find_db()
    if not db:
        t.wrangler('d1', 'create', f'{name}-db', env={'CI': '1'})
        db = find_db()
    line('  Video storage')
    find_kv = lambda: next((k['id'] for k in _list(t.wrangler('kv', 'namespace', 'list')) if k['title'].endswith(f'{name}-files')), None)  # noqa: E731
    kv = find_kv()
    if not kv:
        t.wrangler('kv', 'namespace', 'create', f'{name}-files', env={'CI': '1'})
        kv = find_kv()
    if not db or not kv:
        raise RuntimeError('Cloudflare did not create the database or the storage. Please run the installer again.')

    # wrangler pages reads only wrangler.toml, so the real ids go there while it runs, and the original comes back after.
    toml = WEB / 'wrangler.toml'
    original = toml.read_text('utf-8')
    try:
        toml.write_text(re.sub(r'^id = "0{32}"', f'id = "{kv}"', original.replace('00000000-0000-0000-0000-000000000000', db).replace('"promptreel-db"', f'"{name}-db"').replace('name = "promptreel"', f'name = "{name}"'), flags=re.M), 'utf-8')
        t.wrangler('d1', 'migrations', 'apply', 'DB', '--remote', env={'CI': '1'})
        if not any(p.get('Project Name') == name for p in _list(t.wrangler('pages', 'project', 'list', '--json'))):
            t.wrangler('pages', 'project', 'create', name, '--production-branch', 'main')
        token = c.get('token') or secrets.token_urlsafe(40)
        code = c.get('setupCode') or secrets.token_urlsafe(18)
        config.save(token=token, setupCode=code)
        line('  Connecting the website to this computer')
        for key, value in (('AGENT_TOKEN', token), ('SETUP_CODE', code)):
            t.wrangler('pages', 'secret', 'put', key, '--project-name', name, input=value)
        line('  Publishing')
        out = t.wrangler('pages', 'deploy', 'dist', '--project-name', name, '--branch', 'main', '--commit-dirty=true')
    finally:
        toml.write_text(original, 'utf-8')
    # The project's address can carry a suffix when the plain name is taken.
    domains = next((p.get('Project Domains', '') for p in _list(t.wrangler('pages', 'project', 'list', '--json')) if p.get('Project Name') == name), '')
    m = re.search(r'[\w.-]+\.pages\.dev', domains) or re.search(r'https://\w+\.([\w-]+\.pages\.dev)', out)
    host = m[m.lastindex or 0] if m else f'{name}.pages.dev'
    config.save(site=f'https://{host}')
    line(f'  Waiting for https://{host} to come up')
    for _ in range(40):
        try:
            if httpx.get(f'https://{host}/api/me', timeout=10).status_code == 200:
                return
        except httpx.HTTPError:
            pass
        time.sleep(3)
    line('  It is not answering yet. New addresses can take a few minutes.')
