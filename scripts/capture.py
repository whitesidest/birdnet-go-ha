#!/usr/bin/env python3
"""Capture the BirdNET-Go v2 API contract from a live server into fixtures.

Not part of the pytest suite. Records every endpoint the integration uses, in
two access modes, plus the login flow and both SSE streams, then redacts the
output so it can be committed:

* ``guest``: a fresh session with no cookies (what an anonymous client sees).
* ``auth``:  a session signed in through ``POST /api/v2/auth/login`` followed by
  the ``GET /api/v2/auth/callback?code=...`` exchange (browser-session cookie).

The server address and password are secrets: they are read from the
environment only and never written to disk.

    BIRDNET_URL=https://birdnet.local:8080 BIRDNET_PASSWORD=... \\
        python scripts/capture.py [--out tests/fixtures/v2] [--sse-seconds 20]

``BIRDNET_USERNAME`` defaults to ``birdnet-client`` (upstream's default
``security.basicauth.clientid``). Without ``BIRDNET_PASSWORD`` only the guest
mode is captured.

Redaction (applied to every saved byte): the server hostname becomes
``birdnet.example``; private and loopback IPv4 addresses are mapped
consistently into ``192.0.2.0/24``; latitude/longitude are zeroed; URL
credentials, CSRF tokens, auth codes, cookie values, the Sentry DSN and system
id, and the machine hostname are replaced with ``REDACTED``; sunrise/sunset
minutes are replaced with fixed values (they would locate the station). Lists
longer than ``--max-items`` are truncated and flagged in ``manifest.json``.
"""

from __future__ import annotations

import argparse
import asyncio
from datetime import date, timedelta
import ipaddress
import json
import os
from pathlib import Path
import re
import sys
import time
from typing import Any
from urllib.parse import urlsplit

import aiohttp
import aiohttp.abc

REDACTED = "REDACTED"
DOC_HOST = "birdnet.example"
COORD_KEYS = {"latitude", "longitude", "lat", "lon", "lng"}
SECRET_KEYS = {
    "csrfToken",
    "dsn",
    "systemId",
    "hostname",
    "password",
    "token",
    "accessToken",
    "access_token",
    "code",
    "sessionSecret",
    "clientSecret",
}
# Endpoints saved only partially (whole payload would leak unrelated secrets).
KEEP_KEYS = {"settings_realtime": ["rtsp"]}
# Minutes after local midnight; arbitrary but plausible.
SUN_CANNED = {"sunrise": 420, "sunset": 1080, "civilDawn": 390, "civilDusk": 1110}
IPV4_RE = re.compile(r"(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])")
URL_CRED_RE = re.compile(r"([a-z][a-z0-9+.-]*://)[^/@\s\"']+@", re.I)
CODE_RE = re.compile(r"(code=)[^&\"\s\\]+")
COOKIE_RE = re.compile(r"((?:_gothic_session|birdnet_session|csrf|session)=)[^;\s\"]+")


