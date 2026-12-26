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
