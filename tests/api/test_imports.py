"""``api/`` stays free of Home Assistant (architecture.md §2.1)."""

from __future__ import annotations

import ast
from pathlib import Path
import subprocess
import sys
import textwrap

import custom_components.birdnet_go.api as api

ROOT = Path(__file__).parent.parent.parent
API_DIR = ROOT / "custom_components" / "birdnet_go" / "api"
ALLOWED_THIRD_PARTY = {"aiohttp", "yarl"}


def test_imports_without_homeassistant() -> None:
    """Import the package in a fresh interpreter where ``homeassistant`` cannot load.

    The parent packages are stubbed so their ``__init__`` (which does import
    Home Assistant) is not run.
    """
    script = textwrap.dedent(
        f"""
        import importlib.abc, sys, types

        class Block(importlib.abc.MetaPathFinder):
            def find_spec(self, name, path=None, target=None):
                if name == "homeassistant" or name.startswith("homeassistant."):
                    raise ImportError("blocked: " + name)
                return None

        sys.meta_path.insert(0, Block())
        root = {str(ROOT)!r}
        for name, path in (
            ("custom_components", root + "/custom_components"),
            ("custom_components.birdnet_go", root + "/custom_components/birdnet_go"),
        ):
            module = types.ModuleType(name)
            module.__path__ = [path]
            sys.modules[name] = module

        import custom_components.birdnet_go.api as api
        assert api.BirdNetGoClient and api.parse_sse and api.Detection
        assert not [m for m in sys.modules if m.startswith("homeassistant")]
        print("ok")
        """
    )
    result = subprocess.run(
        [sys.executable, "-c", script],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "ok"


def test_only_stdlib_aiohttp_and_yarl_are_imported() -> None:
    for path in API_DIR.glob("*.py"):
        tree = ast.parse(path.read_text(), str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom):
                if node.level:  # relative: must stay inside api/
                    assert node.level == 1, f"{path.name} imports outside api/"
                    continue
                names = [node.module or ""]
            else:
                continue
            for name in names:
                top = name.partition(".")[0]
                assert top in sys.stdlib_module_names or top in ALLOWED_THIRD_PARTY, (
                    f"{path.name} imports {name}"
                )


def test_legacy_names_stay_importable() -> None:
    """Until B2 and B3 land (§19.3)."""
    from custom_components.birdnet_go.api import (
        BirdNetApiError,
        BirdNetAuthError,
        BirdNetClient,
    )

    assert issubclass(BirdNetAuthError, BirdNetApiError)
    assert BirdNetClient.__name__ == "BirdNetClient"


def test_public_names_are_exported() -> None:
    for name in api.__all__:
        assert hasattr(api, name), name