class Redactor:
    """Rewrites secrets and identifying values in captured payloads."""

    def __init__(self, base_url: str, password: str | None) -> None:
        self.host = urlsplit(base_url).hostname or ""
        self.password = password
        self._ip_map: dict[str, str] = {}

    def _ip(self, match: re.Match[str]) -> str:
        raw = match.group(1)
        try:
            ip = ipaddress.IPv4Address(raw)
        except ValueError:
            return raw
        if not (ip.is_private or ip.is_loopback or ip.is_link_local):
            return raw
        if ip in ipaddress.IPv4Network("192.0.2.0/24"):
            return raw
        if raw not in self._ip_map:
            self._ip_map[raw] = f"192.0.2.{10 + len(self._ip_map)}"
        return self._ip_map[raw]

    def text(self, value: str) -> str:
        if self.password:
            value = value.replace(self.password, REDACTED)
        if self.host:
            value = re.sub(re.escape(self.host), DOC_HOST, value, flags=re.I)
        value = URL_CRED_RE.sub(r"\1", value)
        value = CODE_RE.sub(rf"\g<1>{REDACTED}", value)
        value = COOKIE_RE.sub(rf"\g<1>{REDACTED}", value)
        return IPV4_RE.sub(self._ip, value)

    def json(self, value: Any, key: str | None = None) -> Any:
        if isinstance(value, dict):
            return {k: self._field(k, v) for k, v in value.items()}
        if isinstance(value, list):
            return [self.json(v) for v in value]
        if isinstance(value, str):
            return self.text(value)
        return value

    def _field(self, key: str, value: Any) -> Any:
        if key in COORD_KEYS and isinstance(value, (int, float)):
            return 0
        if key in SUN_CANNED and isinstance(value, (int, float)):
            return SUN_CANNED[key]
        if key in SECRET_KEYS and isinstance(value, str) and value:
            return REDACTED
        return self.json(value, key)


class Capture:
    def __init__(
        self, base: str, out: Path, redactor: Redactor, max_items: int
    ) -> None:
        self.base = base.rstrip("/")
        self.out = out
        self.r = redactor
        self.max_items = max_items
        self.manifest: dict[str, dict[str, Any]] = {}

    def _truncate(self, data: Any) -> tuple[Any, bool]:
        if isinstance(data, list) and len(data) > self.max_items:
            return data[: self.max_items], True
        if isinstance(data, dict):
            for k in ("data", "detections", "results", "sources"):
                v = data.get(k)
                if isinstance(v, list) and len(v) > self.max_items:
                    return {**data, k: v[: self.max_items]}, True
        return data, False

    def save(self, mode: str, name: str, payload: Any) -> None:
        path = self.out / mode / f"{name}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps(self.r.json(payload), indent=1, ensure_ascii=False) + "\n"
        )

    async def get(
        self,
        session: aiohttp.ClientSession,
        mode: str,
        name: str,
        path: str,
        *,
        save_body: bool = True,
        headers: dict[str, str] | None = None,
    ) -> Any:
        url = f"{self.base}{path}"
        entry: dict[str, Any] = {"method": "GET", "path": self.r.text(path)}
        try:
            async with session.get(
                url,
                headers=headers,
                allow_redirects=False,
                timeout=aiohttp.ClientTimeout(total=30),
            ) as resp:
                entry["status"] = resp.status
                entry["content_type"] = resp.headers.get("Content-Type", "")
                body = await resp.read()
                entry["bytes"] = len(body)
                data: Any = None
                if "json" in entry["content_type"]:
                    data = json.loads(body)
                    data, entry["truncated"] = self._truncate(data)
                    if name in KEEP_KEYS and isinstance(data, dict):
                        # Full settings carry MQTT/BirdWeather secrets: keep
                        # only the blocks the integration reads.
                        data = {k: data[k] for k in KEEP_KEYS[name] if k in data}
                        entry["filtered_to"] = KEEP_KEYS[name]
                    if save_body:
                        self.save(mode, name, data)
                        entry["file"] = f"{name}.json"
                elif resp.status >= 300 and resp.status < 400:
                    entry["location"] = self.r.text(resp.headers.get("Location", ""))
        except (TimeoutError, aiohttp.ClientError, json.JSONDecodeError) as err:
            entry["error"] = self.r.text(f"{type(err).__name__}: {err}")
            data = None
        self.manifest.setdefault(mode, {})[name] = entry
        print(f"  [{mode}] {entry.get('status', 'ERR')} {name:32} {entry['path']}")
        return data

    async def sse(
        self,
        session: aiohttp.ClientSession,
        mode: str,
        name: str,
        path: str,
        seconds: float,
        max_events: int = 25,
    ) -> None:
        url = f"{self.base}{path}"
        entry: dict[str, Any] = {
            "method": "GET",
            "path": path,
            "listen_seconds": seconds,
        }
        events: list[dict[str, Any]] = []
        started = time.monotonic()
        try:
            async with session.get(
                url,
                headers={"Accept": "text/event-stream"},
                timeout=aiohttp.ClientTimeout(total=None, sock_read=seconds + 5),
            ) as resp:
                entry["status"] = resp.status
                entry["content_type"] = resp.headers.get("Content-Type", "")
                current: dict[str, Any] = {}
                while time.monotonic() - started < seconds and len(events) < max_events:
                    try:
                        raw = await asyncio.wait_for(
                            resp.content.readline(),
                            timeout=max(0.1, seconds - (time.monotonic() - started)),
                        )
                    except TimeoutError:
                        break
                    if not raw:
                        break
                    line = raw.decode("utf-8", "replace").rstrip("\r\n")
                    if not line:
                        if current:
                            events.append(current)
                            current = {}
                        continue
                    if line.startswith(":"):
                        current.setdefault("comment", line[1:].strip())
                        continue
                    field, _, val = line.partition(":")
                    val = val[1:] if val.startswith(" ") else val
                    if field == "data":
                        try:
                            current["data"] = json.loads(val)
                        except json.JSONDecodeError:
                            current["data"] = val
                    else:
                        current[field] = val
        except (TimeoutError, aiohttp.ClientError) as err:
            entry["error"] = f"{type(err).__name__}: {err}"
        entry["events"] = len(events)
        entry["event_types"] = sorted({e.get("event", "message") for e in events})
        self.save(mode, name, events)
        entry["file"] = f"{name}.json"
        self.manifest.setdefault(mode, {})[name] = entry
        print(
            f"  [{mode}] {entry.get('status', 'ERR')} {name:32} {len(events)} events {entry['event_types']}"
        )


