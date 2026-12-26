"""A mock BirdNET-Go server for tests and local development.

It serves the endpoints in ``docs/api-contract.md`` from
``tests/fixtures/v2``. It deliberately imports no Home Assistant code, so
``python -m tests.mock_server`` runs on aiohttp alone.
"""

from .server import MockBirdNet
from .state import MODES, MockConfig

__all__ = ["MODES", "MockBirdNet", "MockConfig"]
