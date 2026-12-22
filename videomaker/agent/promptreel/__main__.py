"""python -m promptreel [run | setup [--local] | check | make "an idea" [seconds=15 style=3d ...]]"""
import logging
import logging.handlers
import sys
import threading

from . import config


def main() -> None:
    what = sys.argv[1] if len(sys.argv) > 1 else 'run'
    config.make_folders()
    handlers: list[logging.Handler] = [logging.handlers.RotatingFileHandler(config.LOGS / 'promptreel.log', maxBytes=2_000_000, backupCount=3, encoding='utf-8')]
    if sys.stdout:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
        handlers.append(logging.StreamHandler(sys.stdout))
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(message)s', handlers=handlers)
    for noisy in ('httpx', 'phonemizer'):
        logging.getLogger(noisy).setLevel(logging.ERROR)
    if what == 'run':
        import uvicorn

        from . import agent, panel
        threading.Thread(target=uvicorn.run, args=(panel.app,), kwargs={'host': '127.0.0.1', 'port': panel.PORT, 'log_level': 'warning', 'log_config': None}, daemon=True).start()
        try:
            agent.run()
        except KeyboardInterrupt:
            agent.stopping.set()
            from . import services
            services.stop_all()
    elif what == 'setup':
        from . import setup
        setup.main(local='--local' in sys.argv)
    elif what == 'check':
        from . import setup
        sys.exit(0 if setup.check() else 1)
    elif what == 'make':
        import secrets

        from . import pipeline, services
        o = {'aspect': '9:16', 'seconds': 15, 'resolution': '720p', 'style': 'cinematic', 'voice': 'af_heart', 'music': 'auto', 'captions': 'bold'}
        o.update(a.split('=', 1) for a in sys.argv[3:])
        o['seconds'] = int(o['seconds'])
        video, _, _ = pipeline.make_video({'id': secrets.token_hex(4), 'mode': 'prompt', 'prompt': sys.argv[2], 'options': o}, lambda stage, p, message, **_: print(f'{p:3}% {message}'))
        services.stop_all()
        print(video)
    else:
        raise SystemExit(__doc__)


if __name__ == '__main__':
    main()