def endpoints(today: date) -> list[tuple[str, str]]:
    """(fixture name, path) for every REST endpoint the integration uses."""
    week = (today - timedelta(days=6)).isoformat()
    d = today.isoformat()
    return [
        ("app_config", "/api/v2/app/config"),
        ("health", "/api/v2/health"),
        ("ping", "/api/v2/ping"),
        ("auth_status", "/api/v2/auth/status"),
        ("system_info", "/api/v2/system/info"),
        ("streams_sources", "/api/v2/streams/sources"),
        ("audio_sources", "/api/v2/system/audio/sources"),
        ("settings_realtime", "/api/v2/settings/realtime"),
        ("detections_recent", "/api/v2/detections/recent?limit=5"),
        ("detections", "/api/v2/detections?numResults=5"),
        (
            "detections_hourly",
            f"/api/v2/detections?queryType=hourly&date={d}&hour=8&numResults=5",
        ),
        (
            "detections_species",
            f"/api/v2/detections?queryType=species&species=American%20Crow&date={d}&numResults=5",
        ),
        (
            "detections_range",
            f"/api/v2/detections?start_date={week}&end_date={d}&numResults=5",
        ),
        (
            "detections_search",
            "/api/v2/detections?queryType=search&search=crow&numResults=5",
        ),
        ("species_daily", f"/api/v2/analytics/species/daily?date={d}"),
        ("species_summary_all", "/api/v2/analytics/species/summary"),
        (
            "species_summary_week",
            f"/api/v2/analytics/species/summary?start_date={week}&end_date={d}",
        ),
        ("analytics_sources", "/api/v2/analytics/sources"),
        (
            "analytics_sources_week",
            f"/api/v2/analytics/sources?start_date={week}&end_date={d}",
        ),
        ("time_daily", f"/api/v2/analytics/time/daily?start_date={week}&end_date={d}"),
        ("sun", f"/api/v2/analytics/sun?date={d}"),
        ("sun_range", f"/api/v2/analytics/sun?start_date={week}&end_date={d}"),
        ("sse_status", "/api/v2/sse/status"),
    ]


