"""What this computer has, and which set of models suits it."""
import csv
import io
import platform
import re
import shutil
import subprocess

import psutil

from . import config

GB = 1024 ** 3


def _run(*cmd: str) -> str:
    try:
        flags = 0x08000000 if config.WINDOWS else 0  # no console window
        return subprocess.run(cmd, capture_output=True, text=True, timeout=20, creationflags=flags).stdout
    except (OSError, subprocess.SubprocessError, ValueError):
        return ''


def nvidia() -> dict | None:
    rows = list(csv.reader(io.StringIO(_run('nvidia-smi', '--query-gpu=name,memory.total,memory.used,utilization.gpu,driver_version', '--format=csv,noheader,nounits'))))
    rows = [[c.strip() for c in r] for r in rows if len(r) >= 5]
    if not rows:
        return None
    num = lambda s: float(s) if re.fullmatch(r'[\d.]+', s) else 0.0  # noqa: E731
    r = max(rows, key=lambda x: num(x[1]))
    return {'maker': 'nvidia', 'name': r[0], 'vramGb': round(num(r[1]) / 1024, 1), 'usedGb': round(num(r[2]) / 1024, 1), 'load': int(num(r[3])), 'driver': r[4]}


def other_gpu() -> dict | None:
    """Windows only: AMD and Intel cards from the display-adapter registry keys, which hold the real memory size."""
    if not config.WINDOWS:
        return None
    script = (r"Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*' -ErrorAction SilentlyContinue | "
              r"Where-Object DriverDesc | ForEach-Object { \"$($_.DriverDesc)|$($_.'HardwareInformation.qwMemorySize')\" }")
    best = None
    for line in _run('powershell', '-NoProfile', '-Command', script).splitlines():
        name, _, size = line.partition('|')
        gb = round(int(size) / GB, 1) if size.strip().isdigit() else 0
        maker = 'amd' if re.search(r'amd|radeon', name, re.I) else 'intel' if re.search(r'intel', name, re.I) else None
        if maker and (not best or gb > best['vramGb']):
            best = {'maker': maker, 'name': name.strip(), 'vramGb': gb, 'usedGb': 0, 'load': None, 'driver': ''}
    return best


def look() -> dict:
    mem = psutil.virtual_memory()
    config.HOME.mkdir(parents=True, exist_ok=True)
    return {
        'os': f'{platform.system()} {platform.release()}', 'cpu': platform.processor() or platform.machine(), 'cores': psutil.cpu_count(logical=False) or psutil.cpu_count() or 1,
        'ramGb': round(mem.total / GB, 1), 'ramFreeGb': round(mem.available / GB, 1), 'cpuLoad': psutil.cpu_percent(interval=None),
        'diskFreeGb': round(shutil.disk_usage(config.HOME).free / GB, 1), 'gpu': nvidia() or other_gpu(),
    }


def old_nvidia(gpu: dict | None) -> bool:
    """GeForce 10 series and older need the build made for older cards."""
    return bool(gpu and gpu['maker'] == 'nvidia' and re.search(r'\b(GTX\s*(9|10)\d\d|GT\s*\d{3,4}|TITAN X|MX\d+|P\d{4}|M\d{4})\b', gpu['name'], re.I))


def usable_gpu(gpu: dict | None) -> bool:
    return bool(gpu and gpu['maker'] in ('nvidia', 'amd') and gpu['vramGb'] >= 3.5)


def motion(hw: dict) -> str | None:
    """The size of moving clips this computer can make, or None when it would take hours."""
    gpu = hw['gpu']
    if not usable_gpu(gpu) or gpu['vramGb'] < 5.5 or hw['ramGb'] < 15:
        return None
    return 'full' if gpu['vramGb'] >= 11 else 'medium' if gpu['vramGb'] >= 7.5 else 'small'


def tier(hw: dict) -> str:
    gpu = hw['gpu']
    # A 6 GB card can do it too when there is plenty of ordinary memory to hold the part that does not fit.
    if usable_gpu(gpu) and (gpu['vramGb'] >= 7.5 and hw['ramGb'] >= 15 or gpu['vramGb'] >= 5.5 and hw['ramGb'] >= 30):
        return 'quality'
    return 'light'
