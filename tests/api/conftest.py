"""Fixtures for the API client tests."""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable
import json
from pathlib import Path
from typing import Any

import aiohttp
from aiohttp import web
from aiohttp.test_utils import TestServer
import pytest

from custom_components.birdnet_go.api import BirdNetGoClient
from tests.mock_server.server import MockBirdNet

V2 = Path(__file__).parent.parent / "fixtures" / "v2"


def load_v2(mode: str, name: str) -> Any:
    return json.loads((V2 / mode / f"{name}.json").read_text())


@pytest.fixture
async def http_session() -> AsyncIterator[aiohttp.ClientSession]:
    """A dedicated session with an unsafe cookie jar, as §2.3 prescribes."""
    async with aiohttp.ClientSession(
        cookie_jar=aiohttp.CookieJar(unsafe=True)
    ) as session:
        yield session


@pytest.fixture
def make_client(
    http_session: aiohttp.ClientSession, mock_birdnet: MockBirdNet
) -> Callable[..., BirdNetGoClient]:
    def make(password: str | None = None, url: str | None = None) -> BirdNetGoClient:
        return BirdNetGoClient(http_session, url or mock_birdnet.url, password=password)

    return make


@pytest.fixture
async def stub_server(
    socket_enabled: None,
) -> AsyncIterator[Callable[[web.Application], Any]]:
    """Start hand-written aiohttp apps for status codes the mock does not emit."""
    servers: list[TestServer] = []

    async def start(app: web.Application) -> str:
        server = TestServer(app, host="127.0.0.1")
        await server.start_server()
        servers.append(server)
        return str(server.make_url("")).rstrip("/")

    yield start
    for server in servers:
        await server.close()