async def capture_mode(
    cap: Capture,
    session: aiohttp.ClientSession,
    mode: str,
    today: date,
    sse_seconds: float,
) -> None:
    recent = None
    for name, path in endpoints(today):
        data = await cap.get(session, mode, name, path)
        if name == "detections_recent":
            recent = data
    # Media: record status/content type only (binary bodies are not saved).
    det_id = recent[0]["id"] if isinstance(recent, list) and recent else None
    media = [("media_species_image", "/api/v2/media/image/Corvus%20brachyrhynchos")]
    if det_id:
        media += [
            ("media_spectrogram", f"/api/v2/spectrogram/{det_id}"),
            ("media_audio", f"/api/v2/media/audio?id={det_id}"),
        ]
    for name, path in media:
        await cap.get(session, mode, name, path, save_body=False)
    # basePath detection honours proxy headers.
    await cap.get(
        session,
        mode,
        "app_config_forwarded_prefix",
        "/api/v2/app/config",
        headers={"X-Forwarded-Prefix": "/birdnet"},
    )
    await cap.sse(
        session, mode, "sse_detections", "/api/v2/detections/stream", sse_seconds
    )
    await cap.sse(
        session,
        mode,
        "sse_audio_level",
        "/api/v2/streams/audio-level",
        min(sse_seconds, 6),
        max_events=8,
    )


async def login(
    cap: Capture,
    session: aiohttp.ClientSession,
    username: str,
    password: str,
    remember: bool,
) -> bool:
    """Upstream flow: POST /auth/login -> redirectUrl -> GET callback (sets cookie)."""
    mode = "auth_flow"
    flow = cap.manifest.setdefault(mode, {})
    url = f"{cap.base}/api/v2/auth/login"
    body = {"username": username, "password": password, "rememberBrowser": remember}

    async with session.post(url, json={**body, "password": "wrong-password"}) as resp:
        cap.save(mode, "login_bad_password", await resp.json(content_type=None))
        flow["login_bad_password"] = {"method": "POST", "status": resp.status}
    async with session.post(url, json={"username": username}) as resp:
        cap.save(mode, "login_missing_password", await resp.json(content_type=None))
        flow["login_missing_password"] = {"method": "POST", "status": resp.status}

    async with session.post(url, json=body) as resp:
        data = await resp.json(content_type=None)
        cap.save(mode, "login_ok", data)
        flow["login_ok"] = {
            "method": "POST",
            "status": resp.status,
            "remember": remember,
        }
    redirect = data.get("redirectUrl") if isinstance(data, dict) else None
    if resp.status != 200 or not redirect:
        print(f"  login failed: {resp.status}")
        return False
    async with session.get(f"{cap.base}{redirect}", allow_redirects=False) as resp:
        cookies = [
            {
                "name": m.key,
                "max_age": m["max-age"],
                "expires": bool(m["expires"]),
                "httponly": bool(m["httponly"]),
                "secure": bool(m["secure"]),
                "samesite": m["samesite"],
                "path": m["path"],
                "cleared": m["max-age"] == "0",
            }
            for m in resp.cookies.values()
        ]
        raw_set_cookie = resp.headers.getall("Set-Cookie", [])
        info = {
            "status": resp.status,
            "location": resp.headers.get("Location"),
            "set_cookie_names": [c.split("=", 1)[0] for c in raw_set_cookie],
            "set_cookie": raw_set_cookie,
            "cookies": cookies,
        }
        cap.save(mode, "callback", info)
        flow["callback"] = {
            "method": "GET",
            "status": resp.status,
            "file": "callback.json",
        }
    print(
        f"  [auth_flow] login {flow['login_ok']['status']} callback {flow['callback']['status']}"
    )
    return True


