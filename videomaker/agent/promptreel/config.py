"""Where things live on this computer, and the connection to the website."""
import json
import os
import sys
from pathlib import Path

WINDOWS = sys.platform == 'win32'
HOME = Path(os.environ.get('PROMPTREEL_HOME') or Path.home() / 'Promptreel')
APPS, MODELS, WORK, OUT, LOGS = (HOME / n for n in ('apps', 'models', 'work', 'videos', 'logs'))
FILE = HOME / 'config.json'


def load() -> dict:
    try:
        return json.loads(FILE.read_text('utf-8'))
    except (OSError, ValueError):
        return {}


def save(**changes) -> dict:
    HOME.mkdir(parents=True, exist_ok=True)
    data = {**load(), **changes}
    tmp = FILE.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, indent=2), 'utf-8')
    if not WINDOWS:
        tmp.chmod(0o600)  # it holds the website token
    tmp.replace(FILE)
    return data


def make_folders() -> None:
    for d in (APPS, MODELS, WORK, OUT, LOGS):
        d.mkdir(parents=True, exist_ok=True)
