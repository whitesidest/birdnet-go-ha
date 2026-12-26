"""Run the mock in the current event loop and control it from Python."""

from __future__ import annotations

import asyncio
from collections import deque
from typing import Any

from aiohttp import web

from .app import STATE, create_app
from .state import Detection, MockConfig


class MockBirdNet:
    """A running mock server plus the controls tests need."""

    def __init__(self, config: MockConfig | None = None, **options: Any) -> None:
        self.config = config or MockConfig(**options)
        self.app = create_app(self.config)
        self.state = self.app[STATE]
        self.host = "127.0.0.1"
        self.port = 0
        self._runner: web.AppRunner | None = None

    @property
    def url(self) -> str:
        """Base URL, including any configured base path."""
        return f"http://{self.host}:{self.port}{self.config.base_path}"

    @property
    def requests(self) -> deque[dict[str, Any]]:
        """Recent API requests: method, path, query and headers."""
        return self.state.requests

    @property
    def password(self) -> str:
        return self.config.password

    async def start(self, host: str = "127.0.0.1", port: int = 0) -> MockBirdNet:
        self._runner = web.AppRunner(self.app, shutdown_timeout=1)
        await self._runner.setup()
        site = web.TCPSite(self._runner, host, port)
        await site.start()
        self.host = host
        self.port = self._runner.addresses[0][1]
        return self

    async def stop(self) -> None:
        if self._runner:
            await self._runner.cleanup()
            self._runner = None

    def emit(self, **kwargs: Any) -> Detection:
        """Push a detection now; see ``MockState.add_detection`` for arguments."""
        return self.state.add_detection(**kwargs)

    def emit_levels(self, levels: dict[str, int] | None = None) -> None:
        self.state.emit_levels(levels)

    def set_mode(self, mode: str) -> None:
        """Switch access mode and drop open streams."""
        self.state.set_mode(mode)

    def expire_sessions(self) -> None:
        self.state.sessions.clear()

    def media_not_ready(
        self, kind: str, ident: str | int, retry_after: int | None = 5
    ) -> None:
        """Answer ``503`` for this media (``species``, ``spectrogram``, ``audio``)."""
        self.state.not_ready[(kind, str(ident))] = retry_after

    def media_ready(self, kind: str, ident: str | int) -> None:
        self.state.not_ready.pop((kind, str(ident)), None)

    def disconnect_streams(self) -> None:
        self.state.close_streams()

    async def wait_for_clients(self, kind: str = "detections", count: int = 1) -> None:
        """Wait until ``count`` SSE clients of ``kind`` are connected."""
        async with asyncio.timeout(5):
            while self.state.subscriber_count(kind) < count:  # noqa: ASYNC110
                await asyncio.sleep(0.01)
