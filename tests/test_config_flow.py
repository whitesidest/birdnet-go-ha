"""Tests for the config and options flows (architecture.md §8.3, §8.5)."""

from __future__ import annotations

from collections.abc import Iterator
import ssl
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import aiohttp
from homeassistant.config_entries import SOURCE_USER, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType, InvalidData
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.birdnet_go.api import (
    AppConfig,
    BirdNetGoAuthError,
    BirdNetGoAuthUnsupportedError,
    BirdNetGoClient,
    BirdNetGoConnectionError,
    BirdNetGoNotFoundError,
    BirdNetGoParseError,
    BirdNetGoRateLimitError,
    BirdNetGoResponseError,
    BirdNetGoTimeoutError,
)
from custom_components.birdnet_go.config_flow import (
    InvalidURL,
    may_reuse_password,
    normalize_url,
    unique_id_from_url,
)
from custom_components.birdnet_go.const import (
    CONF_AUDIO_LEVEL_INTERVAL,
    CONF_EXCLUDED_SOURCES,
    CONF_MIN_CONFIDENCE,
    CONF_PASSWORD,
    CONF_REGISTER_CARDS,
    CONF_URL,
    CONF_VERIFY_SSL,
    DOMAIN,
)
from tests.mock_server.server import MockBirdNet

CLIENT = "custom_components.birdnet_go.config_flow.BirdNetGoClient"


@pytest.fixture(autouse=True)
def mock_setup_entry(request: pytest.FixtureRequest) -> Iterator[AsyncMock | None]:
    """Created and reloaded entries do not run the integration's setup.

    Tests that use ``mock_config_entry`` set the integration up for real.
    """
    if "mock_config_entry" in request.fixturenames:
        yield None
        return
    with (
        patch(
            "custom_components.birdnet_go.async_setup_entry", return_value=True
        ) as setup,
        patch("custom_components.birdnet_go.async_unload_entry", return_value=True),
    ):
        yield setup


def _ssl_error() -> BirdNetGoConnectionError:
    err = BirdNetGoConnectionError("GET /api/v2/app/config: ClientSSLError")
    err.__cause__ = aiohttp.ClientConnectorCertificateError(
        MagicMock(), ssl.SSLCertVerificationError("self-signed")
    )
    return err


ERRORS: list[tuple[Exception, str]] = [
    (BirdNetGoTimeoutError("timed out"), "timeout"),
    (_ssl_error(), "ssl_error"),
    (BirdNetGoConnectionError("refused"), "cannot_connect"),
    (BirdNetGoNotFoundError("404"), "not_birdnet_go"),
    (BirdNetGoParseError("not JSON"), "not_birdnet_go"),
    (BirdNetGoRateLimitError("429", 30.0), "rate_limited"),
    (BirdNetGoResponseError("500", 500), "cannot_connect"),
    (BirdNetGoAuthError("401"), "invalid_auth"),
    (ValueError("boom"), "unknown"),
]


def _app_config(
    *, allowed: bool, security: bool = True, basic: bool = True, private: bool = False
) -> AppConfig:
    return AppConfig(
        version="20260716",
        base_path="",
        security_enabled=security,
        access_allowed=allowed,
        private_mode=private,
        basic_auth_enabled=basic,
        oauth_providers=() if basic else ("google",),
    )


async def _start(hass: HomeAssistant) -> dict[str, Any]:
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "user"
    assert result["errors"] == {}
    return result


async def _submit_url(
    hass: HomeAssistant, flow_id: str, url: str, verify_ssl: bool = True
) -> dict[str, Any]:
    return await hass.config_entries.flow.async_configure(
        flow_id, {CONF_URL: url, CONF_VERIFY_SSL: verify_ssl}
    )


# --- URL helpers --------------------------------------------------------------


