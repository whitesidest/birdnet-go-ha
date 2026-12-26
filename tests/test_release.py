"""Tests for the release scripts (scripts/release.py, scripts/bump_version.py)."""

from __future__ import annotations

import importlib
import json
from pathlib import Path
import sys
from types import ModuleType
import zipfile

import pytest

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture
def scripts(monkeypatch: pytest.MonkeyPatch) -> tuple[ModuleType, ModuleType]:
    """Import the two scripts the way running them would."""
    monkeypatch.syspath_prepend(str(ROOT / "scripts"))
    for name in ("release", "bump_version"):
        monkeypatch.delitem(sys.modules, name, raising=False)
    return importlib.import_module("release"), importlib.import_module("bump_version")


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    """A minimal repository at version 1.0.0b1, with a built bundle."""
    integration = tmp_path / "custom_components/birdnet_go"
    (integration / "www").mkdir(parents=True)
    (integration / "__pycache__").mkdir()
    (integration / "__pycache__/x.pyc").write_bytes(b"x")
    (integration / "__init__.py").write_text("pass\n")
    (integration / "www/birdnet-go-cards.js").write_text("export {};\n")
    (integration / "manifest.json").write_text(
        '{\n  "domain": "birdnet_go",\n  "version": "1.0.0b1"\n}\n'
    )
    (tmp_path / "CHANGELOG.md").write_text(
        "# Changelog\n\n## [Unreleased]\n\n## [1.0.0b1] - 2026-01-01\n\n- First beta.\n\n"
        "## [0.2.0] - 2025-01-01\n\n- Old.\n\n"
        "[Unreleased]: https://example.com/r/compare/v1.0.0b1...HEAD\n"
    )
    return tmp_path


def test_check(scripts: tuple[ModuleType, ModuleType], repo: Path) -> None:
    release, _ = scripts
    assert release.check(repo, "v1.0.0b1") == "1.0.0b1"


@pytest.mark.parametrize(
    "tag", ["v1.0.0", "v1.0.0b2", "1.0.0b1", "v1.0.0-beta.1", "v1.0"]
)
def test_check_rejects(
    scripts: tuple[ModuleType, ModuleType], repo: Path, tag: str
) -> None:
    release, _ = scripts
    with pytest.raises(release.ReleaseError):
        release.check(repo, tag)


def test_changelog_section(scripts: tuple[ModuleType, ModuleType], repo: Path) -> None:
    release, _ = scripts
    text = (repo / "CHANGELOG.md").read_text()
    assert release.changelog_section(text, "1.0.0b1") == "- First beta."
    assert release.changelog_section(text, "0.2.0") == "- Old."
    with pytest.raises(release.ReleaseError):
        release.changelog_section(text, "9.9.9")


def test_zip(
    scripts: tuple[ModuleType, ModuleType], repo: Path, tmp_path: Path
) -> None:
    release, _ = scripts
    output = tmp_path / "out.zip"
    release.build_zip(repo, output)
    with zipfile.ZipFile(output) as archive:
        assert sorted(archive.namelist()) == [
            "__init__.py",
            "manifest.json",
            "www/birdnet-go-cards.js",
        ]


def test_zip_needs_bundle(
    scripts: tuple[ModuleType, ModuleType], repo: Path, tmp_path: Path
) -> None:
    release, _ = scripts
    (repo / "custom_components/birdnet_go/www/birdnet-go-cards.js").unlink()
    with pytest.raises(release.ReleaseError):
        release.build_zip(repo, tmp_path / "out.zip")


def test_bump(scripts: tuple[ModuleType, ModuleType], repo: Path) -> None:
    release, bump_version = scripts
    changelog = repo / "CHANGELOG.md"
    changelog.write_text(
        changelog.read_text().replace(
            "## [Unreleased]\n", "## [Unreleased]\n\n- Next.\n"
        )
    )
    bump_version.bump(repo, "1.0.0", "2026-02-02")
    assert release.check(repo, "v1.0.0") == "1.0.0"
    text = changelog.read_text()
    assert release.changelog_section(text, "1.0.0") == "- Next."
    assert "[1.0.0]: https://example.com/r/compare/v1.0.0b1...v1.0.0" in text
    with pytest.raises(release.ReleaseError):
        bump_version.bump(repo, "1.0.0", "2026-02-02")


def test_repository_is_releasable(scripts: tuple[ModuleType, ModuleType]) -> None:
    """The committed manifest and changelog agree, so tagging them will work."""
    release, _ = scripts
    version = release.manifest_version(ROOT)
    assert release.check(ROOT, f"v{version}") == version
    hacs = json.loads((ROOT / "hacs.json").read_text())
    assert hacs["zip_release"] is True
    assert hacs["filename"] == "birdnet_go.zip"