async def csrf_probe(
    cap: Capture, session: aiohttp.ClientSession, csrf: str | None
) -> None:
    """POST /detections/search is read-only but not CSRF-exempt: probe it."""
    mode = "auth_flow"
    url = f"{cap.base}/api/v2/detections/search"
    payload = {"query": "crow", "limit": 1}
    results: dict[str, Any] = {}
    async with session.post(url, json=payload) as resp:
        results["without_token"] = {
            "status": resp.status,
            "body": (await resp.text())[:300],
        }
    if csrf:
        async with session.post(
            url, json=payload, headers={"X-CSRF-Token": csrf}
        ) as resp:
            results["with_token"] = {
                "status": resp.status,
                "body": (await resp.text())[:300],
            }
    cap.save(mode, "csrf_probe", results)
    cap.manifest[mode]["csrf_probe"] = {
        "method": "POST",
        "path": "/api/v2/detections/search",
        **{k: v["status"] for k, v in results.items()},
    }
    print(f"  [auth_flow] csrf probe {cap.manifest[mode]['csrf_probe']}")


def new_session(jar: aiohttp.abc.AbstractCookieJar) -> aiohttp.ClientSession:
    # ThreadedResolver sidesteps aiodns/pycares version mismatches.
    connector = aiohttp.TCPConnector(resolver=aiohttp.ThreadedResolver())
    return aiohttp.ClientSession(cookie_jar=jar, connector=connector)


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument(
        "--out", default=str(Path(__file__).resolve().parents[1] / "tests/fixtures/v2")
    )
    ap.add_argument("--sse-seconds", type=float, default=20)
    ap.add_argument("--max-items", type=int, default=8)
    ap.add_argument("--no-remember", action="store_true")
    return ap.parse_args()


async def run(
    args: argparse.Namespace, base: str, username: str, password: str | None
) -> tuple[Capture, str | None]:
    cap = Capture(base, Path(args.out), Redactor(base, password), args.max_items)
    today = date.today()
    version = None

    print("== guest (no cookies) ==")
    async with new_session(aiohttp.DummyCookieJar()) as session:
        cfg = await cap.get(session, "guest", "app_config", "/api/v2/app/config")
        version = (cfg or {}).get("version")
        await capture_mode(cap, session, "guest", today, args.sse_seconds)

    if password:
        print("== auth (login + callback) ==")
        jar = aiohttp.CookieJar(unsafe=True)
        async with new_session(jar) as session:
            if await login(cap, session, username, password, not args.no_remember):
                await capture_mode(cap, session, "auth", today, args.sse_seconds)
                cfg = await cap.get(
                    session, "auth_flow", "app_config_after_login", "/api/v2/app/config"
                )
                await csrf_probe(cap, session, (cfg or {}).get("csrfToken"))
                async with session.post(f"{cap.base}/api/v2/auth/logout") as resp:
                    cap.save("auth_flow", "logout", await resp.json(content_type=None))
                    cap.manifest["auth_flow"]["logout"] = {
                        "method": "POST",
                        "status": resp.status,
                    }
                await cap.get(
                    session,
                    "auth_flow",
                    "auth_status_after_logout",
                    "/api/v2/auth/status",
                )

    return cap, version


def main() -> int:
    args = parse_args()
    base = os.environ.get("BIRDNET_URL")
    if not base:
        print(
            "BIRDNET_URL is required (e.g. http://birdnet.local:8080)", file=sys.stderr
        )
        return 2
    password = os.environ.get("BIRDNET_PASSWORD") or None
    username = os.environ.get("BIRDNET_USERNAME", "birdnet-client")
    cap, version = asyncio.run(run(args, base, username, password))
    meta = {
        "server_version": version,
        "captured": date.today().isoformat(),
        "script": "scripts/capture.py",
        "modes": cap.manifest,
    }
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "manifest.json").write_text(json.dumps(cap.r.json(meta), indent=1) + "\n")
    print(f"\nserver version {version}; manifest written to {out}/manifest.json")
    return 0


if __name__ == "__main__":
    sys.exit(main())
