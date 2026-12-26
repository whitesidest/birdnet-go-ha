"""Parsing against every captured v2 fixture, and tolerance of odd payloads."""

from __future__ import annotations

from collections.abc import Callable
import dataclasses
from datetime import UTC, date, datetime, time, timedelta, timezone
import json
from typing import Any

import pytest

from custom_components.birdnet_go.api import (
    AppConfig,
    AudioLevelSample,
    AudioSource,
    BirdNetGoParseError,
    DailyCount,
    DailySpecies,
    Detection,
    DetectionPage,
    DetectionQuery,
    Health,
    PendingDetection,
    ServerSentEvent,
    SourceCount,
    SourceInfo,
    SpeciesSummary,
    StreamDetection,
    StreamPending,
    SunTimes,
    models,
)
from custom_components.birdnet_go.api.sse import (
    decode_audio_level_event,
    decode_detection_event,
)

from .conftest import V2, load_v2


def _sse_detections(payload: Any) -> list[Any]:
    return [
        decode_detection_event(ServerSentEvent(e.get("event"), json.dumps(e["data"])))
        for e in payload
    ]


def _sse_levels(payload: Any) -> list[Any]:
    return [
        decode_audio_level_event(ServerSentEvent(e.get("event"), json.dumps(e["data"])))
        for e in payload
    ]


# Every fixture the integration reads, mapped to its parser.
PARSERS: dict[str, Callable[[Any], Any]] = {
    "app_config": AppConfig.from_dict,
    "app_config_forwarded_prefix": AppConfig.from_dict,
    "app_config_after_login": AppConfig.from_dict,
    "health": Health.from_dict,
    "audio_sources": AudioSource.from_payload,
    "streams_sources": AudioSource.from_payload,
    "detections_recent": Detection.from_list,
    "detections": DetectionPage.from_dict,
    "detections_hourly": DetectionPage.from_dict,
    "detections_range": DetectionPage.from_dict,
    "detections_search": DetectionPage.from_dict,
    "detections_species": DetectionPage.from_dict,
    "species_daily": DailySpecies.from_list,
    "species_summary_all": SpeciesSummary.from_list,
    "species_summary_week": SpeciesSummary.from_list,
    "analytics_sources": SourceCount.from_payload,
    "analytics_sources_week": SourceCount.from_payload,
    "time_daily": DailyCount.from_payload,
    "sun": SunTimes.from_dict,
    "sun_range": SunTimes.from_dict,
    "sse_detections": _sse_detections,
    "sse_audio_level": _sse_levels,
}

# Captured for the record but deliberately not parsed (docs/api-contract.md):
# auth_status cannot tell bypass from a session, system_info and
# settings_realtime need a session and leak host details, ping and sse_status
# add nothing to health. The auth_flow bodies are exercised by test_client.py.
NOT_PARSED = {
    "ping",
    "auth_status",
    "auth_status_after_logout",
    "system_info",
    "settings_realtime",
    "sse_status",
    "login_ok",
    "login_bad_password",
    "login_missing_password",
    "callback",
    "csrf_probe",
    "logout",
}

ALL_FIXTURES = sorted(
    (path.parent.name, path.stem)
    for path in V2.glob("*/*.json")
    if path.parent.name in ("guest", "auth", "auth_flow")
)


def test_every_fixture_is_classified() -> None:
    names = {name for _, name in ALL_FIXTURES}
    assert names == set(PARSERS) | NOT_PARSED
    assert not set(PARSERS) & NOT_PARSED


@pytest.mark.parametrize(
    ("mode", "name"),
    [(mode, name) for mode, name in ALL_FIXTURES if name in PARSERS],
)
def test_fixture_parses(mode: str, name: str) -> None:
    """Every fixture parses, and list fixtures lose no items."""
    payload = load_v2(mode, name)
    result = PARSERS[name](payload)
    assert result is not None
    if isinstance(payload, list) and name not in ("sse_detections", "sse_audio_level"):
        assert len(result) == len(payload)
    if isinstance(result, DetectionPage):
        assert len(result.items) == len(payload["data"])
    if name in ("sse_detections", "sse_audio_level"):
        assert all(item is not None for item in result)


