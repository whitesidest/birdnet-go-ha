# Troubleshooting

## Cards

**"Custom element doesn't exist: birdnet-go-..."**

- Reload the browser (or restart the companion app) after installing or
  updating.
- Check that **Register the dashboard cards** is on in the integration's
  options.
- Look in the log for "card bundle was not found": you installed from source
  instead of the release zip. Reinstall from a release.

### Cards do not load on Cast

Home Assistant Cast may not load the automatically registered cards. Add the
bundle as a dashboard resource instead:

1. Enable **Advanced mode** in your user profile if Resources is not shown.
2. **Settings → Dashboards → ⋮ → Resources → Add resource**.
3. URL `/birdnet_go/static/birdnet-go-cards.js?v=1.0.0b1`, type
   **JavaScript module**.

The file is safe to load twice, so you can leave automatic registration on. It
is cached, so change the `?v=` value after each upgrade.

## Connecting

| Error | Check |
|---|---|
| Could not connect / did not answer in time | Address, port, and that Home Assistant can reach the server |
| Certificate could not be verified | The address, or turn off verification for a self-signed certificate |
| Does not look like BirdNET-Go | The base path |
| Password was rejected | It is the BirdNET-Go web interface password |
| Limiting sign-in attempts | Wait a minute and retry |
| Only OAuth sign-in (`oauth_only`) | Enable password sign-in in BirdNET-Go |

If the server worked without a password and now does not, Home Assistant may
have moved outside the server's allowed subnet; enter the password when asked,
or use **Reconfigure**.

## Repair notices

| Notice | Meaning |
|---|---|
| Limited guest access | No password, so no per-source data. Reconfigure with the password, or ignore it if intended. |
| Unsupported BirdNET-Go version | The server is older than build 20260716. Update it. |
| Cannot sign in | The server only offers an external sign-in provider. Enable password sign-in, then reload the integration. |

## Missing data

- **No source devices:** guest mode, or the source is deselected in the options.
- **Sound level unavailable:** the audio-level stream is down, or the interval is
  `0` (then the entities are not created).
- **No photo or spectrogram:** BirdNET-Go may still be generating it; the image
  entity keeps the previous one. The spectrogram entities are disabled by
  default.
- **No live updates:** check `binary_sensor.birdnet_go_detection_stream`. A
  reverse proxy in front of BirdNET-Go must not buffer event streams.
- **Old `unknown` sensors:** turn off BirdNET-Go's MQTT discovery.

## Diagnostics and logs

Download diagnostics from **Settings → Devices & services → BirdNET-Go → ⋮ →
Download diagnostics**. Passwords, addresses, source names and detections are
removed; still, glance through before posting it.

For debug logs, use **Enable debug logging** on the same menu, or:

```yaml
logger:
  logs:
    custom_components.birdnet_go: debug
```

Then open an [issue](https://github.com/whitesidest/birdnet-go-ha/issues) with
the diagnostics and relevant log lines.
