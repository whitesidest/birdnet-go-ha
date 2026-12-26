"""Release checks and packaging, used by .github/workflows/release.yml.

    python scripts/release.py check v1.0.0b1     # tag, manifest and changelog agree
    python scripts/release.py notes v1.0.0b1     # that version's CHANGELOG section
    python scripts/release.py zip birdnet_go.zip # HACS zip_release archive

Standard library only, so it runs on a bare runner.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys
import zipfile

ROOT = Path(__file__).resolve().parent.parent
INTEGRATION = Path("custom_components/birdnet_go")
BUNDLE = "www/birdnet-go-cards.js"
REQUIRED = ("manifest.json", "__init__.py", BUNDLE)
# PEP 440, restricted to the forms we release: 1.2.3, 1.2.3b1, 1.2.3rc1.
VERSION = re.compile(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)((b|rc)[1-9]\d*)?")


class ReleaseError(Exception):
    """The release must not go ahead."""


def manifest_version(root: Path) -> str:
    """Return the version in the integration manifest."""
    return str(
        json.loads((root / INTEGRATION / "manifest.json").read_text())["version"]
    )


def version_from_tag(tag: str) -> str:
    """Turn ``v1.0.0b1`` into ``1.0.0b1``, rejecting any other shape."""
    if not tag.startswith("v") or not VERSION.fullmatch(tag[1:]):
        raise ReleaseError(f"Tag {tag!r} is not vX.Y.Z, vX.Y.ZbN or vX.Y.ZrcN")
    return tag[1:]


def changelog_section(text: str, version: str) -> str:
    """Return the body of the ``## [version]`` section."""
    heading = re.search(rf"^## \[{re.escape(version)}\].*$", text, re.MULTILINE)
    if not heading:
        raise ReleaseError(f"CHANGELOG.md has no '## [{version}]' section")
    rest = text[heading.end() :]
    # Ends at the next version heading or at the link references.
    end = re.search(r"^(## |\[[^\]]+\]: )", rest, re.MULTILINE)
    body = rest[: end.start() if end else None].strip()
    if not body:
        raise ReleaseError(f"The CHANGELOG.md section for {version} is empty")
    return body


def check(root: Path, tag: str) -> str:
    """Verify the tag against the manifest and changelog; return the version."""
    version = version_from_tag(tag)
    if (found := manifest_version(root)) != version:
        raise ReleaseError(f"Tag {tag} does not match manifest.json version {found}")
    changelog_section((root / "CHANGELOG.md").read_text(), version)
    return version


def build_zip(root: Path, output: Path) -> list[str]:
    """Zip the integration's contents, with its files at the archive root."""
    source = root / INTEGRATION
    for name in REQUIRED:
        path = source / name
        if not path.is_file() or not path.stat().st_size:
            raise ReleaseError(f"{INTEGRATION / name} is missing or empty")
    names = []
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(source.rglob("*")):
            relative = path.relative_to(source)
            if (
                not path.is_file()
                or "__pycache__" in relative.parts
                or path.suffix == ".pyc"
            ):
                continue
            archive.write(path, relative.as_posix())
            names.append(relative.as_posix())
    return names


def main(argv: list[str] | None = None) -> int:
    """Run one subcommand."""
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("check").add_argument("tag")
    commands.add_parser("notes").add_argument("tag")
    commands.add_parser("zip").add_argument("output", type=Path)
    args = parser.parse_args(argv)
    try:
        if args.command == "check":
            version = check(ROOT, args.tag)
            print(f"version={version}")
            prerelease = VERSION.fullmatch(version).group(4)  # type: ignore[union-attr]
            print(f"prerelease={'true' if prerelease else 'false'}")
        elif args.command == "notes":
            text = (ROOT / "CHANGELOG.md").read_text()
            print(changelog_section(text, version_from_tag(args.tag)))
        else:
            print("\n".join(build_zip(ROOT, args.output)))
    except ReleaseError as err:
        print(f"error: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