@pytest.mark.parametrize(
    ("value", "url", "unique_id"),
    [
        (" Birdnet.Example ", "http://birdnet.example:8080", "birdnet.example:8080"),
        (
            "birdnet.example:9000/",
            "http://birdnet.example:9000",
            "birdnet.example:9000",
        ),
        (
            "https://BirdNet.example/birdnet/ui/",
            "https://birdnet.example/birdnet",
            "birdnet.example:443/birdnet",
        ),
        ("http://192.0.2.5:8080/ui", "http://192.0.2.5:8080", "192.0.2.5:8080"),
        ("http://birdnet.example", "http://birdnet.example", "birdnet.example:80"),
        ("[2001:db8::1]", "http://[2001:db8::1]:8080", "[2001:db8::1]:8080"),
        (
            "https://[2001:DB8::1]:8443/x/",
            "https://[2001:db8::1]:8443/x",
            "[2001:db8::1]:8443/x",
        ),
    ],
)
def test_normalize_url(value: str, url: str, unique_id: str) -> None:
    assert normalize_url(value) == url
    assert unique_id_from_url(url) == unique_id


@pytest.mark.parametrize(
    "value",
    [
        "",
        "   ",
        "ftp://birdnet.example",
        "http://",
        "http://user:pw@birdnet.example",
        "http://user@birdnet.example",
        "http://birdnet.example/?x=1",
        "http://birdnet.example/#top",
        "http://birdnet.example:99999",
        "bird net.example",
    ],
)
def test_normalize_url_rejects(value: str) -> None:
    with pytest.raises(InvalidURL):
        normalize_url(value)


# --- user step ----------------------------------------------------------------


async def test_user_open(hass: HomeAssistant, mock_birdnet: MockBirdNet) -> None:
    """An open server is added straight away, without a password step."""
    result = await _start(hass)
    result = await _submit_url(hass, result["flow_id"], mock_birdnet.url + "/ui/")

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "BirdNET-Go"
    assert result["data"] == {CONF_URL: mock_birdnet.url, CONF_VERIFY_SSL: True}
    assert result["result"].unique_id == f"127.0.0.1:{mock_birdnet.port}"
    assert result["result"].version == 2
    assert result["result"].minor_version == 1
    # No bearer token, no proxy headers, nothing but GETs (the flow logs out
    # only sessions it created).
    for request in mock_birdnet.requests:
        assert "Authorization" not in request["headers"]
        assert request["method"] == "GET"


@pytest.mark.parametrize(
    "mock_birdnet", [{"mode": "open", "base_path": "/birdnet"}], indirect=True
)
async def test_user_base_path(hass: HomeAssistant, mock_birdnet: MockBirdNet) -> None:
    result = await _start(hass)
    result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"][CONF_URL].endswith(f":{mock_birdnet.port}/birdnet")
    assert result["result"].unique_id == f"127.0.0.1:{mock_birdnet.port}/birdnet"


async def test_user_second_entry_title(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    MockConfigEntry(domain=DOMAIN, unique_id="other:8080", version=2).add_to_hass(hass)
    result = await _start(hass)
    result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "BirdNET-Go (127.0.0.1)"


async def test_user_invalid_url(hass: HomeAssistant, mock_birdnet: MockBirdNet) -> None:
    result = await _start(hass)
    result = await _submit_url(hass, result["flow_id"], "ftp://birdnet.example")

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "user"
    assert result["errors"] == {CONF_URL: "invalid_url"}

    result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)
    assert result["type"] is FlowResultType.CREATE_ENTRY


