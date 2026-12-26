"""The aiohttp application: BirdNET-Go v2 routes plus the ``/_mock`` control API."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
import contextlib
from copy import deepcopy
from datetime import date, datetime, timedelta
import json
import secrets
import time
from typing import Any
from urllib.parse import quote

from aiohttp import web

from . import media
from .state import (
    STREAM_CLOSED,
    MockConfig,
    MockState,
    Subscriber,
    anonymous_name,
    load_fixture,
    now,
)

STATE = web.AppKey("state", MockState)
Handler = Callable[[web.Request], Awaitable[web.StreamResponse]]

SESSION_COOKIE = "_gothic_session"  # build 20260716
SESSION_MAX_AGE = 604800
CODE_TTL = 60

# Access levels, following the "Auth" column of docs/api-contract.md.
PUBLIC = "public"  # open even in private mode
READ = "read"  # public unless private mode is on
AUTH = "auth"  # needs a session

CSRF_EXEMPT = ("/api/v2/auth/login", "/api/v2/auth/logout", "/api/v2/auth/callback")


# --- request helpers ---------------------------------------------------------


def _state(request: web.Request) -> MockState:
    return request.app[STATE]


def _signed_in(request: web.Request) -> bool:
    return request.cookies.get(SESSION_COOKIE) in _state(request).sessions


def _base_path(request: web.Request) -> str:
    """``X-Ingress-Path`` > ``X-Forwarded-Prefix`` > configured prefix."""
    header = request.headers.get("X-Ingress-Path") or request.headers.get(
        "X-Forwarded-Prefix"
    )
    if header:
        return "/" + header.strip("/") if header.strip("/") else ""
    return _state(request).config.base_path


def _guard(level: str, handler: Handler) -> Handler:
    async def guarded(request: web.Request) -> web.StreamResponse:
        config = _state(request).config
        secured = config.mode != "open"
        authed = not secured or _signed_in(request)
        if secured and level != PUBLIC:
            # A stale bearer token is rejected before anything else is checked.
            if "Authorization" in request.headers:
                return web.json_response(
                    {"error": "Invalid or expired token"}, status=401
                )
            if not authed and (level == AUTH or config.mode == "private"):
                return web.json_response({"error": "Unauthorized"}, status=401)
        request["authed"] = authed
        return await handler(request)

    return guarded


@web.middleware
async def _record_and_csrf(
    request: web.Request, handler: Handler
) -> web.StreamResponse:
    state = _state(request)
    if not request.path.startswith("/_mock"):
        state.requests.append(
            {
                "method": request.method,
                "path": request.path,
                "query": dict(request.query),
                "headers": dict(request.headers),
            }
        )
        path = request.path.removeprefix(state.config.base_path)
        if (
            request.method not in ("GET", "HEAD", "OPTIONS")
            and path not in CSRF_EXEMPT
            and not (
                request.headers.get("X-CSRF-Token")
                == request.cookies.get("csrf")
                == state.csrf_token
            )
        ):
            return web.json_response({"message": "Invalid CSRF token"}, status=403)
    return await handler(request)


def _int(request: web.Request, name: str, default: int) -> int:
    try:
        return int(request.query.get(name, default))
    except ValueError as err:
        raise web.HTTPBadRequest(text=f"invalid {name}") from err


def _date(value: str | None, default: date) -> date:
    if not value:
        return default
    try:
        return date.fromisoformat(value)
    except ValueError as err:
        raise web.HTTPBadRequest(text=f"invalid date {value!r}") from err


# --- config, health, auth ----------------------------------------------------


async def app_config(request: web.Request) -> web.Response:
    state = _state(request)
    mode = state.config.mode
    allowed = request["authed"] = mode == "open" or _signed_in(request)
    payload = load_fixture("app_config")
    payload["csrfToken"] = state.csrf_token
    payload["security"] = {
        "enabled": mode != "open",
        "accessAllowed": allowed,
        "authConfig": {"basicEnabled": mode != "open", "enabledProviders": []},
        "publicAccess": {"liveAudio": False},
        "privateMode": mode == "private",
    }
    payload["basePath"] = _base_path(request)
    if not allowed:
        del payload["freshInstall"], payload["newVersion"]
    response = web.json_response(payload, headers={"Cache-Control": "no-store"})
    response.set_cookie("csrf", state.csrf_token, max_age=1800, path="/")
    return response


def _go_duration(seconds: float) -> str:
    hours, rest = divmod(seconds, 3600)
    minutes, secs = divmod(rest, 60)
    return f"{int(hours)}h{int(minutes)}m{secs:.9f}s"


async def health(request: web.Request) -> web.Response:
    payload = load_fixture("health")
    payload["uptime_seconds"] += time.monotonic() - _state(request).started
    payload["uptime"] = _go_duration(payload["uptime_seconds"])
    payload["timestamp"] = now().isoformat(timespec="seconds")
    return web.json_response(payload)


async def login(request: web.Request) -> web.Response:
    state = _state(request)
    try:
        body = await request.json()
        username = str(body.get("username") or "")
        password = str(body.get("password") or "")
    except (ValueError, AttributeError):
        username = password = ""
    stamp = now().isoformat()

    def fail(status: int, message: str, key: str) -> web.Response:
        return web.json_response(
            {
                "success": False,
                "message": message,
                "timestamp": stamp,
                "error_key": f"errors.auth.{key}",
            },
            status=status,
        )

    if state.config.mode == "open":
        return web.json_response(
            {
                "success": True,
                "message": "Authentication is not required on this server",
                "username": username,
                "timestamp": stamp,
            }
        )
    if not username or not password:
        return fail(400, "Username and password are required", "credentialsRequired")
    if password != state.config.password or (
        state.config.username and username != state.config.username
    ):
        return fail(401, "invalid credentials", "invalidCredentials")

    code = secrets.token_urlsafe(16)
    state.codes[code] = time.monotonic() + CODE_TTL
    base = _base_path(request)
    return web.json_response(
        {
            "success": True,
            "message": "Login successful - complete OAuth flow",
            "username": username,
            "timestamp": stamp,
            "redirectUrl": f"{base}/api/v2/auth/callback?code={code}"
            f"&redirect={quote(base + '/ui/', safe='')}",
        }
    )


async def callback(request: web.Request) -> web.Response:
    state = _state(request)
    expires = state.codes.pop(request.query.get("code", ""), None)
    if expires is None or expires < time.monotonic():
        return web.json_response({"error": "Invalid or expired code"}, status=401)
    session = secrets.token_urlsafe(32)
    state.sessions.add(session)
    response = web.Response(
        status=302, headers={"Location": f"{_base_path(request)}/ui/"}
    )
    response.set_cookie(
        SESSION_COOKIE,
        session,
        max_age=SESSION_MAX_AGE,
        path="/",
        httponly=True,
        samesite="Lax",
        # A Secure cookie would never be sent back over plain HTTP.
        secure=request.scheme == "https",
    )
    return response


async def logout(request: web.Request) -> web.Response:
    _state(request).sessions.discard(request.cookies.get(SESSION_COOKIE, ""))
    response = web.json_response(
        {
            "success": True,
            "message": "Logged out successfully",
            "timestamp": now().isoformat(),
        }
    )
    response.del_cookie(SESSION_COOKIE, path="/")
    return response


async def system_info(request: web.Request) -> web.Response:
    payload = load_fixture("system_info")
    elapsed = int(time.monotonic() - _state(request).started)
    payload["hostname"] = "birdnet-mock"
    payload["uptime_seconds"] += elapsed
    payload["app_uptime_seconds"] += elapsed
    return web.json_response(payload)


def _static(name: str) -> Handler:
    async def handler(request: web.Request) -> web.Response:
        return web.json_response(load_fixture(name))

    return handler


async def sources(request: web.Request) -> web.Response:
    return web.json_response(_state(request).source_list(request["authed"]))


async def audio_sources(request: web.Request) -> web.Response:
    return web.json_response(
        _state(request).source_list(request["authed"], sound_cards=True)
    )


# --- detections --------------------------------------------------------------


async def recent_detections(request: web.Request) -> web.Response:
    state = _state(request)
    limit = max(1, min(_int(request, "limit", 10), 1000))
    return web.json_response(
        [
            state.rest_detection(d, request["authed"])
            for d in reversed(state.detections[-limit:])
        ]
    )


async def detections(request: web.Request) -> web.Response:
    state = _state(request)
    query = request.query
    kind = query.get("queryType", "all")
    rows = list(reversed(state.detections))

    if day := query.get("date"):
        rows = [d for d in rows if d.when.date().isoformat() == day]
    if kind == "hourly" and "hour" in query:
        first = _int(request, "hour", 0)
        span = max(1, _int(request, "duration", 1))
        rows = [d for d in rows if first <= d.when.hour < first + span]
    if species := query.get("species"):
        wanted = species.casefold()
        rows = [
            d
            for d in rows
            if wanted in (d.common_name.casefold(), d.scientific_name.casefold())
        ]
    if search := query.get("search", "").casefold():
        rows = [
            d
            for d in rows
            if search in d.common_name.casefold()
            or search in d.scientific_name.casefold()
        ]
    if start := query.get("start_date"):
        rows = [d for d in rows if d.when.date() >= _date(start, date.min)]
    if end := query.get("end_date"):
        rows = [d for d in rows if d.when.date() <= _date(end, date.max)]
    if source := query.get("source"):
        found = state.find_source(source)
        rows = [d for d in rows if d.source is found]
    if confidence := query.get("confidence"):
        floor = float(confidence.lstrip(">=") or 0)
        floor = floor / 100 if floor > 1 else floor
        rows = [d for d in rows if d.confidence >= floor]
    if query.get("sortBy") == "date_asc":
        rows.reverse()
    elif query.get("sortBy") == "confidence_desc":
        rows.sort(key=lambda d: d.confidence, reverse=True)

    limit = max(1, _int(request, "numResults", 100))
    offset = max(0, _int(request, "offset", 0))
    total = len(rows)
    return web.json_response(
        {
            "data": [
                state.rest_detection(d, request["authed"])
                for d in rows[offset : offset + limit]
            ],
            "total": total,
            "limit": limit,
            "offset": offset,
            "current_page": offset // limit + 1,
            "total_pages": max(1, -(-total // limit)),
        }
    )


# --- analytics ---------------------------------------------------------------


async def species_daily(request: web.Request) -> web.Response:
    state = _state(request)
    day = _date(request.query.get("date"), date.today())
    if day > date.today():
        return web.json_response([])
    source = state.daily if day == date.today() else state.daily_for(day)
    floor = _int(request, "min_confidence", 0) / 100
    rows = sorted(
        (r for r in source if r["max_confidence"] >= floor),
        key=lambda r: r["count"],
        reverse=True,
    )
    if "limit" in request.query:
        rows = rows[: _int(request, "limit", len(rows))]
    return web.json_response(rows)


async def species_summary(request: web.Request) -> web.Response:
    state = _state(request)
    start = request.query.get("start_date")
    end = request.query.get("end_date")
    if not start and not end:
        rows = state.summary_all
    else:
        first, last = _date(start, date.min), _date(end, date.max)
        rows = [
            r
            for r in state.summary_week
            if first <= datetime.fromisoformat(r["last_heard"]).date() <= last
        ]
    return web.json_response(sorted(rows, key=lambda r: r["count"], reverse=True))


async def analytics_sources(request: web.Request) -> web.Response:
    state = _state(request)
    dated = "start_date" in request.query or "end_date" in request.query
    rows = deepcopy(state.analytics_sources_week if dated else state.analytics_sources)
    if not request["authed"]:
        for row in rows:
            row["name"] = anonymous_name(row["id"])
    return web.json_response({"sources": rows})


async def time_daily(request: web.Request) -> web.Response:
    state = _state(request)
    today = date.today()
    end = min(_date(request.query.get("end_date"), today), today)
    start = max(
        _date(request.query.get("start_date"), end - timedelta(days=6)),
        end - timedelta(days=366),
    )
    species = request.query.get("species")
    wanted = state.find_species(species) if species else None
    per_day: dict[date, int] = {}
    if species:
        # One species: counted from the detections the mock knows about.
        for det in state.detections:
            if det.common_name == wanted:
                day = det.when.date()
                per_day[day] = per_day.get(day, 0) + 1
    data = []
    day = end
    while day >= start:
        if species:
            count = per_day.get(day, 0)
        elif day == today:
            count = sum(r["count"] for r in state.daily)
        else:
            count = state.history_count(day)
        data.append({"date": day.isoformat(), "count": count})
        day -= timedelta(days=1)
    return web.json_response(
        {
            "start_date": start.isoformat(),
            "end_date": end.isoformat(),
            "data": data,
            "total": sum(row["count"] for row in data),
        }
    )


async def sun(request: web.Request) -> web.Response:
    payload = load_fixture("sun")
    day = _date(request.query.get("date"), date.today())
    if "start_date" in request.query:
        first = _date(request.query["start_date"], day)
        last = _date(request.query.get("end_date"), first)
        day = first + (last - first) / 2
    payload["date"] = day.isoformat()
    return web.json_response(payload)


# --- media -------------------------------------------------------------------


def _detection_id(request: web.Request, value: str) -> int:
    known = {d.id for d in _state(request).detections}
    if not value.isdigit() or int(value) not in known:
        raise web.HTTPNotFound(text="detection not found")
    return int(value)


def _not_ready(request: web.Request, kind: str, ident: str) -> None:
    """``503`` while a test has marked this media as not ready yet."""
    not_ready = _state(request).not_ready
    if (kind, ident) in not_ready:
        retry_after = not_ready[(kind, ident)]
        headers = {} if retry_after is None else {"Retry-After": str(retry_after)}
        raise web.HTTPServiceUnavailable(text="not ready", headers=headers)


async def media_image(request: web.Request) -> web.Response:
    name = request.match_info["name"]
    if _state(request).find_species(name) is None:
        raise web.HTTPNotFound(text="species not found")
    _not_ready(request, "species", name)
    return web.Response(body=media.png(name), content_type="image/png")


async def spectrogram(request: web.Request) -> web.Response:
    number = _detection_id(request, request.match_info["id"])
    _not_ready(request, "spectrogram", str(number))
    return web.Response(
        body=media.png(f"spectrogram-{number}", 256, 128), content_type="image/png"
    )


def _byte_range(header: str, size: int) -> tuple[int, int] | None:
    """``(first, last)`` of a single ``bytes=`` range; ``None`` if unusable."""
    unit, _, spec = header.partition("=")
    if unit.strip() != "bytes" or "," in spec:
        return None
    first_text, _, last_text = spec.strip().partition("-")
    try:
        if not first_text:  # suffix range: the last N bytes
            length = int(last_text)
            return (max(0, size - length), size - 1) if length > 0 else None
        first = int(first_text)
        last = int(last_text) if last_text else size - 1
    except ValueError:
        return None
    if first >= size or last < first:
        return None
    return first, min(last, size - 1)


async def media_audio(request: web.Request) -> web.Response:
    number = _detection_id(request, request.query.get("id", ""))
    _not_ready(request, "audio", str(number))
    body = media.wav()
    headers = {"Accept-Ranges": "bytes"}
    if header := request.headers.get("Range"):
        span = _byte_range(header, len(body))
        if span is None:
            raise web.HTTPRequestRangeNotSatisfiable(
                headers={"Content-Range": f"bytes */{len(body)}"}
            )
        first, last = span
        headers["Content-Range"] = f"bytes {first}-{last}/{len(body)}"
        return web.Response(
            status=206,
            body=body[first : last + 1],
            content_type="audio/wav",
            headers=headers,
        )
    return web.Response(body=body, content_type="audio/wav", headers=headers)


# --- SSE ---------------------------------------------------------------------


def _frame(event: str | None, data: Any) -> bytes:
    name = f"event: {event}\n" if event else ""
    return f"{name}data: {json.dumps(data)}\n\n".encode()


async def _sse(request: web.Request, kind: str) -> web.StreamResponse:
    state = _state(request)
    subscriber = Subscriber(kind=kind, authed=request["authed"])
    response = web.StreamResponse(
        headers={"Content-Type": "text/event-stream", "Cache-Control": "no-cache"}
    )
    await response.prepare(request)
    state.subscribers.add(subscriber)
    try:
        if kind == "detections":
            await response.write(
                _frame(
                    "connected",
                    {
                        "clientId": secrets.token_hex(4),
                        "message": "Connected to detection stream",
                        "type": "detections",
                    },
                )
            )
        heartbeat = state.config.heartbeat_interval
        while True:
            try:
                item = await asyncio.wait_for(subscriber.queue.get(), heartbeat)
            except TimeoutError:
                if kind == "detections":
                    await response.write(
                        _frame(
                            "heartbeat",
                            {
                                "clients": state.subscriber_count(kind),
                                "timestamp": int(time.time()),
                            },
                        )
                    )
                else:
                    await response.write(b": keep-alive\n\n")
                continue
            if item is STREAM_CLOSED:
                break
            await response.write(_frame(*item))
    except ConnectionError:
        pass  # client went away
    finally:
        state.subscribers.discard(subscriber)
    return response


async def detection_stream(request: web.Request) -> web.StreamResponse:
    return await _sse(request, "detections")


async def audio_stream(request: web.Request) -> web.StreamResponse:
    return await _sse(request, "audio")


async def sse_status(request: web.Request) -> web.Response:
    count = _state(request).subscriber_count("detections")
    return web.json_response({"connected_clients": count, "status": "active"})


# --- control API -------------------------------------------------------------


async def _body(request: web.Request) -> dict[str, Any]:
    if not request.can_read_body:
        return {}
    try:
        body = await request.json()
    except ValueError as err:
        raise web.HTTPBadRequest(text="body must be JSON") from err
    if not isinstance(body, dict):
        raise web.HTTPBadRequest(text="body must be a JSON object")
    return body


async def mock_emit(request: web.Request) -> web.Response:
    state = _state(request)
    try:
        detection = state.add_detection(**await _body(request))
    except (TypeError, ValueError) as err:
        raise web.HTTPBadRequest(text=str(err)) from err
    return web.json_response(state.sse_detection(detection, True))


async def mock_levels(request: web.Request) -> web.Response:
    try:
        _state(request).emit_levels(await _body(request) or None)
    except (TypeError, ValueError) as err:
        raise web.HTTPBadRequest(text=str(err)) from err
    return web.json_response({"ok": True})


async def mock_mode(request: web.Request) -> web.Response:
    try:
        _state(request).set_mode((await _body(request)).get("mode", ""))
    except ValueError as err:
        raise web.HTTPBadRequest(text=str(err)) from err
    return web.json_response({"mode": _state(request).config.mode})


async def mock_expire_sessions(request: web.Request) -> web.Response:
    _state(request).sessions.clear()
    return web.json_response({"ok": True})


async def mock_disconnect(request: web.Request) -> web.Response:
    _state(request).close_streams()
    return web.json_response({"ok": True})


async def mock_status(request: web.Request) -> web.Response:
    state = _state(request)
    return web.json_response(
        {
            "mode": state.config.mode,
            "base_path": state.config.base_path,
            "sessions": len(state.sessions),
            "detection_clients": state.subscriber_count("detections"),
            "audio_clients": state.subscriber_count("audio"),
            "latest_detection_id": state.detections[-1].id,
        }
    )


# --- application -------------------------------------------------------------


async def _every(interval: float, action: Callable[[], object]) -> None:
    while True:
        await asyncio.sleep(interval)
        action()


async def _generators(app: web.Application) -> AsyncIterator[None]:
    state = app[STATE]
    jobs = (
        (state.config.detection_interval, state.generate_detection),
        (state.config.audio_interval, state.emit_levels),
    )
    tasks = [asyncio.create_task(_every(i, job)) for i, job in jobs if i > 0]
    yield
    for task in tasks:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


async def _close_streams(app: web.Application) -> None:
    app[STATE].close_streams()


def create_app(config: MockConfig | None = None) -> web.Application:
    config = config or MockConfig()
    app = web.Application(middlewares=[_record_and_csrf])
    app[STATE] = MockState(config)

    api = f"{config.base_path}/api/v2"
    router = app.router
    # app/config is public and works out access for itself.
    router.add_get(f"{api}/app/config", app_config)
    router.add_post(f"{api}/auth/login", _guard(PUBLIC, login))
    router.add_get(f"{api}/auth/callback", _guard(PUBLIC, callback))
    router.add_post(f"{api}/auth/logout", _guard(AUTH, logout))

    status = _static("auth_status")
    for level, path, handler in (
        (AUTH, "/auth/status", status),
        (AUTH, "/system/info", system_info),
        (AUTH, "/settings/realtime", _static("settings_realtime")),
        (AUTH, "/system/audio/sources", audio_sources),
        (READ, "/health", health),
        (READ, "/ping", _static("ping")),
        (READ, "/streams/sources", sources),
        (READ, "/detections/recent", recent_detections),
        (READ, "/detections", detections),
        (READ, "/analytics/species/daily", species_daily),
        (READ, "/analytics/species/summary", species_summary),
        (READ, "/analytics/sources", analytics_sources),
        (READ, "/analytics/time/daily", time_daily),
        (READ, "/analytics/sun", sun),
        (READ, "/sse/status", sse_status),
        (READ, "/detections/stream", detection_stream),
        (READ, "/streams/audio-level", audio_stream),
        (READ, "/media/image/{name}", media_image),
        (READ, "/spectrogram/{id}", spectrogram),
        (READ, "/media/audio", media_audio),
    ):
        router.add_get(api + path, _guard(level, handler))

    router.add_get("/_mock/state", mock_status)
    router.add_post("/_mock/emit", mock_emit)
    router.add_post("/_mock/levels", mock_levels)
    router.add_post("/_mock/mode", mock_mode)
    router.add_post("/_mock/expire_sessions", mock_expire_sessions)
    router.add_post("/_mock/disconnect", mock_disconnect)

    app.cleanup_ctx.append(_generators)
    app.on_shutdown.append(_close_streams)
    return app
