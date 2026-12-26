"""The ``mock_birdnet`` pytest fixture (registered in ``tests/conftest.py``).

By default the server is in ``open`` mode and emits nothing on its own. Pass a
mode, or a dict of ``MockConfig`` fields, with indirect parametrisation::

    @pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
    async def test_something(mock_birdnet): ...
"""

from __future__ import annotations

from collections.abc import AsyncIterator

import pytest

from .server import MockBirdNet


@pytest.fixture
async def mock_birdnet(
    request: pytest.FixtureRequest, socket_enabled: None
) -> AsyncIterator[MockBirdNet]:
    """A running mock server; ``.url`` is its base URL."""
    param = getattr(request, "param", {})
    options = {"mode": param} if isinstance(param, str) else dict(param)
    server = MockBirdNet(**options)
    await server.start()
    try:
        yield server
    finally:
        await server.stop()