# --- specific values -------------------------------------------------------------


def test_app_config() -> None:
    config = AppConfig.from_dict(load_v2("auth", "app_config"))
    assert config == AppConfig(
        version="20260716",
        base_path="",
        security_enabled=True,
        access_allowed=True,
        private_mode=True,
        basic_auth_enabled=True,
        oauth_providers=(),
    )
    assert (
        AppConfig.from_dict(load_v2("auth", "app_config_forwarded_prefix")).base_path
        == "/birdnet"
    )


def test_app_config_without_security_block() -> None:
    config = AppConfig.from_dict({"version": 20260716, "providers": "x"})
    assert config.version is None  # not a string
    assert not config.access_allowed
    assert not config.private_mode  # absent on older builds counts as False
    assert config.base_path == ""


def test_health() -> None:
    health = Health.from_dict(load_v2("auth", "health"))
    assert health.status == "healthy"
    assert health.version == "20260716"
    assert health.build_date == datetime(2026, 7, 16, 20, 4, 17, tzinfo=UTC)
    assert health.database_status == "connected"
    assert health.uptime_seconds == pytest.approx(890956.18, abs=0.01)
    assert health.cpu_percent == pytest.approx(99.875)
    assert health.memory_total_mb == 4096
    assert health.memory_used_percent == pytest.approx(36.06, abs=0.01)
    assert health.disk_free_gb == pytest.approx(9.18, abs=0.01)
    assert health.disk_total_gb == pytest.approx(48.91, abs=0.01)
    assert health.disk_used_percent == pytest.approx(80.21, abs=0.01)
    assert health.utc_offset == timedelta(hours=-8)
    assert health.started_at == health.timestamp - timedelta(seconds=890956.182774008)


def test_health_uptime_falls_back_to_go_duration() -> None:
    health = Health.from_dict({"uptime": "1h2m3.5s", "uptime_seconds": "bad"})
    assert health.uptime_seconds == pytest.approx(3723.5)
    assert health.status == "unknown"
    assert health.started_at is None
    assert Health.from_dict({"uptime": "soon"}).uptime_seconds is None
    assert models.parse_go_duration("1m500ms") == pytest.approx(60.5)


def test_rest_detection() -> None:
    first = Detection.from_list(load_v2("auth", "detections_recent"))[0]
    pacific = timezone(timedelta(hours=-8))
    assert first.id == 85001
    assert first.detected_at == datetime(2026, 12, 26, 9, 42, 58, tzinfo=pacific)
    assert first.scientific_name == "Corvus brachyrhynchos"
    assert first.common_name == "American Crow"
    assert first.species_code == "amecro"
    assert first.confidence == 0.95
    assert first.has_clip
    assert first.verified == "unverified"
    assert not first.locked
    assert not first.is_new_species
    assert first.days_since_first_seen == 163
    assert first.days_this_season == 5
    assert first.current_season == "winter"
    assert first.is_new_this_year is None
    assert first.image is None
    assert first.source == SourceInfo(
        registry_id=None,
        url="rtsp://192.0.2.10:8554/front",
        display_name="Front Yard",
        type="rtsp",
    )
    # The stream URL is sensitive: it never appears in a repr.
    assert "192.0.2.10" not in repr(first)


def test_sse_detection_uses_date_and_time_not_send_time() -> None:
    events = load_v2("guest", "sse_detections")
    payload = next(e["data"] for e in events if e["event"] == "detection")
    detection = Detection.from_dict(payload)
    pacific = timezone(timedelta(hours=-8))
    # timestamp is 09:41:15.112264677 (nanoseconds); date + time is 09:40:53.
    assert detection.detected_at == datetime(2026, 12, 26, 9, 40, 53, tzinfo=pacific)
    assert detection.source == SourceInfo(
        registry_id="rtsp_24de803e", url=None, display_name="Front Yard", type=None
    )
    assert detection.image is not None
    assert detection.image.author_name == "Adam Jackson"
    assert detection.image.license_name == "CC0 1.0 Universal"
    assert detection.image.source_provider == "avicommons"
    assert detection.is_new_this_season is None  # REST only


