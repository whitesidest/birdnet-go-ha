"""``BirdNetGoClient``: requests, login and re-login (architecture.md §3, §5)."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable, Mapping
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import UTC, date, datetime
from email.utils import parsedate_to_datetime
import logging
import time
from typing import Any, Final
from urllib.parse import quote

import aiohttp
from yarl import URL

from .errors import (
    BirdNetGoAuthError,
    BirdNetGoAuthUnsupportedError,
    BirdNetGoConnectionError,
    BirdNetGoError,
    BirdNetGoNotFoundError,
    BirdNetGoNotReadyError,
    BirdNetGoParseError,
    BirdNetGoRangeError,
    BirdNetGoRateLimitError,
    BirdNetGoResponseError,
    BirdNetGoTimeoutError,
)
from .models import (
    AccessMode,
    AccessState,
    AppConfig,
    AudioLevelFrame,
    AudioSource,
    DailyCount,
    DailySpecies,
    Detection,
    DetectionPage,
    DetectionQuery,
    DetectionStreamEvent,
    Health,
    MediaKind,
    SourceCount,
    SpeciesSummary,
    SunTimes,
)
from .sse import (
    STREAM_READ_TIMEOUT,
    decode_audio_level_event,
    decode_detection_event,
    parse_sse,
)

_LOGGER = logging.getLogger(__name__)

LOGIN_USERNAME: Final = "birdnet-client"
LOGIN_MIN_INTERVAL: Final = 30.0  # seconds between automatic re-logins
LOGIN_RATE_LIMIT_MIN: Final = 30.0  # least wait after a 429 on login (seconds)
REQUEST_TIMEOUT: Final = 20.0
MEDIA_TIMEOUT: Final = 30.0
LOGOUT_TIMEOUT: Final = 5.0
MEDIA_CHUNK_SIZE: Final = 64 * 1024

API_PREFIX: Final = "/api/v2/"
SAFE_METHODS: Final = frozenset({"GET", "HEAD", "OPTIONS"})
CSRF_EXEMPT: Final = frozenset({"auth/login", "auth/logout", "auth/callback"})
CSRF_HEADER: Final = "X-CSRF-Token"
MEDIA_HEADERS: Final = ("Content-Range", "Accept-Ranges", "Retry-After")


class _Unauthorized(Exception):
    """A 401, before the client decides whether to sign in again."""


def _endpoint(path: str) -> str:
    """The path as it appears in error messages: no host, no query."""
    return API_PREFIX + path.partition("?")[0]


def _retry_after(value: str | None) -> float | None:
    if not value:
        return None
    try:
        return max(0.0, float(value))
    except ValueError:
        pass
    try:
        when = parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=UTC)
    return max(0.0, (when - datetime.now(UTC)).total_seconds())


def _raise_for_status(response: aiohttp.ClientResponse, method: str, path: str) -> None:
    """Map a non-2xx/3xx status to the error taxonomy; 401 becomes ``_Unauthorized``."""
    status = response.status
    if status < 400:
        return
    message = f"{method} {_endpoint(path)}: HTTP {status}"
    retry_after = _retry_after(response.headers.get("Retry-After"))
    if status == 401:
        raise _Unauthorized(message)
    if status == 404:
        raise BirdNetGoNotFoundError(message)
    if status == 416:
        raise BirdNetGoRangeError(
            message, content_range=response.headers.get("Content-Range")
        )
    if status == 429:
        raise BirdNetGoRateLimitError(message, retry_after)
    if status == 503:
        raise BirdNetGoNotReadyError(message, retry_after=retry_after)
    raise BirdNetGoResponseError(message, status)


def _transport_error(err: Exception, method: str, path: str) -> BirdNetGoError:
    """Wrap an aiohttp or timeout error without leaking the host or query."""
    where = f"{method} {_endpoint(path)}"
    if isinstance(err, TimeoutError):
        return BirdNetGoTimeoutError(f"{where}: timed out")
    return BirdNetGoConnectionError(f"{where}: {type(err).__name__}")


class MediaResponse:
    """An open upstream media response; valid inside ``client.media()`` only."""

    def __init__(self, response: aiohttp.ClientResponse, path: str) -> None:
        self._response = response
        self._path = path
        self.status: int = response.status
        self.content_type: str = response.content_type
        self.content_length: int | None = response.content_length
        #: The upstream ``Content-Encoding``, if any; ``iter_chunks()`` yields
        #: decoded bytes, so lengths and ranges no longer apply when set.
        encoding = response.headers.get("Content-Encoding", "").strip().lower()
        self.content_encoding: str | None = (
            encoding if encoding not in ("", "identity") else None
        )
        self.headers: Mapping[str, str] = {
            name: response.headers[name]
            for name in MEDIA_HEADERS
            if name in response.headers
        }

    async def iter_chunks(self, size: int = MEDIA_CHUNK_SIZE) -> AsyncIterator[bytes]:
        try:
            async for chunk in self._response.content.iter_chunked(size):
                yield chunk
        except (aiohttp.ClientError, TimeoutError) as err:
            raise _transport_error(err, "GET", self._path) from err

    async def read(self) -> bytes:
        """The whole body; for small media such as images."""
        return b"".join([chunk async for chunk in self.iter_chunks()])


class BirdNetGoClient:
    """Talks to one BirdNET-Go server.

    The session should be dedicated to this client and use
    ``aiohttp.CookieJar(unsafe=True)``: the client clears its jar before each
    anonymous probe and keeps the server's session cookie in it.
    """

    #: Automatic re-logins happen at most this often (seconds).
    login_min_interval: float = LOGIN_MIN_INTERVAL

    def __init__(
        self,
        session: aiohttp.ClientSession,
        base_url: str,
        *,
        password: str | None = None,
        verify_ssl: bool = True,
    ) -> None:
        root = URL(base_url.strip().rstrip("/"))
        if not root.is_absolute() or root.scheme not in ("http", "https"):
            raise ValueError("base_url must be an absolute http(s) URL")
        self._session = session
        self._root = root.with_query(None).with_fragment(None)
        self._password = password or None
        self._ssl: dict[str, Any] = {} if verify_ssl else {"ssl": False}
        self._access: AccessState | None = None
        self._owns_session_cookie = False
        self._lock = asyncio.Lock()
        self._generation = 0
        self._last_relogin: float | None = None
        self._rate_limited_until: float | None = None
        self._last_relogin_error: BirdNetGoError | None = None
        # Set when the server rejects the password; this client never posts
        # it again (a new client is built after reauth or a reload).
        self._credentials_rejected: BirdNetGoAuthError | None = None

    # --- properties --------------------------------------------------------------

    @property
    def base_url(self) -> str:
        return str(self._root)

    @property
    def access(self) -> AccessState:
        if self._access is None:
            raise RuntimeError("async_connect() has not completed")
        return self._access

    # --- URLs --------------------------------------------------------------------

    def _url(self, path: str) -> URL:
        """``path`` is relative to ``/api/v2/`` and already percent-encoded."""
        return URL(f"{self._root}{API_PREFIX}{path}", encoded=True)

    def _origin_url(self, target: str) -> URL:
        """Join a server-supplied path (which carries the base path) to the origin."""
        relative = URL(target, encoded=True)
        path_qs = relative.raw_path_qs if relative.is_absolute() else target
        if not path_qs.startswith("/"):
            path_qs = "/" + path_qs
        return URL(f"{self._root.origin()}{path_qs}", encoded=True)

    # --- connection and auth -----------------------------------------------------

    async def async_probe(self) -> AppConfig:
        """``GET /app/config``; anonymous when called before signing in."""
        try:
            payload = await self._fetch_json("GET", "app/config")
        except _Unauthorized as err:
            raise BirdNetGoAuthError(str(err)) from err
        return AppConfig.from_dict(payload)

    async def async_connect(self) -> AccessState:
        """Work out the access mode and sign in if needed (§3.2)."""
        async with self._lock:
            return await self._connect()

    async def _connect(self) -> AccessState:
        self._session.cookie_jar.clear()
        self._owns_session_cookie = False
        config = await self.async_probe()
        if config.access_allowed:
            mode = AccessMode.OPEN
        elif self._password is not None:
            if not config.basic_auth_enabled:
                raise BirdNetGoAuthUnsupportedError(
                    "the server offers only OAuth sign-in"
                )
            try:
                await self._login()
            except BirdNetGoAuthError as err:
                self._credentials_rejected = err
                raise
            mode = AccessMode.PASSWORD
        elif config.private_mode:
            raise BirdNetGoAuthError("the server is private and no password is set")
        else:
            try:
                await self._fetch_json("GET", "health")
            except _Unauthorized as err:
                raise BirdNetGoAuthError(
                    "the server refused anonymous access and no password is set"
                ) from err
            mode = AccessMode.GUEST
        self._access = AccessState(
            mode=mode,
            security_enabled=config.security_enabled,
            private_mode=config.private_mode,
            via_bypass=mode is AccessMode.OPEN and config.security_enabled,
            version=config.version,
        )
        self._generation += 1
        _LOGGER.debug("Connected in %s mode", mode)
        return self._access

    async def _login(self) -> None:
        """``POST /auth/login`` then exchange the code on ``/auth/callback``."""
        body = {
            "username": LOGIN_USERNAME,
            "password": self._password,
            "rememberBrowser": True,
        }
        try:
            result = await self._fetch_json("POST", "auth/login", json_body=body)
        except _Unauthorized as err:
            raise BirdNetGoAuthError("login rejected: invalid password") from err
        if not isinstance(result, Mapping):
            raise BirdNetGoParseError("POST /api/v2/auth/login: expected a JSON object")
        if result.get("success") is False:
            raise BirdNetGoAuthError("login rejected")
        redirect = result.get("redirectUrl")
        if not isinstance(redirect, str) or not redirect:
            return  # "authentication is not required": nothing to exchange
        path = "auth/callback"
        try:
            async with self._session.get(
                self._origin_url(redirect),
                allow_redirects=False,
                timeout=aiohttp.ClientTimeout(total=REQUEST_TIMEOUT),
                **self._ssl,
            ) as response:
                try:
                    _raise_for_status(response, "GET", path)
                except _Unauthorized as err:
                    raise BirdNetGoResponseError(str(err), 401) from err
        except (aiohttp.ClientError, TimeoutError) as err:
            raise _transport_error(err, "GET", path) from err
        self._owns_session_cookie = True

    async def _relogin(self, generation: int) -> None:
        """Handle a 401: connect again once, shared by concurrent callers (§3.3)."""
        async with self._lock:
            if self._credentials_rejected is not None:
                raise self._credentials_rejected
            if generation != self._generation:
                return  # someone else reconnected since that request was sent
            now = time.monotonic()
            if (
                self._last_relogin is not None
                and now - self._last_relogin < self.login_min_interval
            ) or (
                self._rate_limited_until is not None and now < self._rate_limited_until
            ):
                if self._last_relogin_error is not None:
                    raise self._last_relogin_error
                raise BirdNetGoResponseError(
                    "HTTP 401 again shortly after signing in", 401
                )
            self._last_relogin = now
            self._rate_limited_until = None
            try:
                await self._connect()
            except BirdNetGoRateLimitError as err:
                # Back off for as long as the server asks, and never less
                # than LOGIN_RATE_LIMIT_MIN.
                self._rate_limited_until = now + max(
                    LOGIN_RATE_LIMIT_MIN, err.retry_after or 0.0
                )
                self._last_relogin_error = err
                raise
            except BirdNetGoError as err:
                self._last_relogin_error = err
                raise
            self._last_relogin_error = None

    async def async_close(self) -> None:
        """Log out if this client created a session; never raises."""
        if not self._owns_session_cookie:
            return
        self._owns_session_cookie = False
        try:
            async with self._session.post(
                self._url("auth/logout"),
                headers={"Accept": "application/json"},
                allow_redirects=False,
                timeout=aiohttp.ClientTimeout(total=LOGOUT_TIMEOUT),
                **self._ssl,
            ):
                pass
        except Exception:
            _LOGGER.debug("Logout failed", exc_info=True)

    # --- requests ----------------------------------------------------------------

    async def _csrf_token(self) -> str:
        config = await self._fetch_json("GET", "app/config")
        token = config.get("csrfToken") if isinstance(config, Mapping) else None
        if not isinstance(token, str) or not token:
            raise BirdNetGoParseError("GET /api/v2/app/config: no csrfToken")
        return token

    async def _fetch_json(
        self,
        method: str,
        path: str,
        *,
        params: Mapping[str, str] | None = None,
        json_body: Any = None,
    ) -> Any:
        """One request, no re-login. Raises ``_Unauthorized`` on 401."""
        headers = {"Accept": "application/json"}
        if method not in SAFE_METHODS and path not in CSRF_EXEMPT:
            headers[CSRF_HEADER] = await self._csrf_token()
        try:
            async with self._session.request(
                method,
                self._url(path),
                params=params,
                json=json_body,
                headers=headers,
                allow_redirects=False,
                timeout=aiohttp.ClientTimeout(total=REQUEST_TIMEOUT),
                **self._ssl,
            ) as response:
                _raise_for_status(response, method, path)
                try:
                    return await response.json(content_type=None)
                except ValueError as err:
                    raise BirdNetGoParseError(
                        f"{method} {_endpoint(path)}: body is not JSON"
                    ) from err
        except (aiohttp.ClientError, TimeoutError) as err:
            raise _transport_error(err, method, path) from err

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: Mapping[str, str] | None = None,
        json_body: Any = None,
    ) -> Any:
        """A request that signs in again once on 401 and retries once."""
        for attempt in range(2):
            generation = self._generation
            try:
                return await self._fetch_json(
                    method, path, params=params, json_body=json_body
                )
            except _Unauthorized as err:
                if attempt or self._access is None:
                    raise BirdNetGoAuthError(str(err)) from err
            await self._relogin(generation)
        raise AssertionError("unreachable")  # pragma: no cover

    async def _get[T](
        self,
        path: str,
        parse: Callable[[Any], T],
        params: Mapping[str, str] | None = None,
    ) -> T:
        """``GET`` and parse; parse errors name the endpoint."""
        payload = await self._request("GET", path, params=params)
        try:
            return parse(payload)
        except BirdNetGoParseError as err:
            raise BirdNetGoParseError(f"GET {_endpoint(path)}: {err}") from err

    @asynccontextmanager
    async def _open(
        self,
        path: str,
        *,
        params: Mapping[str, str] | None = None,
        headers: Mapping[str, str],
        client_timeout: aiohttp.ClientTimeout,
    ) -> AsyncIterator[aiohttp.ClientResponse]:
        """An open ``GET`` response for streaming, with the same re-login rule."""
        for attempt in range(2):
            generation = self._generation
            try:
                response = await self._session.get(
                    self._url(path),
                    params=params,
                    headers=headers,
                    allow_redirects=False,
                    timeout=client_timeout,
                    **self._ssl,
                )
            except (aiohttp.ClientError, TimeoutError) as err:
                raise _transport_error(err, "GET", path) from err
            try:
                _raise_for_status(response, "GET", path)
            except _Unauthorized as err:
                response.release()
                if attempt or self._access is None:
                    raise BirdNetGoAuthError(str(err)) from err
                await self._relogin(generation)
                continue
            except BaseException:
                response.release()
                raise
            try:
                yield response
            finally:
                response.release()
            return

    # --- endpoints ---------------------------------------------------------------

    async def health(self) -> Health:
        return await self._get("health", Health.from_dict)

    async def audio_sources(self) -> tuple[AudioSource, ...]:
        """Every source; sound cards are listed only in privileged modes."""
        if self._access is None or self._access.privileged:
            try:
                return await self._get("system/audio/sources", AudioSource.from_payload)
            except BirdNetGoNotFoundError:
                pass
        return await self._get("streams/sources", AudioSource.from_payload)

    async def recent_detections(self, limit: int = 50) -> tuple[Detection, ...]:
        return await self._get(
            "detections/recent", Detection.from_list, {"limit": str(max(1, limit))}
        )

    async def detections(self, query: DetectionQuery) -> DetectionPage:
        page = await self._get("detections", DetectionPage.from_dict, query.to_params())
        floor = query.min_confidence
        if floor is None:
            return page
        items = tuple(d for d in page.items if d.confidence >= floor)
        return DetectionPage(
            items=items, total=page.total, limit=page.limit, offset=page.offset
        )

    async def species_daily(self, day: date | None = None) -> tuple[DailySpecies, ...]:
        params = {"date": day.isoformat()} if day else None
        return await self._get(
            "analytics/species/daily", DailySpecies.from_list, params
        )

    async def species_summary(
        self, start: date | None = None, end: date | None = None
    ) -> tuple[SpeciesSummary, ...]:
        """All time without dates; inclusive range with both."""
        if (start is None) != (end is None):
            raise ValueError("pass both start and end, or neither")
        params = (
            {"start_date": start.isoformat(), "end_date": end.isoformat()}
            if start and end
            else None
        )
        return await self._get(
            "analytics/species/summary", SpeciesSummary.from_list, params
        )

    async def source_counts(self, start: date, end: date) -> tuple[SourceCount, ...]:
        params = {"start_date": start.isoformat(), "end_date": end.isoformat()}
        return await self._get("analytics/sources", SourceCount.from_payload, params)

    async def daily_counts(
        self, start: date, end: date, species: str | None = None
    ) -> tuple[DailyCount, ...]:
        params = {"start_date": start.isoformat(), "end_date": end.isoformat()}
        if species:
            params["species"] = species
        return await self._get("analytics/time/daily", DailyCount.from_payload, params)

    async def sun(self, day: date | None = None) -> SunTimes | None:
        params = {"date": day.isoformat()} if day else None
        return await self._get("analytics/sun", SunTimes.from_dict, params)

    # --- media -------------------------------------------------------------------

    def media(
        self, kind: MediaKind, ident: str | int, *, range_header: str | None = None
    ) -> AbstractAsyncContextManager[MediaResponse]:
        """Open a species image, spectrogram or audio clip for streaming."""
        kind = MediaKind(kind)
        params: dict[str, str] | None = None
        if kind is MediaKind.SPECIES_IMAGE:
            name = str(ident).strip()
            if not name:
                raise ValueError("species name is empty")
            path = f"media/image/{quote(name, safe='')}"
        else:
            number = int(ident)
            if number <= 0:
                raise ValueError("detection id must be positive")
            if kind is MediaKind.SPECTROGRAM:
                path = f"spectrogram/{number}"
            else:
                path = "media/audio"
                params = {"id": str(number)}
        # Identity encoding: the proxy relays bytes and lengths as they are,
        # so a compressed body would not match its Content-Length.
        headers = {"Accept-Encoding": "identity"}
        if range_header:
            headers["Range"] = range_header
        if kind is MediaKind.AUDIO:
            # Audio is relayed at the listener's pace, so only a stall may end
            # it: a total timeout would cut long clips off.
            timeout = aiohttp.ClientTimeout(
                total=None, sock_connect=REQUEST_TIMEOUT, sock_read=MEDIA_TIMEOUT
            )
        else:
            timeout = aiohttp.ClientTimeout(total=MEDIA_TIMEOUT)
        return self._media(path, params, headers, timeout)

    @asynccontextmanager
    async def _media(
        self,
        path: str,
        params: dict[str, str] | None,
        headers: dict[str, str],
        client_timeout: aiohttp.ClientTimeout,
    ) -> AsyncIterator[MediaResponse]:
        async with self._open(
            path,
            params=params,
            headers=headers,
            client_timeout=client_timeout,
        ) as response:
            yield MediaResponse(response, path)

    # --- streams -----------------------------------------------------------------

    def _stream(self, path: str) -> AbstractAsyncContextManager[aiohttp.ClientResponse]:
        return self._open(
            path,
            headers={"Accept": "text/event-stream", "Cache-Control": "no-cache"},
            client_timeout=aiohttp.ClientTimeout(
                total=None, sock_connect=REQUEST_TIMEOUT, sock_read=STREAM_READ_TIMEOUT
            ),
        )

    async def detection_events(self) -> AsyncIterator[DetectionStreamEvent]:
        """Events of one ``/detections/stream`` connection; raises when it drops."""
        path = "detections/stream"
        async with self._stream(path) as response:
            try:
                async for event in parse_sse(response):
                    item = decode_detection_event(event)
                    if item is not None:
                        yield item
            except (aiohttp.ClientError, TimeoutError) as err:
                raise _transport_error(err, "GET", path) from err
        raise BirdNetGoConnectionError(f"GET {_endpoint(path)}: stream closed")

    async def audio_level_frames(self) -> AsyncIterator[AudioLevelFrame]:
        """Frames of one ``/streams/audio-level`` connection; raises when it drops.

        An empty frame is yielded once when the connection opens, so a caller
        knows it is connected before the first levels arrive.
        """
        path = "streams/audio-level"
        async with self._stream(path) as response:
            yield ()
            try:
                async for event in parse_sse(response):
                    frame = decode_audio_level_event(event)
                    if frame is not None:
                        yield frame
            except (aiohttp.ClientError, TimeoutError) as err:
                raise _transport_error(err, "GET", path) from err
        raise BirdNetGoConnectionError(f"GET {_endpoint(path)}: stream closed")
