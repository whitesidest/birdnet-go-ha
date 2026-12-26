"""End-to-end tests of BirdNetGoClient against the mock BirdNET-Go server."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from datetime import date, timedelta
import gzip
import time
from typing import Any
from unittest.mock import patch

import aiohttp
from aiohttp import web
import pytest

from custom_components.birdnet_go.api import (
    AccessMode,
    AudioLevelFrame,
    BirdNetGoAuthError,
    BirdNetGoClient,
    BirdNetGoConnectionError,
    BirdNetGoNotFoundError,
    BirdNetGoRateLimitError,
    BirdNetGoResponseError,
    DetectionQuery,
    DetectionStreamEvent,
    MediaKind,
    ReconnectingStream,
    StreamConnected,
    StreamDetection,
)
from tests.mock_server.server import MockBirdNet

MakeClient = Callable[..., BirdNetGoClient]


def _requests(
    mock: MockBirdNet, suffix: str, method: str = "GET"
) -> list[dict[str, Any]]:
    return [
        r for r in mock.requests if r["method"] == method and r["path"].endswith(suffix)
    ]


def _logins(mock: MockBirdNet) -> int:
    return len(_requests(mock, "/api/v2/auth/login", "POST"))


async def _exercise_reads(client: BirdNetGoClient) -> None:
    """Every REST method returns typed, non-empty data."""
    today = date.today()
    health = await client.health()
    assert health.status == "healthy"
    assert health.started_at is not None
    assert await client.audio_sources()
    recent = await client.recent_detections(limit=5)
    assert len(recent) == 5
    page = await client.detections(DetectionQuery(limit=3))
    assert len(page.items) == 3
    assert page.total >= 3
    assert await client.species_daily()
    assert await client.species_daily(today - timedelta(days=1))  # past dates (B6)
    assert await client.species_daily(today + timedelta(days=1)) == ()
    assert await client.species_summary()
    assert await client.species_summary(today - timedelta(days=6), today)
    assert await client.source_counts(today - timedelta(days=6), today)
    counts = await client.daily_counts(today - timedelta(days=6), today)
    assert len(counts) == 7
    sun = await client.sun(today)
    assert sun is not None
    assert sun.date == today


# --- access modes ----------------------------------------------------------------


async def test_open_mode(mock_birdnet: MockBirdNet, make_client: MakeClient) -> None:
    client = make_client()
    with pytest.raises(RuntimeError):
        client.access  # noqa: B018
    access = await client.async_connect()
    assert access.mode is AccessMode.OPEN
    assert not access.via_bypass
    assert not access.security_enabled
    assert access.version == "20260716"
    assert client.access is access
    await _exercise_reads(client)
    assert _logins(mock_birdnet) == 0
    for request in mock_birdnet.requests:
        assert "Authorization" not in request["headers"]
        assert "X-Forwarded-Prefix" not in request["headers"]
        assert request["headers"]["Accept"] == "application/json"
    # The probe never calls auth/status.
    assert not _requests(mock_birdnet, "/auth/status")
    await client.async_close()  # no session, so no logout
    assert not _requests(mock_birdnet, "/auth/logout", "POST")


async def test_open_mode_ignores_a_stored_password(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    access = await make_client(password="unused").async_connect()
    assert access.mode is AccessMode.OPEN
    assert _logins(mock_birdnet) == 0


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_password_mode(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client(password=mock_birdnet.password)
    access = await client.async_connect()
    assert access.mode is AccessMode.PASSWORD
    assert access.security_enabled
    assert not access.private_mode
    assert not access.via_bypass
    login = _requests(mock_birdnet, "/auth/login", "POST")
    assert len(login) == 1
    assert len(mock_birdnet.state.sessions) == 1
    await _exercise_reads(client)
    # Privileged: sound cards come from system/audio/sources.
    assert _requests(mock_birdnet, "/system/audio/sources")
    recent = await client.recent_detections()
    assert all(d.source is not None and d.source.display_name for d in recent)

    await client.async_close()
    assert _requests(mock_birdnet, "/auth/logout", "POST")
    assert not mock_birdnet.state.sessions
    await client.async_close()  # second close does nothing
    assert len(_requests(mock_birdnet, "/auth/logout", "POST")) == 1


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_login_sends_the_fixed_username_and_remember(
    mock_birdnet: MockBirdNet, make_client: MakeClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    bodies: list[Any] = []
    original = aiohttp.ClientSession._request

    async def spy(
        self: aiohttp.ClientSession, method: str, url: Any, **kwargs: Any
    ) -> Any:
        if str(url).endswith("/auth/login"):
            bodies.append(kwargs.get("json"))
        return await original(self, method, url, **kwargs)

    monkeypatch.setattr(aiohttp.ClientSession, "_request", spy)
    await make_client(password=mock_birdnet.password).async_connect()
    assert bodies == [
        {
            "username": "birdnet-client",
            "password": mock_birdnet.password,
            "rememberBrowser": True,
        }
    ]


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_wrong_password(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    with pytest.raises(BirdNetGoAuthError) as err:
        await make_client(password="wrong").async_connect()
    assert "wrong" not in str(err.value)


@pytest.mark.parametrize("mock_birdnet", ["guest"], indirect=True)
async def test_guest_mode(mock_birdnet: MockBirdNet, make_client: MakeClient) -> None:
    client = make_client()
    access = await client.async_connect()
    assert access.mode is AccessMode.GUEST
    assert not access.privileged
    assert _logins(mock_birdnet) == 0
    recent = await client.recent_detections()
    assert recent
    assert all(d.source is None for d in recent)  # stripped for guests
    sources = await client.audio_sources()
    assert all(s.name.startswith("camera-") for s in sources)
    # A guest never asks for the session-only listing.
    assert not _requests(mock_birdnet, "/system/audio/sources")
    await client.async_close()
    assert not _requests(mock_birdnet, "/auth/logout", "POST")


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_private_mode_needs_a_password(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    with pytest.raises(BirdNetGoAuthError):
        await make_client().async_connect()
    client = make_client(password=mock_birdnet.password)
    access = await client.async_connect()
    assert access.mode is AccessMode.PASSWORD
    assert access.private_mode
    await _exercise_reads(client)


@pytest.mark.parametrize(
    "mock_birdnet", [{"mode": "password", "base_path": "/birdnet"}], indirect=True
)
async def test_base_path(mock_birdnet: MockBirdNet, make_client: MakeClient) -> None:
    assert mock_birdnet.url.endswith("/birdnet")
    client = make_client(password=mock_birdnet.password, url=mock_birdnet.url + "/")
    assert client.base_url == mock_birdnet.url
    probe = await client.async_probe()
    assert probe.base_path == "/birdnet"
    access = await client.async_connect()
    assert access.mode is AccessMode.PASSWORD
    await _exercise_reads(client)
    assert all(r["path"].startswith("/birdnet/api/v2/") for r in mock_birdnet.requests)


def test_base_url_must_be_absolute(http_session: Any) -> None:
    with pytest.raises(ValueError, match="absolute"):
        BirdNetGoClient(http_session, "birdnet.example:8080")


async def test_detections_filters(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client()
    await client.async_connect()
    crow = mock_birdnet.emit(species="American Crow", confidence=0.95)
    page = await client.detections(
        DetectionQuery(
            limit=10,
            species=crow.scientific_name,
            min_confidence=0.9,
            start_date=date.today(),
            end_date=date.today(),
        )
    )
    assert page.items
    assert all(d.scientific_name == crow.scientific_name for d in page.items)
    assert all(d.confidence >= 0.9 for d in page.items)
    query = _requests(mock_birdnet, "/api/v2/detections")[-1]["query"]
    assert query["queryType"] == "species"
    assert query["confidence"] == ">=90"
    assert "includeWeather" not in query
    with pytest.raises(ValueError, match="both"):
        await client.species_summary(start=date.today())


# --- staying signed in -----------------------------------------------------------
#
# Session expiry is tested against a private server: with privateMode off, the
# public routes keep answering (with the guest view) after a session ends, so
# only session-only routes see the 401.


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_session_expiry_on_a_session_only_route(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client(password=mock_birdnet.password)
    await client.async_connect()
    mock_birdnet.expire_sessions()
    assert await client.audio_sources()
    assert _requests(mock_birdnet, "/system/audio/sources")[-1]
    assert _logins(mock_birdnet) == 2


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_session_expiry_relogs_in_once(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client(password=mock_birdnet.password)
    await client.async_connect()
    mock_birdnet.expire_sessions()
    assert (await client.health()).status == "healthy"
    assert _logins(mock_birdnet) == 2
    assert client.access.mode is AccessMode.PASSWORD


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_concurrent_401s_share_one_login(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client(password=mock_birdnet.password)
    await client.async_connect()
    mock_birdnet.expire_sessions()
    results = await asyncio.gather(
        client.health(),
        client.recent_detections(),
        client.species_daily(),
        client.audio_sources(),
        client.species_summary(),
    )
    assert all(results)
    assert _logins(mock_birdnet) == 2


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_relogin_rate_limit(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client(password=mock_birdnet.password)
    await client.async_connect()
    mock_birdnet.expire_sessions()
    await client.health()
    # A second expiry within LOGIN_MIN_INTERVAL does not log in again.
    mock_birdnet.expire_sessions()
    with pytest.raises(BirdNetGoResponseError) as err:
        await client.health()
    assert err.value.status == 401
    assert _logins(mock_birdnet) == 2
    # Outside the window it does.
    client.login_min_interval = 0
    await client.health()
    assert _logins(mock_birdnet) == 3


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_failed_relogin_is_remembered(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client(password=mock_birdnet.password)
    await client.async_connect()
    mock_birdnet.config.password = "changed"
    mock_birdnet.expire_sessions()
    with pytest.raises(BirdNetGoAuthError):
        await client.health()
    # Inside the window the same error comes back without another login.
    with pytest.raises(BirdNetGoAuthError):
        await client.health()
    assert _logins(mock_birdnet) == 2


async def test_mode_change_open_to_password(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client(password=mock_birdnet.password)
    assert (await client.async_connect()).mode is AccessMode.OPEN
    mock_birdnet.set_mode("password")
    await client.audio_sources()  # 401, reconnect, retry
    assert client.access.mode is AccessMode.PASSWORD


@pytest.mark.parametrize("mock_birdnet", ["guest"], indirect=True)
async def test_guest_server_turns_private(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client()
    await client.async_connect()
    mock_birdnet.set_mode("private")
    with pytest.raises(BirdNetGoAuthError):
        await client.health()


async def test_401_before_connect_is_an_auth_error(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    mock_birdnet.set_mode("private")
    with pytest.raises(BirdNetGoAuthError):
        await make_client().health()


# --- CSRF ------------------------------------------------------------------------


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_unsafe_requests_send_the_csrf_token(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client(password=mock_birdnet.password)
    await client.async_connect()
    # Like auth_flow/csrf_probe.json: with the token the request reaches the
    # router, which has no such route (404 rather than 403).
    with pytest.raises(BirdNetGoNotFoundError):
        await client._request("POST", "detections/search", json_body={})
    post = _requests(mock_birdnet, "/detections/search", "POST")[-1]
    assert post["headers"]["X-CSRF-Token"] == mock_birdnet.state.csrf_token
    # Login and logout are exempt and carry no token.
    login = _requests(mock_birdnet, "/auth/login", "POST")[-1]
    assert "X-CSRF-Token" not in login["headers"]
    for request in mock_birdnet.requests:
        if request["method"] == "GET":
            assert "X-CSRF-Token" not in request["headers"]


# --- media -----------------------------------------------------------------------


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_media(mock_birdnet: MockBirdNet, make_client: MakeClient) -> None:
    client = make_client(password=mock_birdnet.password)
    await client.async_connect()
    detection = (await client.recent_detections(limit=1))[0]

    async with client.media(
        MediaKind.SPECIES_IMAGE, detection.scientific_name
    ) as media:
        assert media.status == 200
        assert media.content_type == "image/png"
        body = await media.read()
        assert body.startswith(b"\x89PNG")
    image = _requests(mock_birdnet, "/api/v2/media/image/" + detection.scientific_name)
    assert image

    async with client.media(MediaKind.SPECTROGRAM, detection.id) as media:
        assert media.content_type == "image/png"
        assert media.content_length

    async with client.media(
        MediaKind.AUDIO, str(detection.id), range_header="bytes=0-99"
    ) as media:
        assert media.content_type == "audio/wav"
        size = 0
        async for chunk in media.iter_chunks(1024):
            size += len(chunk)
        assert size > 0
    audio = _requests(mock_birdnet, "/api/v2/media/audio")[-1]
    assert audio["query"] == {"id": str(detection.id)}
    assert audio["headers"]["Range"] == "bytes=0-99"

    with pytest.raises(BirdNetGoNotFoundError):
        async with client.media(MediaKind.SPECTROGRAM, 999999999):
            pass
    with pytest.raises(ValueError, match="invalid literal"):
        client.media(MediaKind.AUDIO, "abc")
    with pytest.raises(ValueError, match="empty"):
        client.media(MediaKind.SPECIES_IMAGE, " ")

    # Media re-logs in like everything else.
    mock_birdnet.expire_sessions()
    async with client.media(MediaKind.SPECTROGRAM, detection.id) as media:
        assert media.status == 200
    assert _logins(mock_birdnet) == 2


# --- streams ---------------------------------------------------------------------


async def _drain(events: AsyncIterator[Any]) -> None:
    async for _ in events:
        pass


async def test_detection_events(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client()
    await client.async_connect()
    events = client.detection_events()
    assert isinstance(await anext(events), StreamConnected)
    emitted = mock_birdnet.emit(species="American Crow")
    while not isinstance(item := await anext(events), StreamDetection):
        pass
    assert item.detection.id == emitted.id
    assert item.detection.source is not None
    assert item.detection.source.registry_id == emitted.source.registry_id
    stream_request = _requests(mock_birdnet, "/detections/stream")[-1]
    assert stream_request["headers"]["Accept"] == "text/event-stream"

    mock_birdnet.disconnect_streams()
    with pytest.raises(BirdNetGoConnectionError):
        await _drain(events)
    await events.aclose()


async def test_audio_level_frames(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client()
    await client.async_connect()
    frames = client.audio_level_frames()
    assert await anext(frames) == ()  # connection opened
    await mock_birdnet.wait_for_clients("audio")
    mock_birdnet.emit_levels({"Deck": 55})
    frame = await anext(frames)
    by_name = {sample.name: sample.level for sample in frame}
    assert by_name["Deck"] == 55
    await frames.aclose()


class Collector:
    """Callbacks for a ReconnectingStream, with a way to wait for items."""

    def __init__(self) -> None:
        self.items: list[Any] = []
        self.states: list[tuple[bool, Exception | None]] = []
        self.changed = asyncio.Event()

    def on_item(self, item: Any) -> None:
        self.items.append(item)
        self.changed.set()

    def on_state(self, connected: bool, error: Exception | None) -> None:
        self.states.append((connected, error))
        self.changed.set()

    async def wait(self, predicate: Callable[[], bool]) -> None:
        async with asyncio.timeout(5):
            while not predicate():
                self.changed.clear()
                await self.changed.wait()

    def detections(self) -> list[int]:
        return [i.detection.id for i in self.items if isinstance(i, StreamDetection)]


def _stream(
    client: BirdNetGoClient, collector: Collector
) -> ReconnectingStream[DetectionStreamEvent]:
    return ReconnectingStream(
        client.detection_events,
        collector.on_item,
        collector.on_state,
        backoff_min=0.01,
        backoff_max=0.05,
    )


@pytest.mark.parametrize("mock_birdnet", ["open", "password", "guest"], indirect=True)
async def test_stream_reconnects_after_disconnect(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client(
        password=mock_birdnet.password
        if mock_birdnet.config.mode == "password"
        else None
    )
    await client.async_connect()
    collector = Collector()
    task = asyncio.create_task(_stream(client, collector).run())
    try:
        await mock_birdnet.wait_for_clients("detections")
        first = mock_birdnet.emit()
        await collector.wait(lambda: first.id in collector.detections())

        mock_birdnet.disconnect_streams()
        await collector.wait(
            lambda: [s for s, _ in collector.states] == [True, False, True]
        )
        await mock_birdnet.wait_for_clients("detections")
        second = mock_birdnet.emit()
        await collector.wait(lambda: second.id in collector.detections())
        assert isinstance(collector.states[1][1], BirdNetGoConnectionError)
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_stream_relogs_in_after_session_expiry(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client(password=mock_birdnet.password)
    await client.async_connect()
    collector = Collector()
    task = asyncio.create_task(_stream(client, collector).run())
    try:
        await mock_birdnet.wait_for_clients("detections")
        mock_birdnet.expire_sessions()
        mock_birdnet.disconnect_streams()
        await collector.wait(
            lambda: [s for s, _ in collector.states] == [True, False, True]
        )
        assert _logins(mock_birdnet) == 2
        await mock_birdnet.wait_for_clients("detections")
        emitted = mock_birdnet.emit()
        await collector.wait(lambda: emitted.id in collector.detections())
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


@pytest.mark.parametrize("mock_birdnet", ["guest"], indirect=True)
async def test_stream_stops_when_the_server_turns_private(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client()
    await client.async_connect()
    collector = Collector()
    stream = _stream(client, collector)
    task = asyncio.create_task(stream.run())
    await mock_birdnet.wait_for_clients("detections")
    mock_birdnet.set_mode("private")  # also drops the open stream
    async with asyncio.timeout(5):
        await task  # ends on its own
    connected, error = collector.states[-1]
    assert not connected
    assert isinstance(error, BirdNetGoAuthError)


async def test_audio_stream_reconnects(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client()
    await client.async_connect()
    collector = Collector()
    stream: ReconnectingStream[AudioLevelFrame] = ReconnectingStream(
        client.audio_level_frames,
        collector.on_item,
        collector.on_state,
        backoff_min=0.01,
    )
    task = asyncio.create_task(stream.run())
    try:
        await collector.wait(lambda: collector.states == [(True, None)])
        mock_birdnet.disconnect_streams()
        await collector.wait(
            lambda: [s for s, _ in collector.states] == [True, False, True]
        )
        await mock_birdnet.wait_for_clients("audio")
        mock_birdnet.emit_levels({"Deck": 12})
        await collector.wait(lambda: any(collector.items[-1:]))
        assert {s.name: s.level for s in collector.items[-1]}["Deck"] == 12
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


async def test_audio_longer_than_the_media_timeout_is_not_cut_off(
    stub_server, http_session: aiohttp.ClientSession
) -> None:
    async def clip(request: web.Request) -> web.StreamResponse:
        response = web.StreamResponse(headers={"Content-Type": "audio/wav"})
        await response.prepare(request)
        for _ in range(6):
            await response.write(b"x")
            await asyncio.sleep(0.1)
        return response

    app = web.Application()
    app.router.add_get("/api/v2/media/audio", clip)
    client = BirdNetGoClient(http_session, await stub_server(app))
    with patch("custom_components.birdnet_go.api.client.MEDIA_TIMEOUT", 0.4):
        async with client.media(MediaKind.AUDIO, 1) as response:
            body = b"".join([chunk async for chunk in response.iter_chunks()])
    assert body == b"x" * 6


# --- security review (D4) ----------------------------------------------------


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_rejected_password_is_never_posted_again(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    """After the server rejects the password, the client stops logging in."""
    client = make_client(password=mock_birdnet.password)
    await client.async_connect()
    mock_birdnet.config.password = "changed"
    mock_birdnet.expire_sessions()
    with pytest.raises(BirdNetGoAuthError):
        await client.health()
    assert _logins(mock_birdnet) == 2
    # Even once the re-login interval has passed, the stale password stays put.
    client.login_min_interval = 0
    for _ in range(5):
        with pytest.raises(BirdNetGoAuthError):
            await client.health()
        with pytest.raises(BirdNetGoAuthError):
            async with client.media(MediaKind.SPECTROGRAM, 1):
                pass
    assert _logins(mock_birdnet) == 2
    # A new client (built after reauth or a reload) logs in again.
    fresh = make_client(password="changed")
    await fresh.async_connect()
    assert _logins(mock_birdnet) == 3


async def _config(request: web.Request) -> web.Response:
    """``/app/config`` of a private server with password sign-in."""
    return web.json_response(
        {
            "version": "x",
            "csrfToken": "t",
            "security": {
                "enabled": True,
                "accessAllowed": False,
                "privateMode": True,
                "authConfig": {"basicEnabled": True},
            },
        }
    )


def _private_app(login_429: dict[str, str]) -> tuple[web.Application, list[str]]:
    """Signs in once, then answers 401 to health and 429 to every later login."""
    logins: list[str] = []

    async def login(request: web.Request) -> web.Response:
        logins.append(request.path)
        if len(logins) > 1:
            return web.json_response({}, status=429, headers=login_429)
        return web.json_response({"success": True})

    async def health(request: web.Request) -> web.Response:
        return web.json_response({}, status=401)

    app = web.Application()
    app.router.add_get("/api/v2/app/config", _config)
    app.router.add_post("/api/v2/auth/login", login)
    app.router.add_get("/api/v2/health", health)
    return app, logins


@pytest.mark.parametrize(
    ("headers", "wait"),
    [({}, 30.0), ({"Retry-After": "1"}, 30.0), ({"Retry-After": "120"}, 120.0)],
)
async def test_rate_limited_login_backs_off(
    stub_server,
    http_session: aiohttp.ClientSession,
    headers: dict[str, str],
    wait: float,
) -> None:
    app, logins = _private_app(headers)
    client = BirdNetGoClient(http_session, await stub_server(app), password="pw")
    await client.async_connect()
    client.login_min_interval = 0
    with pytest.raises(BirdNetGoRateLimitError):
        await client.health()
    assert len(logins) == 2
    # max(30 s, Retry-After) must pass before the next attempt.
    assert client._rate_limited_until is not None
    remaining = client._rate_limited_until - time.monotonic()
    assert wait - 1 < remaining <= wait
    for _ in range(3):
        with pytest.raises(BirdNetGoRateLimitError):
            await client.health()
    assert len(logins) == 2
    # Once the wait is over, it tries again.
    client._rate_limited_until = time.monotonic() - 1
    with pytest.raises(BirdNetGoRateLimitError):
        await client.health()
    assert len(logins) == 3


async def test_logout_does_not_follow_redirects(
    stub_server, http_session: aiohttp.ClientSession
) -> None:
    followed: list[str] = []

    async def elsewhere(request: web.Request) -> web.Response:
        followed.append(request.path)
        return web.Response()

    other = web.Application()
    other.router.add_route("*", "/{tail:.*}", elsewhere)
    target = await stub_server(other)

    async def login(request: web.Request) -> web.Response:
        return web.json_response(
            {"success": True, "redirectUrl": "/api/v2/auth/callback?code=x"}
        )

    async def callback(request: web.Request) -> web.Response:
        return web.Response()

    async def logout(request: web.Request) -> web.Response:
        return web.Response(status=307, headers={"Location": f"{target}/steal"})

    app = web.Application()
    app.router.add_get("/api/v2/app/config", _config)
    app.router.add_post("/api/v2/auth/login", login)
    app.router.add_get("/api/v2/auth/callback", callback)
    app.router.add_post("/api/v2/auth/logout", logout)
    client = BirdNetGoClient(http_session, await stub_server(app), password="pw")
    await client.async_connect()
    await client.async_close()
    assert followed == []


async def test_media_asks_for_identity_encoding(
    mock_birdnet: MockBirdNet, make_client: MakeClient
) -> None:
    client = make_client()
    await client.async_connect()
    for kind, ident in (
        (MediaKind.SPECIES_IMAGE, "Corvus brachyrhynchos"),
        (MediaKind.AUDIO, 1),
    ):
        try:
            async with client.media(kind, ident) as response:
                assert response.content_encoding is None
        except BirdNetGoNotFoundError:
            pass
    for path in ("/api/v2/media/image/Corvus brachyrhynchos", "/api/v2/media/audio"):
        request = _requests(mock_birdnet, path)[-1]
        assert request["headers"]["Accept-Encoding"] == "identity"


async def test_media_reports_an_unrequested_encoding(
    stub_server, http_session: aiohttp.ClientSession
) -> None:
    async def clip(request: web.Request) -> web.Response:
        body = gzip.compress(b"RIFF" + bytes(1000))
        return web.Response(
            body=body, headers={"Content-Type": "audio/wav", "Content-Encoding": "gzip"}
        )

    app = web.Application()
    app.router.add_get("/api/v2/media/audio", clip)
    client = BirdNetGoClient(http_session, await stub_server(app))
    async with client.media(MediaKind.AUDIO, 1) as response:
        assert response.content_encoding == "gzip"
        assert len(await response.read()) == 1004