def test_detected_at_fallbacks() -> None:
    base = {"id": 1, "scientificName": "A b", "commonName": "C"}
    stamp = "2026-01-02T03:04:05.123456789+01:00"
    only_stamp = Detection.from_dict(base | {"timestamp": stamp})
    assert only_stamp.detected_at == datetime(
        2026, 1, 2, 3, 4, 5, 123456, tzinfo=timezone(timedelta(hours=1))
    )
    begin = Detection.from_dict(
        base
        | {
            "date": "2026-01-02",
            "time": "03:00:00",
            "beginTime": "2026-01-02T02:59:00Z",
        }
    )
    assert begin.detected_at == datetime(2026, 1, 2, 3, tzinfo=UTC)
    naive = Detection.from_dict(base | {"date": "2026-01-02", "time": "03:00:00"})
    assert naive.detected_at.tzinfo is UTC
    with pytest.raises(BirdNetGoParseError):
        Detection.from_dict(base)


def test_pending_detection() -> None:
    events = load_v2("guest", "sse_detections")
    payload = next(e["data"] for e in events if e["event"] == "pending" and e["data"])
    items = PendingDetection.from_list(payload)
    assert len(items) == len(payload)
    first = items[0]
    assert first.common_name == "American Crow"
    assert first.status == "approved"
    assert first.source_name == "Front Yard"
    assert first.source_id == "rtsp_24de803e"
    assert first.hit_count == 2
    assert first.first_detected == datetime.fromtimestamp(1798306855, UTC)
    assert first.last_updated == datetime.fromtimestamp(1798306859, UTC)
    guest = PendingDetection.from_dict(payload[0] | {"source": ""})
    assert guest.source_name is None
    assert PendingDetection.from_list(None) == ()


def test_species_daily() -> None:
    rows = DailySpecies.from_list(load_v2("auth", "species_daily"))
    crow = rows[0]
    assert crow.common_name == "American Crow"
    assert crow.count == 48
    assert len(crow.hourly_counts) == 24
    assert crow.hourly_counts[7] == 22
    assert crow.max_confidence == 0.99
    assert crow.first_heard == time(9, 42, 58)
    assert not crow.in_new_window
    assert not crow.first_seen_today
    new = DailySpecies.from_dict(
        {"scientific_name": "A b", "common_name": "C", "is_new_species": True}
    )
    assert new.first_seen_today  # window flag and no days_since_first_seen
    old = dataclasses.replace(new, days_since_first_seen=3)
    assert not old.first_seen_today


def test_species_summary() -> None:
    rows = SpeciesSummary.from_list(load_v2("auth", "species_summary_week"))
    crow = rows[0]
    assert crow.count == 552
    assert crow.first_heard == datetime(
        2026, 12, 20, 6, 44, 15, tzinfo=timezone(timedelta(hours=-8))
    )
    assert crow.max_confidence == 1.0
    assert crow.avg_confidence == pytest.approx(0.7754, abs=1e-4)


def test_source_counts_keep_duplicate_names() -> None:
    rows = SourceCount.from_payload(load_v2("auth", "analytics_sources"))
    assert [r.analytics_id for r in rows if r.name == "Deck"] == ["1", "5"]
    assert rows[0] == SourceCount(analytics_id="1", name="Deck", count=22546)


def test_daily_counts() -> None:
    rows = DailyCount.from_payload(load_v2("auth", "time_daily"))
    assert rows[0] == DailyCount(date=date(2026, 12, 26), count=162)
    assert len(rows) == 7


def test_sun() -> None:
    sun = SunTimes.from_dict(load_v2("auth", "sun"))
    assert sun == SunTimes(
        date=date(2026, 12, 26),
        civil_dawn=390,
        sunrise=420,
        sunset=1080,
        civil_dusk=1110,
    )
    assert SunTimes.from_dict(load_v2("auth", "sun") | {"available": False}) is None
    assert SunTimes.from_dict({"date": "2026-12-26", "sunrise": 1}) is None