async def test_user_already_configured(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    MockConfigEntry(
        domain=DOMAIN, unique_id=f"127.0.0.1:{mock_birdnet.port}", version=2
    ).add_to_hass(hass)
    result = await _start(hass)
    # A differently written address of the same server is still a duplicate.
    result = await _submit_url(
        hass, result["flow_id"], f"HTTP://127.0.0.1:{mock_birdnet.port}/"
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "already_configured"
    assert not mock_birdnet.requests


@pytest.mark.parametrize(("error", "key"), ERRORS)
async def test_user_probe_errors(
    hass: HomeAssistant, mock_birdnet: MockBirdNet, error: Exception, key: str
) -> None:
    result = await _start(hass)
    with patch.object(BirdNetGoClient, "async_probe", side_effect=error):
        result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "user"
    # An authenticating front end answering app/config is not BirdNET-Go.
    expected = "not_birdnet_go" if key == "invalid_auth" else key
    assert result["errors"] == {"base": expected}

    result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)
    assert result["type"] is FlowResultType.CREATE_ENTRY


async def test_user_not_birdnet_go_json(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    """JSON that denies access although security is off is not BirdNET-Go."""
    result = await _start(hass)
    with patch.object(
        BirdNetGoClient,
        "async_probe",
        return_value=_app_config(allowed=False, security=False, basic=False),
    ):
        result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)

    assert result["errors"] == {"base": "not_birdnet_go"}


async def test_user_unreachable(hass: HomeAssistant, mock_birdnet: MockBirdNet) -> None:
    """A real connection failure, not a patched one."""
    url = mock_birdnet.url
    await mock_birdnet.stop()
    result = await _start(hass)
    result = await _submit_url(hass, result["flow_id"], url)

    assert result["errors"] == {"base": "cannot_connect"}


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_user_oauth_only(hass: HomeAssistant, mock_birdnet: MockBirdNet) -> None:
    result = await _start(hass)
    with patch.object(
        BirdNetGoClient,
        "async_probe",
        return_value=_app_config(allowed=False, basic=False, private=True),
    ):
        result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "oauth_only"


@pytest.mark.parametrize("mock_birdnet", ["guest"], indirect=True)
async def test_user_guest_without_basic_auth(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    """No password sign-in and not private: added as a guest straight away."""
    result = await _start(hass)
    with patch.object(
        BirdNetGoClient,
        "async_probe",
        return_value=_app_config(allowed=False, basic=False, private=False),
    ):
        result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert CONF_PASSWORD not in result["data"]


@pytest.mark.parametrize(("error", "key"), ERRORS)
async def test_user_validation_errors(
    hass: HomeAssistant, mock_birdnet: MockBirdNet, error: Exception, key: str
) -> None:
    """The probe passes but connecting or reading health fails."""
    result = await _start(hass)
    with patch.object(BirdNetGoClient, "health", side_effect=error):
        result = await _submit_url(hass, result["flow_id"], mock_birdnet.url, False)

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "user"
    assert result["errors"] == {"base": key}

    result = await _submit_url(hass, result["flow_id"], mock_birdnet.url, False)
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"][CONF_VERIFY_SSL] is False


async def test_user_validation_oauth_only(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    result = await _start(hass)
    with patch.object(
        BirdNetGoClient,
        "async_connect",
        side_effect=BirdNetGoAuthUnsupportedError("oauth"),
    ):
        result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "oauth_only"


# --- credentials step ---------------------------------------------------------


def _password_required(result: dict[str, Any]) -> bool:
    (marker,) = result["data_schema"].schema
    assert marker == CONF_PASSWORD
    return type(marker).__name__ == "Required"


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_credentials_password(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    result = await _start(hass)
    result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "credentials"
    assert result["description_placeholders"] == {"host": "127.0.0.1"}
    assert not _password_required(result)

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_PASSWORD: "wrong"}
    )
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "invalid_auth"}

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_PASSWORD: mock_birdnet.password}
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"] == {
        CONF_URL: mock_birdnet.url,
        CONF_VERIFY_SSL: True,
        CONF_PASSWORD: mock_birdnet.password,
    }
    logins = [r for r in mock_birdnet.requests if r["path"].endswith("/auth/login")]
    assert logins
    # The flow signs out of the session it opened.
    assert any(r["path"].endswith("/auth/logout") for r in mock_birdnet.requests)
    assert not mock_birdnet.state.sessions


