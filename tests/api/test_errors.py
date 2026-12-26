"""The error taxonomy and the login edge cases, against hand-written servers."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import date
from typing import Any

import aiohttp
from aiohttp import web
import pytest
from yarl import URL

from custom_components.birdnet_go.api import (
    AccessMode,
    BirdNetGoAuthError,
    BirdNetGoAuthUnsupportedError,
    BirdNetGoClient,
    BirdNetGoConnectionError,
    BirdNetGoError,
    BirdNetGoNotFoundError,
    BirdNetGoNotReadyError,
    BirdNetGoParseError,
    BirdNetGoRateLimitError,
    BirdNetGoResponseError,
    BirdNetGoTimeoutError,
    MediaKind,
)
from custom_components.birdnet_go.api import client as client_module

from .conftest import load_v2

StubServer = Callable[[web.Application], Any]


def _config(
    *,
    allowed: bool = True,
    basic: bool = True,
    private: bool | None = False,
    providers: list[str] | None = None,
) -> dict[str, Any]:
    security: dict[str, Any] = {
        "enabled": not allowed or private is not None,
        "accessAllowed": allowed,
        "authConfig": {"basicEnabled": basic, "enabledProviders": providers or []},
    }
    if private is not None:
        security["privateMode"] = private
    return {"csrfToken": "t", "security": security, "version": "1", "basePath": ""}


def _app(config: dict[str, Any], **routes: Callable[..., Any]) -> web.Application:
    async def app_config(request: web.Request) -> web.Response:
        return web.json_response(config)

    app = web.Application()
    app.router.add_get("/api/v2/app/config", app_config)
    for path, handler in routes.items():
        method, _, route = path.partition(" ")
        app.router.add_route(method, f"/api/v2/{route}", handler)
    return app


def _status(status: int, **headers: str) -> Callable[[web.Request], Any]:
    async def handler(request: web.Request) -> web.Response:
        return web.json_response({"error": "nope"}, status=status, headers=headers)

    return handler


def _body(body: Any) -> Callable[[web.Request], Any]:
    async def handler(request: web.Request) -> web.Response:
        if isinstance(body, str):
            return web.Response(text=body, content_type="text/html")
        return web.json_response(body)

    return handler


async def _client(
    stub_server: StubServer,
    session: aiohttp.ClientSession,
    app: web.Application,
    password: str | None = None,
) -> BirdNetGoClient:
    url = await stub_server(app)
    return BirdNetGoClient(session, url, password=password)


@pytest.mark.parametrize(
    ("handler", "error", "status", "retry_after"),
    [
        (_status(404), BirdNetGoNotFoundError, 404, None),
        (_status(429, **{"Retry-After": "7"}), BirdNetGoRateLimitError, None, 7.0),
        (
            _status(429, **{"Retry-After": "Wed, 21 Oct 2015 07:28:00 GMT"}),
            BirdNetGoRateLimitError,
            None,
            0.0,
        ),
        (_status(503, **{"Retry-After": "5"}), BirdNetGoNotReadyError, 503, 5.0),
        (_status(503), BirdNetGoNotReadyError, 503, None),
        (_status(500), BirdNetGoResponseError, 500, None),
        (_status(403), BirdNetGoResponseError, 403, None),
        (_body("<html>"), BirdNetGoParseError, None, None),
        (_body(["not", "an", "object"]), BirdNetGoParseError, None, None),
    ],
)
async def test_status_mapping(
    stub_server: StubServer,
    http_session: aiohttp.ClientSession,
    handler: Callable[..., Any],
    error: type[BirdNetGoError],
    status: int | None,
    retry_after: float | None,
) -> None:
    client = await _client(
        stub_server, http_session, _app(_config(), **{"GET health": handler})
    )
    await client.async_connect()
    with pytest.raises(error) as caught:
        await client.health()
    if status is not None:
        assert isinstance(caught.value, BirdNetGoResponseError)
        assert caught.value.status == status
    if error in (BirdNetGoRateLimitError, BirdNetGoNotReadyError):
        assert caught.value.retry_after == retry_after  # type: ignore[attr-defined]
    message = str(caught.value)
    assert "/api/v2/health" in message
    assert "127.0.0.1" not in message


async def test_messages_never_name_the_host_or_query(
    stub_server: StubServer, http_session: aiohttp.ClientSession
) -> None:
    client = await _client(
        stub_server,
        http_session,
        _app(_config(), **{"GET analytics/time/daily": _status(500)}),
    )
    await client.async_connect()
    with pytest.raises(BirdNetGoResponseError) as caught:
        await client.daily_counts(
            date(2026, 1, 1), date(2026, 1, 7), species="Secret bird"
        )
    assert str(caught.value) == "GET /api/v2/analytics/time/daily: HTTP 500"


async def test_connection_refused(
    http_session: aiohttp.ClientSession, socket_enabled: None
) -> None:
    client = BirdNetGoClient(http_session, "http://127.0.0.1:9")
    with pytest.raises(BirdNetGoConnectionError) as caught:
        await client.async_connect()
    assert not isinstance(caught.value, BirdNetGoTimeoutError)
    assert "127.0.0.1" not in str(caught.value)


async def test_timeout(
    stub_server: StubServer,
    http_session: aiohttp.ClientSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def slow(request: web.Request) -> web.Response:
        await asyncio.sleep(1)
        return web.json_response({})

    monkeypatch.setattr(client_module, "REQUEST_TIMEOUT", 0.05)
    client = await _client(
        stub_server, http_session, _app(_config(), **{"GET health": slow})
    )
    await client.async_connect()
    with pytest.raises(BirdNetGoTimeoutError):
        await client.health()


async def test_stream_read_timeout_is_a_drop(
    stub_server: StubServer,
    http_session: aiohttp.ClientSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def silent(request: web.Request) -> web.StreamResponse:
        response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await response.prepare(request)
        await response.write(b"event: connected\ndata: {}\n\n")
        await asyncio.sleep(1)
        return response

    monkeypatch.setattr(client_module, "STREAM_READ_TIMEOUT", 0.05)
    client = await _client(
        stub_server, http_session, _app(_config(), **{"GET detections/stream": silent})
    )
    await client.async_connect()
    events = client.detection_events()
    await anext(events)
    with pytest.raises(BirdNetGoTimeoutError):
        await anext(events)
    await events.aclose()


async def test_media_errors(
    stub_server: StubServer, http_session: aiohttp.ClientSession
) -> None:
    client = await _client(
        stub_server,
        http_session,
        _app(
            _config(), **{"GET spectrogram/{id}": _status(503, **{"Retry-After": "3"})}
        ),
    )
    await client.async_connect()
    with pytest.raises(BirdNetGoNotReadyError) as caught:
        async with client.media(MediaKind.SPECTROGRAM, 5):
            pass
    assert caught.value.retry_after == 3.0


# --- detection and login ---------------------------------------------------------


async def test_bypass_is_open_with_security_enabled(
    stub_server: StubServer, http_session: aiohttp.ClientSession
) -> None:
    config = load_v2("auth", "app_config")  # captured through the subnet bypass
    client = await _client(stub_server, http_session, _app(config))
    access = await client.async_connect()
    assert access.mode is AccessMode.OPEN
    assert access.via_bypass
    assert access.private_mode


async def test_oauth_only_server(
    stub_server: StubServer, http_session: aiohttp.ClientSession
) -> None:
    app = _app(_config(allowed=False, basic=False, providers=["google"]))
    client = await _client(stub_server, http_session, app, password="pw")
    with pytest.raises(BirdNetGoAuthUnsupportedError):
        await client.async_connect()


async def test_missing_private_mode_counts_as_false(
    stub_server: StubServer, http_session: aiohttp.ClientSession
) -> None:
    app = _app(
        _config(allowed=False, private=None),
        **{"GET health": _body(load_v2("auth", "health"))},
    )
    client = await _client(stub_server, http_session, app)
    assert (await client.async_connect()).mode is AccessMode.GUEST


async def test_guest_probe_401_means_private(
    stub_server: StubServer, http_session: aiohttp.ClientSession
) -> None:
    app = _app(_config(allowed=False), **{"GET health": _status(401)})
    client = await _client(stub_server, http_session, app)
    with pytest.raises(BirdNetGoAuthError):
        await client.async_connect()


@pytest.mark.parametrize(
    ("handler", "error"),
    [
        (_status(401), BirdNetGoAuthError),
        (_status(429, **{"Retry-After": "60"}), BirdNetGoRateLimitError),
        (_status(400), BirdNetGoResponseError),
        (_status(500), BirdNetGoResponseError),
        (_body({"success": False}), BirdNetGoAuthError),
        (_body(["x"]), BirdNetGoParseError),
    ],
)
async def test_login_outcomes(
    stub_server: StubServer,
    http_session: aiohttp.ClientSession,
    handler: Callable[..., Any],
    error: type[BirdNetGoError],
) -> None:
    app = _app(_config(allowed=False), **{"POST auth/login": handler})
    client = await _client(stub_server, http_session, app, password="hunter2")
    with pytest.raises(error) as caught:
        await client.async_connect()
    assert "hunter2" not in str(caught.value)
    if error is BirdNetGoRateLimitError:
        assert caught.value.retry_after == 60.0  # type: ignore[attr-defined]


async def test_login_without_redirect_needs_no_exchange(
    stub_server: StubServer, http_session: aiohttp.ClientSession
) -> None:
    body = {"success": True, "message": "Authentication is not required on this server"}
    app = _app(_config(allowed=False), **{"POST auth/login": _body(body)})
    client = await _client(stub_server, http_session, app, password="pw")
    assert (await client.async_connect()).mode is AccessMode.PASSWORD


@pytest.mark.parametrize("absolute", [False, True])
async def test_redirect_is_joined_to_the_origin(
    stub_server: StubServer, http_session: aiohttp.ClientSession, absolute: bool
) -> None:
    """``redirectUrl`` already carries the base path (api-contract.md, basePath)."""
    seen: list[str] = []

    async def login(request: web.Request) -> web.Response:
        prefix = "http://elsewhere.example" if absolute else ""
        redirect = (
            f"{prefix}/proxy/api/v2/auth/callback?code=abc&redirect=%2Fproxy%2Fui%2F"
        )
        return web.json_response({"success": True, "redirectUrl": redirect})

    async def callback(request: web.Request) -> web.Response:
        seen.append(request.path_qs)
        response = web.Response(status=302, headers={"Location": "/proxy/ui/"})
        response.set_cookie("birdnet_session", "s", path="/")
        return response

    config = _config(allowed=False)
    app = web.Application()
    app.router.add_get("/proxy/api/v2/app/config", _body(config))
    app.router.add_post("/proxy/api/v2/auth/login", login)
    app.router.add_get("/proxy/api/v2/auth/callback", callback)
    url = await stub_server(app)
    client = BirdNetGoClient(http_session, f"{url}/proxy", password="pw")
    assert (await client.async_connect()).mode is AccessMode.PASSWORD
    assert seen == ["/proxy/api/v2/auth/callback?code=abc&redirect=%2Fproxy%2Fui%2F"]
    assert any(c.key == "birdnet_session" for c in http_session.cookie_jar)


async def test_expired_login_code_is_not_an_auth_failure(
    stub_server: StubServer, http_session: aiohttp.ClientSession
) -> None:
    body = {"success": True, "redirectUrl": "/api/v2/auth/callback?code=old"}
    app = _app(
        _config(allowed=False),
        **{"POST auth/login": _body(body), "GET auth/callback": _status(401)},
    )
    client = await _client(stub_server, http_session, app, password="pw")
    with pytest.raises(BirdNetGoResponseError) as caught:
        await client.async_connect()
    assert caught.value.status == 401


async def test_connect_clears_the_cookie_jar(
    stub_server: StubServer, http_session: aiohttp.ClientSession
) -> None:
    cookies: list[dict[str, str]] = []

    async def app_config(request: web.Request) -> web.Response:
        cookies.append(dict(request.cookies))
        return web.json_response(_config())

    app = web.Application()
    app.router.add_get("/api/v2/app/config", app_config)
    url = await stub_server(app)
    http_session.cookie_jar.update_cookies(
        {"birdnet_session": "stale"}, response_url=URL(url)
    )
    await BirdNetGoClient(http_session, url).async_connect()
    assert cookies == [{}]


async def test_logout_errors_are_ignored(
    stub_server: StubServer, http_session: aiohttp.ClientSession
) -> None:
    body = {"success": True, "redirectUrl": "/api/v2/auth/callback?code=c"}

    async def callback(request: web.Request) -> web.Response:
        return web.Response(status=302, headers={"Location": "/ui/"})

    app = _app(
        _config(allowed=False),
        **{
            "POST auth/login": _body(body),
            "GET auth/callback": callback,
            "POST auth/logout": _status(500),
        },
    )
    client = await _client(stub_server, http_session, app, password="pw")
    await client.async_connect()
    await client.async_close()  # does not raise
    client._url = None  # type: ignore[assignment,method-assign]
    client._owns_session_cookie = True
    await client.async_close()  # even when building the request fails


async def test_verify_ssl_false_is_passed_on(
    http_session: aiohttp.ClientSession,
) -> None:
    client = BirdNetGoClient(http_session, "https://birdnet.example", verify_ssl=False)
    assert client._ssl == {"ssl": False}
    assert BirdNetGoClient(http_session, "https://birdnet.example")._ssl == {}
