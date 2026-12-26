"""Run the mock as a process: ``python -m tests.mock_server --mode password``."""

from __future__ import annotations

import argparse

from aiohttp import web

from .app import create_app
from .state import MODES, MockConfig


def main() -> None:
    defaults = MockConfig()
    parser = argparse.ArgumentParser(
        prog="python -m tests.mock_server", description="Mock BirdNET-Go server."
    )
    parser.add_argument("--host", default="127.0.0.1", help="bind address")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--mode", choices=MODES, default="open")
    parser.add_argument("--username", default=defaults.username)
    parser.add_argument("--password", default=defaults.password)
    parser.add_argument("--base-path", default="", help="serve under a prefix")
    parser.add_argument(
        "--interval",
        type=float,
        default=10.0,
        help="seconds between synthetic detections, 0 to disable",
    )
    parser.add_argument(
        "--audio-interval",
        type=float,
        default=0.5,
        help="seconds between audio-level messages, 0 to disable",
    )
    parser.add_argument(
        "--new-species-every",
        type=int,
        default=defaults.new_species_every,
        help="every Nth detection is a new species, 0 to disable",
    )
    args = parser.parse_args()

    config = MockConfig(
        mode=args.mode,
        username=args.username,
        password=args.password,
        base_path=args.base_path,
        detection_interval=args.interval,
        audio_interval=args.audio_interval,
        new_species_every=args.new_species_every,
    )
    print(
        f"Mock BirdNET-Go ({config.mode} mode) on "
        f"http://{args.host}:{args.port}{config.base_path}"
    )
    if config.mode != "open":
        print(f"Sign in as {config.username!r} with password {config.password!r}")
    web.run_app(
        create_app(config),
        host=args.host,
        port=args.port,
        print=None,
        shutdown_timeout=1,
    )


if __name__ == "__main__":
    main()