@pytest.mark.parametrize("mock_birdnet", ["guest"], indirect=True)
async def test_credentials_guest(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    """Leaving the optional password empty gives a guest entry."""
    result = await _start(hass)
    result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)
    assert result["step_id"] == "credentials"

    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"] == {CONF_URL: mock_birdnet.url, CONF_VERIFY_SSL: True}


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_credentials_private(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    """A private server needs the password; an empty one is rejected."""
    result = await _start(hass)
    result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)
    assert result["step_id"] == "credentials"
    assert _password_required(result)

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_PASSWORD: ""}
    )
    assert result["errors"] == {"base": "invalid_auth"}

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_PASSWORD: mock_birdnet.password}
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"][CONF_PASSWORD] == mock_birdnet.password


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
@pytest.mark.parametrize(("error", "key"), ERRORS)
async def test_credentials_errors(
    hass: HomeAssistant, mock_birdnet: MockBirdNet, error: Exception, key: str
) -> None:
    result = await _start(hass)
    result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)
    with patch.object(BirdNetGoClient, "async_connect", side_effect=error):
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], {CONF_PASSWORD: mock_birdnet.password}
        )

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "credentials"
    assert result["errors"] == {"base": key}


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_credentials_oauth_only(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    result = await _start(hass)
    result = await _submit_url(hass, result["flow_id"], mock_birdnet.url)
    with patch.object(
        BirdNetGoClient,
        "async_connect",
        side_effect=BirdNetGoAuthUnsupportedError("oauth"),
    ):
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], {CONF_PASSWORD: "x"}
        )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "oauth_only"


# --- reauth -------------------------------------------------------------------


def _entry(hass: HomeAssistant, server: MockBirdNet, **data: Any) -> MockConfigEntry:
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="BirdNET-Go",
        unique_id=unique_id_from_url(server.url),
        version=2,
        minor_version=1,
        data={CONF_URL: server.url, CONF_VERIFY_SSL: True, **data},
    )
    entry.add_to_hass(hass)
    return entry


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_reauth(
    hass: HomeAssistant, mock_birdnet: MockBirdNet, mock_setup_entry: AsyncMock
) -> None:
    entry = _entry(hass, mock_birdnet, **{CONF_PASSWORD: "old"})
    result = await entry.start_reauth_flow(hass)
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "reauth_confirm"
    assert result["description_placeholders"]["host"] == "127.0.0.1"

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_PASSWORD: "wrong"}
    )
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "invalid_auth"}

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_PASSWORD: mock_birdnet.password}
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "reauth_successful"
    assert entry.data[CONF_PASSWORD] == mock_birdnet.password
    assert entry.data[CONF_URL] == mock_birdnet.url
    assert mock_setup_entry.called


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
@pytest.mark.parametrize(("error", "key"), ERRORS)
async def test_reauth_errors(
    hass: HomeAssistant, mock_birdnet: MockBirdNet, error: Exception, key: str
) -> None:
    entry = _entry(hass, mock_birdnet)
    result = await entry.start_reauth_flow(hass)
    with patch.object(BirdNetGoClient, "async_connect", side_effect=error):
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], {CONF_PASSWORD: mock_birdnet.password}
        )
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": key}


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_reauth_oauth_only(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    entry = _entry(hass, mock_birdnet)
    result = await entry.start_reauth_flow(hass)
    with patch.object(
        BirdNetGoClient,
        "async_connect",
        side_effect=BirdNetGoAuthUnsupportedError("oauth"),
    ):
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], {CONF_PASSWORD: "x"}
        )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "oauth_only"


# --- reconfigure --------------------------------------------------------------


