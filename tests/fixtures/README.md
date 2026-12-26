# Fixtures

The only fixtures are the captures under `v2/`.

**Redacted for publication:** see "Redaction" below.

## `v2/`: API contract capture

A fuller capture of every endpoint the v1.0 integration uses, produced by
`scripts/capture.py` against build `20260716`. What each payload means, and
which behaviours could and could not be observed, is written up in
`docs/api-contract.md`.

| Path | Contents |
|---|---|
| `v2/manifest.json` | server version, capture date, and per request: method, path, status, content type, size, whether the list was truncated |
| `v2/guest/` | requests from a fresh client with no cookies |
| `v2/auth/` | the same requests after signing in (login + callback) |
| `v2/auth_flow/` | login (ok, bad password, missing password), callback cookie metadata, CSRF probe, logout |

`guest/` and `auth/` hold the same shapes: the reference server is reached
through its subnet bypass, so anonymous requests were treated as authenticated.
They are **not** examples of guest-mode stripping. Media endpoints are recorded
by status and content type only. SSE files are lists of parsed events
(`event`, `data`, ...). `guest/sse_detections.json` comes from an earlier
30-second run on the same day because the final run saw no detection.

### Redaction (applied by the script)

- Server hostname → `birdnet.example`; private/loopback IPv4 → `192.0.2.x`
  (consistent mapping).
- `latitude`/`longitude` → `0`; sunrise/sunset/civil dawn/dusk minutes →
  fixed values (they would locate the station).
- CSRF tokens, auth codes, cookie values, URL credentials, the Sentry DSN and
  system id, and the machine hostname → `REDACTED`. The password is replaced
  wherever it appears.
- `settings/realtime` keeps only its `rtsp` block (the rest holds MQTT and
  BirdWeather secrets). Lists longer than 8 items are truncated.

### Regenerating

The address and password are read from the environment only:

    BIRDNET_URL=http://birdnet.local:8080 BIRDNET_PASSWORD=... \
        python scripts/capture.py --sse-seconds 45

Without `BIRDNET_PASSWORD` only `guest/` is captured. Review the diff for
anything identifying (station names, addresses) before committing.
