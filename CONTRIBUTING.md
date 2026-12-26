# Contributing to BirdNET-Go for Home Assistant

Thanks for helping out. This project is a HACS custom integration for
[BirdNET-Go](https://github.com/tphakala/birdnet-go), plus (from v1.0) a set of
bundled Lovelace cards. Bugs in the BirdNET-Go server itself belong in the
[upstream repository](https://github.com/tphakala/birdnet-go/issues).

## Development setup

Requirements: Python 3.12+, Git. Node 20+ is needed once the `frontend/` cards land.

```bash
git clone https://github.com/whitesidest/birdnet-go-ha.git
cd birdnet-go-ha
python3 -m venv .venv
source .venv/bin/activate
pip install pytest pytest-asyncio pytest-homeassistant-custom-component ruff
```

`.venv/` is git-ignored. The virtualenv must contain the Home Assistant test
harness, because the tests import Home Assistant directly.

### Running the tests

```bash
pytest -q
```

Test fixtures live in `tests/fixtures/`. They use `192.0.2.0/24` addresses and
`birdnet.example` hostnames. Do not commit captured payloads that contain real
hosts, IPs, coordinates, tokens or microphone names. See
`tests/fixtures/README.md` for how to capture and redact new ones.

### Linting

```bash
ruff check .
ruff format --check .
```

Run `ruff format .` to fix formatting. CI runs the same checks.

### Frontend (`frontend/`)

The Lovelace cards are written in TypeScript with Lit and built with Vite. Once
`frontend/` is present:

```bash
cd frontend
npm ci
npm run build   # writes the bundle into custom_components/birdnet_go/www/
npm test
```

Build output is not committed. Release zips include the built bundle.

## Architecture

Read these before making structural changes:

- `docs/architecture.md`: layering, the `api/` package boundary, coordinator design
- `docs/api-contract.md`: the BirdNET-Go endpoints the integration depends on

If your change alters either, update the document in the same PR.

## Branches and pull requests

- Branch from the latest `main`. Use a descriptive prefix:
  - `feat/<slug>` for new functionality
  - `fix/<slug>` for bug fixes
  - `docs/<slug>` for documentation only
  - `refresh/<issue-key>-<slug>` for work tracked under the v1.0 refresh plan
- Keep PRs focused. One logical change per PR is easier to review than several.
- Use the PR template. Link the issue with `Closes #<n>`.
- Commit messages: a short imperative subject line (under ~72 characters), then
  a body that explains *why* when it is not obvious.
- Add a line under **Unreleased** in `CHANGELOG.md` for anything user-visible.
- Breaking changes must say so in the PR description and in the changelog, with
  the migration steps.
- `main` is protected in spirit: open a PR even for small changes. Maintainers
  merge after review and green checks.

## Code style

- Python: `ruff` defines the style. Type hints on new public functions.
- Keep the `api/` package free of Home Assistant imports so it can be tested alone.
- Do not add a dependency without a reason in the PR description. The integration
  currently has no runtime `requirements`.

## Reporting bugs and security issues

- Bugs and feature ideas: use the issue templates. Include your Home Assistant,
  integration and BirdNET-Go versions.
- Security problems (credentials, anything that exposes a LAN service): please
  do not open a public issue. Contact the maintainer privately through GitHub.

## License

By contributing you agree that your contributions are licensed under the
[MIT License](LICENSE).

## Development

You do not need a real BirdNET-Go server. `tests/mock_server/` is a mock that
serves the endpoints in `docs/api-contract.md` from the captured fixtures.

### Home Assistant against the mock

```bash
python3.13 -m venv .venv313
.venv313/bin/pip install -r requirements_test.txt
scripts/develop
```

This starts the mock on port 8080 and Home Assistant on
<http://localhost:8123>, using `./config` (git-ignored) with
`custom_components/` linked in. The first start takes a few minutes while Home
Assistant installs its frontend. Create a user, then add the BirdNET-Go
integration with host `127.0.0.1` and port `8080`.

`MODE`, `MOCK_PORT`, `VENV` and `CONFIG` override the defaults, and extra
arguments go to the mock: `MODE=password scripts/develop --interval 3`.

### The mock on its own

```bash
python -m tests.mock_server --port 8080 --mode password
```

| Mode | Server setup |
|---|---|
| `open` | No security; everything is readable |
| `password` | Security on; sign in for the protected endpoints |
| `guest` | Same server setup as `password`, used without signing in: source names are stripped |
| `private` | Without a session, everything except `app/config`, login and callback is `401` |

The default login is `birdnet-client` / `birdnet`. It emits a synthetic
detection every 10 seconds (`--interval`), audio levels twice a second
(`--audio-interval`) and now and then a new species (`--new-species-every`).
`--base-path /birdnet` serves it under a prefix. See `--help` for the rest.

A control API drives it by hand. It is unauthenticated, so keep the mock bound
to localhost (the default).

```bash
curl -X POST localhost:8080/_mock/emit -d '{"source": "Deck", "species": "House Finch"}'
curl -X POST localhost:8080/_mock/emit -d '{"new_species": true}'
curl -X POST localhost:8080/_mock/levels -d '{"Deck": 100}'
curl -X POST localhost:8080/_mock/mode -d '{"mode": "private"}'
curl -X POST localhost:8080/_mock/expire_sessions
curl -X POST localhost:8080/_mock/disconnect
curl localhost:8080/_mock/state
```

### The mock in tests

The `mock_birdnet` fixture is a running server with `.url`, `.emit()`,
`.emit_levels()`, `.set_mode()`, `.expire_sessions()`, `.disconnect_streams()`,
`.wait_for_clients()` and `.requests`. It is in `open` mode and emits nothing on
its own unless parametrised:

```python
@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_login(mock_birdnet): ...
```