def test_audio_sources() -> None:
    rows = AudioSource.from_payload(load_v2("auth", "streams_sources"))
    assert rows[0] == AudioSource(registry_id="rtsp_e0f5dcab", name="Deck", type="rtsp")


def test_audio_level_frames() -> None:
    frames = _sse_levels(load_v2("auth", "sse_audio_level"))
    assert frames[0] == (
        AudioLevelSample("rtsp_24de803e", "Front Yard", 0, False),
        AudioLevelSample("rtsp_adf898c6", "Guest Gate", 0, False),
        AudioLevelSample("rtsp_e0f5dcab", "Deck", 0, False),
    )
    frame = AudioLevelSample.from_frame(
        {
            "type": "audio-level",
            "levels": {
                "a": {"level": 150, "clipping": True},
                "b": {"level": "42.4"},
                "c": "junk",
            },
        }
    )
    assert frame == (
        AudioLevelSample("a", None, 100, True),
        AudioLevelSample("b", None, 42, False),
    )
    assert AudioLevelSample.from_frame({"levels": None}) == ()


def test_sse_fixture_events() -> None:
    decoded = _sse_detections(load_v2("guest", "sse_detections"))
    kinds = [type(item).__name__ for item in decoded]
    assert kinds == [
        "StreamConnected",
        "StreamPending",
        "StreamDetection",
        "StreamPending",
        "StreamPending",
        "StreamPending",
        "StreamHeartbeat",
    ]
    detection = next(i for i in decoded if isinstance(i, StreamDetection))
    assert detection.detection.id == 84998
    assert all(
        isinstance(i.items, tuple) for i in decoded if isinstance(i, StreamPending)
    )


# --- tolerance -------------------------------------------------------------------


def test_extra_fields_are_ignored() -> None:
    payload = load_v2("auth", "detections_recent")[0] | {
        "model": "BirdNET",
        "comments": [],
        "timeOfDay": "day",
        "brandNewField": {"nested": True},
    }
    assert Detection.from_dict(payload).id == 85001
    row = load_v2("auth", "species_daily")[0] | {"surprise": 1}
    assert DailySpecies.from_dict(row).count == 48


def test_list_items_missing_required_fields_are_skipped(
    caplog: pytest.LogCaptureFixture,
) -> None:
    rows = load_v2("auth", "detections_recent")
    broken = [dict(rows[0]), dict(rows[1]), "not an object", dict(rows[2])]
    del broken[0]["id"]
    del broken[1]["commonName"]
    with caplog.at_level("DEBUG"):
        parsed = Detection.from_list(broken)
    assert [d.id for d in parsed] == [rows[2]["id"]]
    assert "Skipping detection item 0" in caplog.text
    # Nothing sensitive in the log line.
    assert "192.0.2" not in caplog.text

    summary = load_v2("auth", "species_summary_all")
    del summary[0]["scientific_name"]
    assert len(SpeciesSummary.from_list(summary)) == len(summary) - 1
    assert SourceCount.from_payload({"sources": [{"name": "x"}, {"id": 3}]}) == (
        SourceCount("3", "3", 0),
    )
    assert DailyCount.from_payload({"data": [{"count": 1}, {"date": "bad"}]}) == ()
    assert AudioSource.from_payload({"sources": [{"name": "no id"}]}) == ()


def test_missing_optional_fields_default() -> None:
    detection = Detection.from_dict(
        {
            "id": "17",
            "date": "2026-12-26",
            "time": "09:00:00",
            "scientificName": "A b",
            "commonName": "C",
        }
    )
    assert detection.id == 17  # numbers given as strings are coerced
    assert detection.confidence == 0.0
    assert detection.source is None  # guests get no source on REST
    assert not detection.has_clip
    assert not detection.is_new_species  # absent isNewSpecies
    assert detection.days_since_first_seen is None  # absent: unknown or 0
    assert detection.image is None
    assert detection.begin_time is None


