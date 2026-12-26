"""The mock's data model: sources, detections, sessions and SSE subscribers."""

from __future__ import annotations

import asyncio
from collections import deque
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
import itertools
import json
from pathlib import Path
import random
import secrets
import time
from typing import Any
from urllib.parse import quote

FIXTURES = Path(__file__).parent.parent / "fixtures" / "v2"

# password and guest are the same server configuration (security on, privateMode
# off), as they are upstream; the name records how the client means to use it.
MODES = ("open", "password", "guest", "private")

# Species that no fixture contains, used for "first time ever heard" events.
NEW_SPECIES = (
    ("Northern Mockingbird", "Mimus polyglottos", "normoc"),
    ("Cedar Waxwing", "Bombycilla cedrorum", "cedwax"),
    ("Western Bluebird", "Sialia mexicana", "wesblu"),
    ("Great Horned Owl", "Bubo virginianus", "grhowl"),
    ("Barn Swallow", "Hirundo rustica", "barswa"),
    ("Cooper's Hawk", "Accipiter cooperii", "coohaw"),
)

# The sound card added by MockConfig.sound_card. Upstream's id format for sound
# cards is not observed live; the integration treats ids as opaque anyway.
SOUND_CARD = {
    "id": "audio_card_5f1c9a2e",
    "name": "Garden Mic",
    "type": "audio_card",
    "url": "hw:1,0",
    "analytics_id": "8",
}

DAYS_KNOWN = 163  # daysSinceFirstSeen in the captured data
STREAM_CLOSED = None  # queue sentinel that ends an SSE response


@dataclass
class MockConfig:
    """How the mock behaves. Intervals are seconds; 0 disables the generator."""

    mode: str = "open"
    username: str = "birdnet-client"
    password: str = "birdnet"
    base_path: str = ""
    detection_interval: float = 0.0
    audio_interval: float = 0.0
    heartbeat_interval: float = 15.0
    new_species_every: int = 10  # every Nth synthetic detection; 0 = never
    # Add a sound card: listed by system/audio/sources (auth) and in audio-level
    # frames, never by streams/sources, as upstream does.
    sound_card: bool = False
    seed: int = 1

    def __post_init__(self) -> None:
        if self.mode not in MODES:
            raise ValueError(f"unknown mode {self.mode!r}, expected one of {MODES}")
        stripped = self.base_path.strip("/")
        self.base_path = f"/{stripped}" if stripped else ""


@dataclass
class Source:
    """One audio source and the three ids BirdNET-Go knows it by."""

    registry_id: str
    name: str
    url: str
    type: str
    analytics_id: str


@dataclass
class Detection:
    id: int
    when: datetime
    source: Source
    common_name: str
    scientific_name: str
    species_code: str
    confidence: float
    clip_name: str
    model_type: str = "bird"
    # REST rows only, as upstream: heard before, but a first this year or season.
    new_this_year: bool = False
    new_this_season: bool = False


@dataclass(eq=False)
class Subscriber:
    """One connected SSE client."""

    kind: str  # "detections" or "audio"
    authed: bool
    queue: asyncio.Queue[tuple[str | None, Any] | None] = field(
        default_factory=asyncio.Queue
    )


def load_fixture(name: str, group: str = "auth") -> Any:
    return json.loads((FIXTURES / group / f"{name}.json").read_text())


def anonymous_name(source_id: str, source_type: str = "rtsp") -> str:
    """The label an unauthenticated client sees instead of a source name."""
    if source_type == "audio_card":
        return "Audio Source"
    return f"camera-{source_id[:8]}"


def now() -> datetime:
    return datetime.now().astimezone()


