"""Test fixtures for the BirdNET-Go integration."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from tests.mock_server.fixture import mock_birdnet  # noqa: F401  (fixture)

FIXTURES = Path(__file__).parent / "fixtures"


def load(name: str):
    return json.loads((FIXTURES / name).read_text())


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations):
    """Let Home Assistant load integrations from custom_components/ in tests."""


@pytest.fixture
def detections_recent():
    return load("detections_recent.json")


@pytest.fixture
def health():
    return load("health.json")


@pytest.fixture
def species_daily():
    return load("species_daily.json")


@pytest.fixture
def species_summary():
    return load("species_summary.json")


@pytest.fixture
def realtime():
    return load("realtime.json")


@pytest.fixture
def sse_detection():
    """A real `detection` event captured from a live BirdNET-Go 20260716."""
    return load("sse_detection.json")


@pytest.fixture
def sse_pending():
    """A real `pending` event — in-progress candidates, must be ignored."""
    return load("sse_pending.json")


@pytest.fixture
def audio_level():
    """A real audio-level message captured from a live server."""
    return load("audio_level.json")