async def _reconfigure(
    hass: HomeAssistant, entry: MockConfigEntry, **user_input: Any
) -> dict[str, Any]:
    result = await entry.start_reconfigure_flow(hass)
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "reconfigure"
    return await hass.config_entries.flow.async_configure(result["flow_id"], user_input)


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_reconfigure_prefills(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    entry = _entry(hass, mock_birdnet, **{CONF_PASSWORD: mock_birdnet.password})
    result = await entry.start_reconfigure_flow(hass)
    suggested = {
        str(key): key.description["suggested_value"]
        for key in result["data_schema"].schema
        if key.description
    }
    # The stored password is never sent to the browser.
    assert suggested == {CONF_URL: mock_birdnet.url, CONF_VERIFY_SSL: True}
    assert "remove_password" in result["data_schema"].schema


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_reconfigure_blank_password_keeps_the_stored_one(
    hass: HomeAssistant, mock_birdnet: MockBirdNet, mock_setup_entry: AsyncMock
) -> None:
    entry = _entry(
        hass,
        mock_birdnet,
        **{CONF_PASSWORD: mock_birdnet.password, CONF_VERIFY_SSL: False},
    )
    result = await _reconfigure(
        hass, entry, **{CONF_URL: mock_birdnet.url, CONF_VERIFY_SSL: True}
    )
    assert result["reason"] == "reconfigure_successful"
    assert entry.data[CONF_PASSWORD] == mock_birdnet.password
    assert entry.data[CONF_VERIFY_SSL] is True


@pytest.mark.parametrize(
    ("old", "old_verify", "new", "new_verify", "allowed"),
    [
        (
            "http://birdnet.example:8080",
            True,
            "http://birdnet.example:8080",
            True,
            True,
        ),
        (
            "http://birdnet.example:8080",
            True,
            "http://BIRDNET.example:8080/x",
            True,
            True,
        ),
        (
            "http://birdnet.example:8080",
            False,
            "http://birdnet.example:8080",
            True,
            True,
        ),
        ("https://birdnet.example", True, "https://birdnet.example:443", True, True),
        ("https://birdnet.example", True, "http://birdnet.example:443", True, False),
        ("https://birdnet.example", True, "https://birdnet.example", False, False),
        (
            "http://birdnet.example:8080",
            True,
            "http://birdnet.example:8081",
            True,
            False,
        ),
        ("http://birdnet.example:8080", True, "http://192.0.2.9:8080", True, False),
    ],
)
def test_may_reuse_password(
    old: str, old_verify: bool, new: str, new_verify: bool, allowed: bool
) -> None:
    assert may_reuse_password(old, old_verify, new, new_verify) is allowed


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_reconfigure_stored_password_does_not_follow_a_new_host(
    hass: HomeAssistant, mock_birdnet: MockBirdNet, mock_setup_entry: AsyncMock
) -> None:
    """Pointing the entry elsewhere requires the password to be typed again."""
    entry = _entry(hass, mock_birdnet, **{CONF_PASSWORD: mock_birdnet.password})
    hass.config_entries.async_update_entry(
        entry,
        unique_id="192.0.2.1:8080",
        data={**entry.data, CONF_URL: "http://192.0.2.1:8080"},
    )
    before = len(mock_birdnet.requests)
    result = await _reconfigure(hass, entry, **{CONF_URL: mock_birdnet.url})
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {CONF_PASSWORD: "password_required"}
    # Nothing was sent to the new address.
    assert len(mock_birdnet.requests) == before
    assert entry.data[CONF_URL] == "http://192.0.2.1:8080"

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {CONF_URL: mock_birdnet.url, CONF_PASSWORD: mock_birdnet.password},
    )
    assert result["reason"] == "reconfigure_successful"
    assert entry.data[CONF_URL] == mock_birdnet.url


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_reconfigure_turning_off_verification_requires_the_password(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    entry = _entry(hass, mock_birdnet, **{CONF_PASSWORD: mock_birdnet.password})
    result = await _reconfigure(
        hass, entry, **{CONF_URL: mock_birdnet.url, CONF_VERIFY_SSL: False}
    )
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {CONF_PASSWORD: "password_required"}
    assert entry.data[CONF_VERIFY_SSL] is True


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_reconfigure_new_address(
    hass: HomeAssistant, mock_birdnet: MockBirdNet, mock_setup_entry: AsyncMock
) -> None:
    """A new address updates the data and the unique id."""
    entry = _entry(hass, mock_birdnet)
    hass.config_entries.async_update_entry(
        entry,
        unique_id="192.0.2.1:8080",
        data={CONF_URL: "http://192.0.2.1:8080", CONF_VERIFY_SSL: True},
    )
    url = mock_birdnet.url
    result = await _reconfigure(
        hass,
        entry,
        **{CONF_URL: url + "/", CONF_VERIFY_SSL: False, CONF_PASSWORD: "birdnet"},
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "reconfigure_successful"
    assert entry.data == {
        CONF_URL: url,
        CONF_VERIFY_SSL: False,
        CONF_PASSWORD: "birdnet",
    }
    assert entry.unique_id == f"127.0.0.1:{mock_birdnet.port}"
    assert mock_setup_entry.called


@pytest.mark.parametrize("mock_birdnet", ["open"], indirect=True)
async def test_reconfigure_clears_password(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    entry = _entry(hass, mock_birdnet, **{CONF_PASSWORD: "unused"})
    result = await _reconfigure(
        hass, entry, **{CONF_URL: mock_birdnet.url, "remove_password": True}
    )

    assert result["reason"] == "reconfigure_successful"
    assert entry.data == {CONF_URL: mock_birdnet.url, CONF_VERIFY_SSL: True}


async def test_reconfigure_invalid_url(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    entry = _entry(hass, mock_birdnet)
    result = await _reconfigure(hass, entry, **{CONF_URL: "http://a/?q"})

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {CONF_URL: "invalid_url"}
    suggested = {
        str(key): key.description["suggested_value"]
        for key in result["data_schema"].schema
        if key.description
    }
    assert suggested[CONF_URL] == "http://a/?q"


async def test_reconfigure_duplicate(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    entry = _entry(hass, mock_birdnet)
    MockConfigEntry(
        domain=DOMAIN, unique_id="birdnet.example:8080", version=2
    ).add_to_hass(hass)
    result = await _reconfigure(hass, entry, **{CONF_URL: "birdnet.example"})

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "already_configured"
    assert entry.data[CONF_URL] == mock_birdnet.url


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_reconfigure_needs_password(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    entry = _entry(hass, mock_birdnet, **{CONF_PASSWORD: mock_birdnet.password})
    result = await _reconfigure(
        hass, entry, **{CONF_URL: mock_birdnet.url, "remove_password": True}
    )

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "invalid_auth"}
    assert entry.data[CONF_PASSWORD] == mock_birdnet.password


@pytest.mark.parametrize(("error", "key"), ERRORS)
async def test_reconfigure_errors(
    hass: HomeAssistant, mock_birdnet: MockBirdNet, error: Exception, key: str
) -> None:
    entry = _entry(hass, mock_birdnet)
    with patch.object(BirdNetGoClient, "health", side_effect=error):
        result = await _reconfigure(hass, entry, **{CONF_URL: mock_birdnet.url})
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": key}


async def test_reconfigure_oauth_only(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    entry = _entry(hass, mock_birdnet)
    with patch.object(
        BirdNetGoClient,
        "async_connect",
        side_effect=BirdNetGoAuthUnsupportedError("oauth"),
    ):
        result = await _reconfigure(
            hass, entry, **{CONF_URL: mock_birdnet.url, CONF_PASSWORD: "x"}
        )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "oauth_only"


# --- options ------------------------------------------------------------------


def _options_entry(hass: HomeAssistant, **options: Any) -> MockConfigEntry:
    entry = MockConfigEntry(
        domain=DOMAIN,
        unique_id="birdnet.example:8080",
        version=2,
        data={CONF_URL: "http://birdnet.example:8080", CONF_VERIFY_SSL: True},
        options=options,
    )
    entry.add_to_hass(hass)
    return entry


async def _setup(
    hass: HomeAssistant, entry: MockConfigEntry, **options: Any
) -> MockConfigEntry:
    """Set the integration up for real against the mock."""
    entry.add_to_hass(hass)
    hass.config_entries.async_update_entry(entry, options=options)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


def _defaults(result: dict[str, Any]) -> dict[str, Any]:
    return {str(key): key.default() for key in result["data_schema"].schema}


async def test_options_defaults_not_loaded(hass: HomeAssistant) -> None:
    """Without a running entry there is no source list; defaults apply."""
    entry = _options_entry(hass)
    result = await hass.config_entries.options.async_init(entry.entry_id)

    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "init"
    assert _defaults(result) == {
        CONF_MIN_CONFIDENCE: 0,
        CONF_AUDIO_LEVEL_INTERVAL: 10,
        CONF_REGISTER_CARDS: True,
    }

    result = await hass.config_entries.options.async_configure(
        result["flow_id"],
        {
            CONF_MIN_CONFIDENCE: 75,
            CONF_AUDIO_LEVEL_INTERVAL: 0,
            CONF_REGISTER_CARDS: False,
        },
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.options == {
        CONF_EXCLUDED_SOURCES: [],
        CONF_MIN_CONFIDENCE: 0.75,
        CONF_AUDIO_LEVEL_INTERVAL: 0,
        CONF_REGISTER_CARDS: False,
    }


async def test_options_out_of_range(hass: HomeAssistant) -> None:
    entry = _options_entry(hass)
    result = await hass.config_entries.options.async_init(entry.entry_id)
    with pytest.raises(InvalidData):
        await hass.config_entries.options.async_configure(
            result["flow_id"],
            {
                CONF_MIN_CONFIDENCE: 50,
                CONF_AUDIO_LEVEL_INTERVAL: 301,
                CONF_REGISTER_CARDS: True,
            },
        )


async def test_options_sources(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry
) -> None:
    """The form lists sources to monitor; the option stores the excluded ones."""
    entry = await _setup(
        hass,
        mock_config_entry,
        **{
            CONF_EXCLUDED_SOURCES: ["deck", "gone"],
            CONF_MIN_CONFIDENCE: 0.7,
            CONF_AUDIO_LEVEL_INTERVAL: 30,
            CONF_REGISTER_CARDS: False,
        },
    )
    assert entry.state is ConfigEntryState.LOADED
    result = await hass.config_entries.options.async_init(entry.entry_id)

    defaults = _defaults(result)
    assert sorted(defaults[CONF_EXCLUDED_SOURCES]) == ["front_yard", "guest_gate"]
    assert defaults[CONF_MIN_CONFIDENCE] == 70
    assert defaults[CONF_AUDIO_LEVEL_INTERVAL] == 30
    assert defaults[CONF_REGISTER_CARDS] is False
    selector = next(
        value
        for key, value in result["data_schema"].schema.items()
        if key == CONF_EXCLUDED_SOURCES
    )
    labels = [option["label"] for option in selector.config["options"]]
    assert labels == ["Deck", "Front Yard", "Guest Gate"]
    assert selector.config["multiple"] is True

    result = await hass.config_entries.options.async_configure(
        result["flow_id"],
        {
            CONF_EXCLUDED_SOURCES: ["deck", "guest_gate"],
            CONF_MIN_CONFIDENCE: 70,
            CONF_AUDIO_LEVEL_INTERVAL: 30,
            CONF_REGISTER_CARDS: True,
        },
    )
    await hass.async_block_till_done()
    assert result["type"] is FlowResultType.CREATE_ENTRY
    # "gone" is not known right now, so it stays excluded.
    assert entry.options[CONF_EXCLUDED_SOURCES] == ["gone", "front_yard"]
    assert entry.options[CONF_MIN_CONFIDENCE] == 0.7
    assert entry.options[CONF_REGISTER_CARDS] is True
    # The options change reloads the entry with the new exclusions.
    assert entry.state is ConfigEntryState.LOADED
    assert entry.runtime_data.sources.excluded == {"gone", "front_yard"}
    assert await hass.config_entries.async_unload(entry.entry_id)


async def _assert_sources_hidden(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    result = await hass.config_entries.options.async_init(entry.entry_id)
    assert CONF_EXCLUDED_SOURCES not in _defaults(result)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"],
        {
            CONF_MIN_CONFIDENCE: 0,
            CONF_AUDIO_LEVEL_INTERVAL: 10,
            CONF_REGISTER_CARDS: True,
        },
    )
    await hass.async_block_till_done()
    assert entry.options[CONF_EXCLUDED_SOURCES] == ["deck"]


@pytest.mark.parametrize("mock_birdnet", ["guest"], indirect=True)
async def test_options_sources_hidden_guest(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry
) -> None:
    entry = await _setup(hass, mock_config_entry, **{CONF_EXCLUDED_SOURCES: ["deck"]})
    assert entry.runtime_data.sources.guest
    await _assert_sources_hidden(hass, entry)
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_options_sources_hidden_when_none_known(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry
) -> None:
    entry = await _setup(hass, mock_config_entry, **{CONF_EXCLUDED_SOURCES: ["deck"]})
    registry = entry.runtime_data.sources
    for key in registry.keys:
        registry.async_remove(key, remove_device=False)
    await _assert_sources_hidden(hass, entry)
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_options_sources_hidden_not_loaded(hass: HomeAssistant) -> None:
    entry = _options_entry(hass, **{CONF_EXCLUDED_SOURCES: ["deck"]})
    await _assert_sources_hidden(hass, entry)