def test_wrongly_typed_fields() -> None:
    base = load_v2("auth", "detections_recent")[0]
    detection = Detection.from_dict(
        base
        | {
            "confidence": "1.7",
            "locked": "yes",
            "clipName": "",
            "speciesCode": 5,
            "daysSinceFirstSeen": "12",
            "isNewSpecies": "true",  # only a real True counts
            "source": "rtsp://192.0.2.1/x",
            "verified": None,
            "beginTime": "not a time",
            "birdImage": [],
        }
    )
    assert detection.confidence == 1.0  # clamped
    assert detection.locked
    assert not detection.has_clip
    assert detection.species_code is None
    assert detection.days_since_first_seen == 12
    assert not detection.is_new_species
    assert detection.source is None
    assert detection.verified is None
    assert detection.begin_time is None
    assert detection.image is None
    assert Detection.from_dict(base | {"confidence": -3}).confidence == 0.0
    assert Detection.from_dict(base | {"isNewSpecies": True}).is_new_species

    health = Health.from_dict({"system": "x", "uptime_seconds": True, "status": 1})
    assert health.cpu_percent is None
    assert health.uptime_seconds is None
    assert health.status == "unknown"


def test_hourly_counts_are_padded_or_cut() -> None:
    base = {"scientific_name": "A b", "common_name": "C"}
    short = DailySpecies.from_dict(base | {"hourly_counts": [1, "2", None]})
    assert short.hourly_counts == (1, 2, 0) + (0,) * 21
    long = DailySpecies.from_dict(base | {"hourly_counts": list(range(30))})
    assert long.hourly_counts == tuple(range(24))
    missing = DailySpecies.from_dict(base | {"hourly_counts": "x"})
    assert missing.hourly_counts == (0,) * 24


@pytest.mark.parametrize(
    ("parse", "payload"),
    [
        (Detection.from_list, {"data": []}),
        (Detection.from_dict, []),
        (DetectionPage.from_dict, []),
        (DetectionPage.from_dict, {"data": "nope"}),
        (Health.from_dict, None),
        (AppConfig.from_dict, "x"),
        (DailySpecies.from_list, {}),
        (SpeciesSummary.from_list, 3),
        (SourceCount.from_payload, "x"),
        (SourceCount.from_payload, {"sources": {}}),
        (DailyCount.from_payload, 1),
        (AudioSource.from_payload, None),
        (SunTimes.from_dict, []),
        (PendingDetection.from_list, {}),
        (AudioLevelSample.from_frame, []),
    ],
)
def test_wrong_top_level_shape_raises(
    parse: Callable[[Any], Any], payload: Any
) -> None:
    with pytest.raises(BirdNetGoParseError):
        parse(payload)


def test_wrapped_lists_accept_bare_and_missing() -> None:
    assert AudioSource.from_payload([{"id": "x"}]) == (
        AudioSource("x", "x", "unknown"),
    )
    assert AudioSource.from_payload({}) == ()
    assert DetectionPage.from_dict({}) == DetectionPage((), 0, 0, 0)


def test_no_private_fields_in_models() -> None:
    """Coordinates, weather and clip names are never stored (§4)."""
    forbidden = {"latitude", "longitude", "weather", "clip_name", "csrf_token"}
    for value in vars(models).values():
        if dataclasses.is_dataclass(value):
            names = {f.name for f in dataclasses.fields(value)}
            assert not names & forbidden, value


def test_models_are_frozen() -> None:
    sun = SunTimes(date(2026, 1, 1), 1, 2, 3, 4)
    with pytest.raises(dataclasses.FrozenInstanceError):
        sun.sunrise = 5  # type: ignore[misc]


def test_detection_query_params() -> None:
    assert DetectionQuery().to_params() == {"numResults": "20", "offset": "0"}
    params = DetectionQuery(
        limit=5,
        offset=10,
        species="Corvus brachyrhynchos",
        source="Deck",
        start_date=date(2026, 12, 1),
        end_date=date(2026, 12, 7),
        min_confidence=0.755,
    ).to_params()
    assert params == {
        "numResults": "5",
        "offset": "10",
        "queryType": "species",
        "species": "Corvus brachyrhynchos",
        "source": "Deck",
        "start_date": "2026-12-01",
        "end_date": "2026-12-07",
        "confidence": ">=76",
    }
    assert "includeWeather" not in params