class MockState:
    """Everything the handlers read and the control API changes."""

    def __init__(self, config: MockConfig) -> None:
        self.config = config
        self.rng = random.Random(config.seed)
        self.started = time.monotonic()
        self.csrf_token = secrets.token_hex(16)
        self.sessions: set[str] = set()
        self.codes: dict[str, float] = {}  # single-use code -> expiry
        self.subscribers: set[Subscriber] = set()
        self.requests: deque[dict[str, Any]] = deque(maxlen=1000)
        # (kind, ident) -> Retry-After seconds (None: no header); see app.py.
        self.not_ready: dict[tuple[str, str], int | None] = {}
        self._load()

    # --- loading ---------------------------------------------------------

    def _load(self) -> None:
        analytics = load_fixture("analytics_sources")["sources"]
        analytics_week = load_fixture("analytics_sources_week")["sources"]
        # A name can have several analytics ids (the source was re-added over the
        # years). New detections belong to the current one, which is the one
        # with recent data, so that dated and all-time counts move together.
        analytics_ids: dict[str, str] = {}
        for row in (*analytics_week, *analytics):
            analytics_ids.setdefault(row["name"], row["id"])
        streams = load_fixture("settings_realtime")["rtsp"]["streams"]
        urls = {s["name"]: s["url"] for s in streams}
        self.sources = [
            Source(
                registry_id=s["id"],
                name=s["name"],
                url=urls[s["name"]],
                type=s["type"],
                analytics_id=analytics_ids[s["name"]],
            )
            for s in load_fixture("streams_sources")["sources"]
        ]
        if self.config.sound_card:
            self.sources.append(
                Source(
                    registry_id=SOUND_CARD["id"],
                    name=SOUND_CARD["name"],
                    url=SOUND_CARD["url"],
                    type=SOUND_CARD["type"],
                    analytics_id=SOUND_CARD["analytics_id"],
                )
            )

        rows: dict[int, dict[str, Any]] = {}
        for name in ("detections_recent", "detections"):
            payload = load_fixture(name)
            for row in payload if isinstance(payload, list) else payload["data"]:
                rows[row["id"]] = row

        newest = max(datetime.fromisoformat(r["timestamp"]) for r in rows.values())
        # Move the captured history so that it ends just before "now".
        self.shift = now() - timedelta(seconds=30) - newest

        by_name = {s.name: s for s in self.sources}
        self.detections = sorted(
            (
                Detection(
                    id=row["id"],
                    when=self._shifted(row["timestamp"]),
                    source=by_name[row["source"]["displayName"]],
                    common_name=row["commonName"],
                    scientific_name=row["scientificName"],
                    species_code=row["speciesCode"],
                    confidence=row["confidence"],
                    clip_name=row["clipName"],
                    model_type=row["modelType"],
                )
                for row in rows.values()
            ),
            key=lambda d: (d.when, d.id),
        )
        self._next_id = itertools.count(max(rows) + 1)

        self.summary_all = self._load_summary("species_summary_all")
        self.summary_week = self._load_summary("species_summary_week")
        self.daily = load_fixture("species_daily")
        for row in self.daily:
            for key in ("first_heard", "latest_heard"):
                captured = datetime.combine(
                    newest.date(), datetime.strptime(row[key], "%H:%M:%S").time()
                ).replace(tzinfo=newest.tzinfo)
                row[key] = (captured + self.shift).astimezone().strftime("%H:%M:%S")
        self.analytics_sources = analytics
        self.analytics_sources_week = analytics_week
        if self.config.sound_card:
            for rows in (self.analytics_sources, self.analytics_sources_week):
                rows.append(
                    {
                        "id": SOUND_CARD["analytics_id"],
                        "name": SOUND_CARD["name"],
                        "count": 0,
                    }
                )

        self.species = {
            r["common_name"]: (r["scientific_name"], r["species_code"])
            for r in self.summary_all + self.daily
        }
        for det in self.detections:
            self.species.setdefault(
                det.common_name, (det.scientific_name, det.species_code)
            )
        self.rotation = list(self.species)
        self.new_pool = [s for s in NEW_SPECIES if s[0] not in self.species]
        self.first_seen_today: set[str] = set()
        self._generated = 0

    def _shifted(self, timestamp: str) -> datetime:
        return (datetime.fromisoformat(timestamp) + self.shift).astimezone()

    def _load_summary(self, name: str) -> list[dict[str, Any]]:
        rows = load_fixture(name)
        for row in rows:
            for key in ("first_heard", "last_heard"):
                row[key] = self._shifted(row[key]).isoformat(timespec="seconds")
        return rows

    # --- lookups ---------------------------------------------------------

    def find_source(self, key: str) -> Source | None:
        """Accept a registry id, display name, analytics id or URL."""
        for source in self.sources:
            if key in (
                source.registry_id,
                source.name,
                source.analytics_id,
                source.url,
            ):
                return source
        return None

    def find_species(self, name: str) -> str | None:
        """Common name for a common or scientific name."""
        wanted = name.casefold()
        for common, (scientific, _) in self.species.items():
            if wanted in (common.casefold(), scientific.casefold()):
                return common
        return None

    def history_count(self, day: date) -> int:
        """Detections on a past day, from the captured ``time/daily`` history."""
        history = [row["count"] for row in load_fixture("time_daily")["data"]]
        return history[(date.today() - day).days % len(history)]

    def daily_for(self, day: date) -> list[dict[str, Any]]:
        """``species/daily`` rows of a past day.

        Built from the detections the mock knows for that day; days before the
        captured history get rows shaped like today's, scaled to the day's
        ``time/daily`` count, so charts of past days have something to show.
        """
        rows = self._daily_from_detections(day)
        return rows or self._daily_synthetic(day)

    def _daily_synthetic(self, day: date) -> list[dict[str, Any]]:
        total = self.history_count(day)
        weight = sum(r["count"] for r in self.daily) or 1
        rows = []
        for template in sorted(self.daily, key=lambda r: r["count"], reverse=True):
            count = round(total * template["count"] / weight)
            if count <= 0:
                continue
            hourly = [
                round(n * count / template["count"]) for n in template["hourly_counts"]
            ]
            peak = max(range(24), key=lambda h: template["hourly_counts"][h])
            hourly[peak] += count - sum(hourly)
            if hourly[peak] < 0:
                hourly = [0] * 24
                hourly[peak] = count
            hours = [h for h, n in enumerate(hourly) if n > 0]
            rows.append(
                {
                    "scientific_name": template["scientific_name"],
                    "common_name": template["common_name"],
                    "species_code": template["species_code"],
                    "count": count,
                    "hourly_counts": hourly,
                    "high_confidence": template["high_confidence"],
                    "max_confidence": template["max_confidence"],
                    "first_heard": f"{hours[0]:02d}:00:00",
                    "latest_heard": f"{hours[-1]:02d}:59:00",
                    "thumbnail_url": self.image_path(template["scientific_name"]),
                    "days_since_first_seen": DAYS_KNOWN,
                }
            )
        return rows

    def _daily_from_detections(self, day: date) -> list[dict[str, Any]]:
        rows: dict[str, dict[str, Any]] = {}
        for det in self.detections:
            if det.when.date() != day:
                continue
            clock = det.when.strftime("%H:%M:%S")
            row = rows.get(det.common_name)
            if row is None:
                row = rows[det.common_name] = {
                    "scientific_name": det.scientific_name,
                    "common_name": det.common_name,
                    "species_code": det.species_code,
                    "count": 0,
                    "hourly_counts": [0] * 24,
                    "high_confidence": False,
                    "max_confidence": 0.0,
                    "first_heard": clock,
                    "latest_heard": clock,
                    "thumbnail_url": self.image_path(det.scientific_name),
                    "days_since_first_seen": DAYS_KNOWN,
                }
            row["count"] += 1
            row["hourly_counts"][det.when.hour] += 1
            row["first_heard"] = min(row["first_heard"], clock)
            row["latest_heard"] = max(row["latest_heard"], clock)
            row["max_confidence"] = max(row["max_confidence"], det.confidence)
            row["high_confidence"] = row["max_confidence"] >= 0.8
        return list(rows.values())

    # --- new detections --------------------------------------------------

    def add_detection(
        self,
        *,
        species: str | None = None,
        source: str | None = None,
        confidence: float | None = None,
        new_species: bool = False,
        scientific_name: str | None = None,
        new_this_year: bool = False,
        new_this_season: bool = False,
    ) -> Detection:
        """Record a detection and push it to every detection subscriber."""
        common = (self.find_species(species) or species) if species else None
        if common is None and new_species and self.new_pool:
            common = self.new_pool[0][0]
        if common is None:
            common = self.rng.choice(self.rotation)

        if common not in self.species:
            pooled = next((s for s in self.new_pool if s[0] == common), None)
            code = pooled[2] if pooled else "mock" + str(len(self.species))
            self.species[common] = (
                scientific_name or (pooled[1] if pooled else common),
                code,
            )
            new_species = True
        self.new_pool = [s for s in self.new_pool if s[0] != common]
        if new_species:
            self.first_seen_today.add(common)

        if source is None:
            picked: Source | None = self.rng.choice(self.sources)
        else:
            picked = self.find_source(source)
        if picked is None:
            raise ValueError(f"unknown source {source!r}")

        scientific, code = self.species[common]
        when = now()
        if confidence is None:
            confidence = round(self.rng.uniform(0.65, 0.99), 2)
        clip = (
            f"{scientific.lower().replace(' ', '_')}_{round(confidence * 100)}p_"
            f"{when:%Y%m%dT%H%M%S}Z.wav"
        )
        detection = Detection(
            id=next(self._next_id),
            when=when,
            source=picked,
            common_name=common,
            scientific_name=scientific,
            species_code=code,
            confidence=confidence,
            clip_name=clip,
            new_this_year=new_this_year,
            new_this_season=new_this_season,
        )
        self.detections.append(detection)
        self._count(detection)

        self._broadcast(
            "detections", lambda a: ("pending", [self.pending(detection, a)])
        )
        self._broadcast(
            "detections", lambda a: ("detection", self.sse_detection(detection, a))
        )
        self._broadcast("detections", lambda a: ("pending", []))
        return detection

    def generate_detection(self) -> Detection:
        """The next synthetic detection, occasionally a brand new species."""
        self._generated += 1
        every = self.config.new_species_every
        species = self.rotation[(self._generated - 1) % len(self.rotation)]
        if every and self._generated % every == 0 and self.new_pool:
            return self.add_detection(new_species=True)
        source = self.sources[(self._generated - 1) % len(self.sources)]
        return self.add_detection(species=species, source=source.registry_id)

    def _count(self, det: Detection) -> None:
        """Keep the analytics endpoints consistent with new detections."""
        clock = det.when.strftime("%H:%M:%S")
        stamp = det.when.isoformat(timespec="seconds")

        row = next((r for r in self.daily if r["common_name"] == det.common_name), None)
        if row is None:
            row = {
                "scientific_name": det.scientific_name,
                "common_name": det.common_name,
                "species_code": det.species_code,
                "count": 0,
                "hourly_counts": [0] * 24,
                "high_confidence": False,
                "max_confidence": 0.0,
                "first_heard": clock,
                "latest_heard": clock,
                "thumbnail_url": self.image_path(det.scientific_name),
            }
            if det.common_name in self.first_seen_today:
                row["is_new_species"] = True  # days_since_first_seen omitted (0)
            self.daily.append(row)
        row["count"] += 1
        row["hourly_counts"][det.when.hour] += 1
        row["latest_heard"] = clock
        row["max_confidence"] = max(row["max_confidence"], det.confidence)
        row["high_confidence"] = row["max_confidence"] >= 0.8

        for summary in (self.summary_all, self.summary_week):
            entry = next(
                (r for r in summary if r["common_name"] == det.common_name), None
            )
            if entry is None:
                entry = {
                    "scientific_name": det.scientific_name,
                    "common_name": det.common_name,
                    "species_code": det.species_code,
                    "count": 0,
                    "first_heard": stamp,
                    "last_heard": stamp,
                    "avg_confidence": det.confidence,
                    "max_confidence": 0.0,
                    "thumbnail_url": self.image_path(det.scientific_name),
                }
                summary.append(entry)
            entry["avg_confidence"] = (
                entry["avg_confidence"] * entry["count"] + det.confidence
            ) / (entry["count"] + 1)
            entry["count"] += 1
            entry["last_heard"] = stamp
            entry["max_confidence"] = max(entry["max_confidence"], det.confidence)

        for sources in (self.analytics_sources, self.analytics_sources_week):
            for item in sources:
                if item["id"] == det.source.analytics_id:
                    item["count"] += 1

    # --- serialisation ---------------------------------------------------

    @staticmethod
    def image_path(scientific_name: str) -> str:
        return f"/api/v2/media/image/{quote(scientific_name)}"

    def _tracking(self, det: Detection) -> dict[str, Any]:
        """Species-tracking fields; upstream omits zero and false values."""
        if det.common_name in self.first_seen_today:
            return {"isNewSpecies": True} if det.when.date() == date.today() else {}
        return {"daysSinceFirstSeen": DAYS_KNOWN}

    def rest_detection(self, det: Detection, authed: bool) -> dict[str, Any]:
        out: dict[str, Any] = {
            "id": det.id,
            "date": det.when.date().isoformat(),
            "time": det.when.strftime("%H:%M:%S"),
            "timestamp": det.when.isoformat(timespec="seconds"),
            "beginTime": (det.when - timedelta(seconds=9)).isoformat(
                timespec="seconds"
            ),
            "endTime": (det.when + timedelta(seconds=6)).isoformat(timespec="seconds"),
            "speciesCode": det.species_code,
            "scientificName": det.scientific_name,
            "commonName": det.common_name,
            "confidence": det.confidence,
            "clipName": det.clip_name,
            "modelType": det.model_type,
            "verified": "unverified",
            "locked": False,
            **self._tracking(det),
        }
        if "daysSinceFirstSeen" in out:
            out |= {
                "daysThisYear": DAYS_KNOWN,
                "daysThisSeason": 5,
                "currentSeason": "winter",
            }
        else:
            out |= {"isNewThisYear": True, "isNewThisSeason": True}
        # A zero day count is omitted.
        if det.new_this_year:
            out["isNewThisYear"] = True
            out.pop("daysThisYear", None)
        if det.new_this_season:
            out["isNewThisSeason"] = True
            out.pop("daysThisSeason", None)
        if authed:
            out["source"] = {
                "id": det.source.url,
                "type": det.source.type,
                "displayName": det.source.name,
            }
        return out

    def sse_detection(self, det: Detection, authed: bool) -> dict[str, Any]:
        source = {"id": det.source.registry_id}
        if authed:
            source["displayName"] = det.source.name
        keys = ("id", "date", "time", "speciesCode", "scientificName", "commonName")
        keys += ("confidence", "clipName", "beginTime", "endTime", "locked")
        rest = self.rest_detection(det, authed)
        return {
            **{key: rest[key] for key in keys},
            "latitude": 0,
            "longitude": 0,
            "source": source,
            "birdImage": {
                "url": self.image_path(det.scientific_name),
                "scientificName": det.scientific_name,
                "licenseName": "CC0 1.0 Universal",
                "licenseURL": "https://creativecommons.org/publicdomain/zero/1.0/",
                "authorName": "Mock Author",
                "sourceProvider": "mock",
            },
            "timestamp": det.when.isoformat(),
            "eventType": "new_detection",
            **self._tracking(det),
        }

    def pending(self, det: Detection, authed: bool) -> dict[str, Any]:
        epoch = int(det.when.timestamp())
        return {
            "species": det.common_name,
            "scientificName": det.scientific_name,
            "thumbnail": self.image_path(det.scientific_name),
            "status": "active",
            "firstDetected": epoch - 4,
            "audioCapturedAt": epoch - 5,
            "lastUpdated": epoch,
            "source": det.source.name if authed else "",
            "sourceID": det.source.registry_id,
            "bestModelID": "Perch_V2",
            "hitCount": 2,
        }

    def source_list(self, authed: bool, sound_cards: bool = False) -> dict[str, Any]:
        """``streams/sources``, or with ``sound_cards`` ``system/audio/sources``."""
        payload = deepcopy(load_fixture("streams_sources"))
        if sound_cards and self.config.sound_card:
            payload["sources"].append(
                {
                    "id": SOUND_CARD["id"],
                    "name": SOUND_CARD["name"],
                    "type": SOUND_CARD["type"],
                    "state": "running",
                }
            )
        if not authed:
            for item in payload["sources"]:
                item["name"] = anonymous_name(item["id"], item["type"])
        return payload

    # --- audio levels and SSE --------------------------------------------

    def emit_levels(self, levels: dict[str, int] | None = None) -> None:
        """Push one audio-level message; random levels unless given by source."""
        given: dict[str, int] = {}
        for key, level in (levels or {}).items():
            source = self.find_source(key)
            if source is None:
                raise ValueError(f"unknown source {key!r}")
            given[source.registry_id] = int(level)
        values = {
            s.registry_id: given.get(s.registry_id, 0)
            if levels
            else self.rng.randint(0, 80)
            for s in self.sources
        }

        def message(authed: bool) -> tuple[None, dict[str, Any]]:
            return None, {
                "type": "audio-level",
                "levels": {
                    s.registry_id: {
                        "level": values[s.registry_id],
                        "clipping": values[s.registry_id] >= 100,
                        "source": s.registry_id,
                        "name": s.name
                        if authed
                        else anonymous_name(s.registry_id, s.type),
                    }
                    for s in self.sources
                },
            }

        self._broadcast("audio", message)

    def _broadcast(self, kind: str, build: Any) -> None:
        for subscriber in self.subscribers:
            if subscriber.kind == kind:
                subscriber.queue.put_nowait(build(subscriber.authed))

    def subscriber_count(self, kind: str) -> int:
        return sum(1 for s in self.subscribers if s.kind == kind)

    def close_streams(self) -> None:
        for subscriber in self.subscribers:
            subscriber.queue.put_nowait(STREAM_CLOSED)

    def set_mode(self, mode: str) -> None:
        if mode not in MODES:
            raise ValueError(f"unknown mode {mode!r}, expected one of {MODES}")
        self.config.mode = mode
        # Reconnecting clients must see the new mode's view.
        self.close_streams()
