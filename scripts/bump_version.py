"""Set the next version before tagging a release.

    python scripts/bump_version.py 1.0.0b2

Sets ``version`` in manifest.json and files what is under ``[Unreleased]`` in
CHANGELOG.md under the new version. Review the diff, merge it, then tag that
commit ``v<version>``; the Release workflow does the rest.
"""

from __future__ import annotations

import datetime
from pathlib import Path
import re
import sys

from release import INTEGRATION, ROOT, VERSION, ReleaseError, manifest_version


def bump(root: Path, version: str, date: str) -> None:
    """Rewrite the manifest version and add the changelog heading and links."""
    if not VERSION.fullmatch(version):
        raise ReleaseError(f"{version!r} is not X.Y.Z, X.Y.ZbN or X.Y.ZrcN")
    previous = manifest_version(root)
    changelog = root / "CHANGELOG.md"
    text = changelog.read_text()
    if version == previous or f"## [{version}]" in text:
        raise ReleaseError(f"{version} has already been used")

    heading = "## [Unreleased]\n"
    link = re.search(r"^\[Unreleased\]: (\S+)/compare/\S+$", text, re.MULTILINE)
    if heading not in text or not link:
        raise ReleaseError("CHANGELOG.md has no [Unreleased] section or link")
    repo = link[1]
    text = text.replace(
        link[0],
        f"[Unreleased]: {repo}/compare/v{version}...HEAD\n"
        f"[{version}]: {repo}/compare/v{previous}...v{version}",
    ).replace(heading, f"{heading}\n## [{version}] - {date}\n", 1)
    changelog.write_text(text)

    manifest = root / INTEGRATION / "manifest.json"
    manifest.write_text(
        re.sub(r'("version": ")[^"]*(")', rf"\g<1>{version}\g<2>", manifest.read_text())
    )


def main() -> int:
    """Bump to the version given on the command line."""
    if len(sys.argv) != 2:
        print("usage: bump_version.py X.Y.Z[bN|rcN]", file=sys.stderr)
        return 2
    try:
        bump(ROOT, sys.argv[1], datetime.date.today().isoformat())
    except ReleaseError as err:
        print(f"error: {err}", file=sys.stderr)
        return 1
    print(f"Set {sys.argv[1]}. Check CHANGELOG.md before tagging.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
