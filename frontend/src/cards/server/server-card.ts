/**
 * `birdnet-go-server-card`: whether BirdNET-Go is well (architecture.md
 * §16.6, §18.6).
 *
 * The status line leads. An offline server and a dropped live stream differ
 * in icon, words and content: offline removes everything that would be out
 * of date, a dropped stream keeps it and names the stream. Unlike other
 * cards, this one draws its own offline state instead of dimming.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import "../../components/bn-meter";
import "../../components/bn-status";
import { icon, mdiAlert } from "../../util/icons";
import type { ServerCardConfig, ServerStatus, Snapshot } from "../../types/contract";
import type { LovelaceCardEditor, LovelaceGridOptions } from "../../types/ha";
import { formatGigabytes, numberLocale } from "../../util/format";
import { RelativeTimeController, formatDateTime, formatRelative } from "../../util/time";
import { BirdnetGoBaseCard, CardConfigError, type CardViewState } from "../base-card";

export const SERVER_DEFAULTS = { show_resources: true, show_details: true } as const;

/** Meter thresholds, the same for CPU, memory and disk (§18.6). */
export const METER_WARN = 75;
export const METER_BAD = 90;

/**
 * A duration as its two largest units: "10 days 7 hours", "3 hours 12
 * minutes", "5 minutes". `null` under a minute.
 */
export function humanDuration(ms: number, locale: string | string[] | undefined): string | null {
  const total = Math.floor(ms / 60_000);
  if (!(total >= 1)) return null;
  const units = [
    ["day", Math.floor(total / 1440)],
    ["hour", Math.floor((total % 1440) / 60)],
    ["minute", total % 60],
  ] as const;
  const first = units.findIndex(([, n]) => n > 0);
  return units
    .slice(first, first + 2)
    .filter(([, n]) => n > 0)
    .map(([unit, n]) =>
      new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(n),
    )
    .join(" ");
}

export class BirdnetGoServerCard extends BirdnetGoBaseCard<ServerCardConfig> {
  protected readonly cardKey = "server";

  static override styles = [
    ...BirdnetGoBaseCard.styles,
    css`
      .status {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .status bn-status {
        font-size: 16px;
        line-height: 20px;
      }
      .status bn-status [slot="detail"] {
        font-size: 14px;
      }
      .status bn-status [slot="detail"]:first-of-type {
        margin-top: 4px;
      }
      .uptime {
        margin: 0;
        padding-inline-start: 28px;
        color: var(--bn-text-2);
        font-size: 14px;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
      .streams {
        display: flex;
        flex-wrap: wrap;
        gap: 8px 24px;
        margin: 0;
        padding: 12px 0 0;
        border-top: 1px solid var(--bn-rule);
        list-style: none;
      }
      .meters {
        display: grid;
        gap: 12px;
        padding-top: var(--bn-gap);
        border-top: 1px solid var(--bn-rule);
      }
      .meter {
        display: grid;
        grid-template-columns: minmax(64px, max-content) minmax(0, 1fr);
        column-gap: 12px;
        align-items: center;
        font-size: 14px;
        line-height: 20px;
      }
      .meter bn-meter {
        --bn-meter-figure-width: 7ch;
      }
      .meter .sub {
        grid-column: 2;
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
        overflow-wrap: anywhere;
      }
      /* Narrow: the bar drops under its name and figure. */
      @container bn (max-width: 339px) {
        .meter {
          grid-template-columns: minmax(0, 1fr);
        }
        .meter .name,
        .meter bn-meter {
          grid-area: 1 / 1;
        }
        .meter .name {
          align-self: start;
        }
        .meter bn-meter {
          flex-wrap: wrap;
          justify-content: flex-end;
          row-gap: 4px;
        }
        .meter bn-meter::part(figure) {
          order: -1;
          line-height: 20px;
        }
        .meter bn-meter::part(track) {
          flex-basis: 100%;
        }
        .meter .sub {
          grid-column: 1;
          margin-top: 2px;
        }
      }
      .details {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin: 0;
        padding: 12px 0 0;
        border-top: 1px solid var(--bn-rule);
        color: var(--bn-text-2);
        font-size: 14px;
        line-height: 20px;
        list-style: none;
        overflow-wrap: anywhere;
      }
      .access[data-mode="guest"] {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .access .bn-icon {
        flex: none;
        color: var(--bn-warn);
        --mdc-icon-size: 16px;
      }
      .note {
        max-width: 60ch;
      }

      .bn-skeleton .details {
        gap: 8px;
      }
      .sk-status {
        width: 40%;
        height: 20px;
      }
      .sk-line {
        width: 70%;
        height: 14px;
      }
    `,
  ];

  constructor() {
    super();
    // Uptime is shown to the minute.
    new RelativeTimeController(this, 60_000);
  }

  static async getConfigElement(): Promise<LovelaceCardEditor> {
    await import("./server-editor");
    return document.createElement("birdnet-go-server-card-editor") as unknown as LovelaceCardEditor;
  }

  static getStubConfig(): ServerCardConfig {
    return { type: "custom:birdnet-go-server-card" };
  }

  protected override defaults(): Partial<ServerCardConfig> {
    return { ...SERVER_DEFAULTS };
  }

  protected override validateConfig(config: ServerCardConfig): void {
    for (const key of ["show_resources", "show_details"] as const) {
      if (typeof config[key] !== "boolean") throw new CardConfigError(`${key} must be true or false`);
    }
  }

  /** Offline is drawn by this card's status line, not by the shared notice. */
  override get viewState(): CardViewState {
    const view = super.viewState;
    return view === "offline" ? "ready" : view;
  }

  override getCardSize(): number {
    return 6;
  }

  override getGridOptions(): LovelaceGridOptions {
    return { columns: 12, min_columns: 6, rows: "auto" };
  }

  protected override renderSkeleton(): TemplateResult {
    const lines = [0, 1, 2].map(() => html`<div class="bn-block sk-line"></div>`);
    return html`
      <div class="bn-block sk-status"></div>
      ${this.config?.show_resources ? html`<div class="meters">${lines}</div>` : nothing}
      ${this.config?.show_details ? html`<div class="details">${lines}</div>` : nothing}
    `;
  }

  protected renderContent(snapshot: Snapshot): TemplateResult {
    const server = snapshot.server;
    return html`
      ${this.renderStatus(server)}
      ${server.online ? this.renderStreams(server) : nothing}
      ${server.online && this.config?.show_resources ? this.renderMeters(server) : nothing}
      ${this.config?.show_details ? this.renderDetails(snapshot) : nothing}
    `;
  }

  private renderStatus(server: ServerStatus): TemplateResult {
    const t = (key: string) => this.localize(`card.server.${key}`);
    if (!server.online) {
      return html`<div class="status" role="status" data-status="offline">
        <bn-status tone="bad">
          ${t("offline")}
          ${server.last_update
            ? html`<span slot="detail">
                ${this.localize("card.server.last_seen", {
                  time: formatRelative(server.last_update, this.hass),
                })}
              </span>`
            : nothing}
          ${server.error ? html`<span slot="detail">${t(`cause_${server.error.code}`)}</span>` : nothing}
        </bn-status>
      </div>`;
    }
    const live = !server.stream_connected;
    const audio = !live && server.audio_stream_connected === false;
    const status = live ? "live_reconnecting" : audio ? "audio_reconnecting" : "online";
    return html`<div class="status" role="status" data-status=${status}>
      <bn-status tone=${status === "online" ? "good" : "warn"}>
        ${t(status)}
        ${live ? html`<span slot="detail">${t("live_reconnecting_detail")}</span>` : nothing}
      </bn-status>
      ${this.renderUptime(server.started_at)}
    </div>`;
  }

  private renderUptime(startedAt: string | null): TemplateResult | typeof nothing {
    const start = startedAt ? Date.parse(startedAt) : NaN;
    if (Number.isNaN(start)) return nothing;
    const duration =
      humanDuration(Date.now() - start, numberLocale(this.hass?.locale)) ??
      this.localize("card.server.uptime_short");
    return html`<p class="uptime">
      ${this.localize("card.server.uptime", {
        duration,
        since: formatDateTime(startedAt, this.hass),
      })}
    </p>`;
  }

  /** One line per stream. A dot when connected, a warning icon when not. */
  private renderStreams(server: ServerStatus): TemplateResult {
    const streams: [string, boolean | null][] = [
      ["live", server.stream_connected],
      // `null`: sound levels are switched off, or hidden from guests.
      ["audio", server.audio_stream_connected],
    ];
    return html`<ul class="streams" aria-label=${this.localize("card.server.streams")}>
      ${streams.map(([name, connected]) =>
        connected === null
          ? nothing
          : html`<li data-stream=${name} data-connected=${String(connected)}>
              <bn-status tone=${connected ? "good" : "warn"} ?dot=${connected}>
                ${this.localize(`card.server.stream_${name}`)}
                <span slot="detail">
                  ${this.localize(`card.server.${connected ? "connected" : "reconnecting"}`)}
                </span>
              </bn-status>
            </li>`,
      )}
    </ul>`;
  }

  private renderMeters(server: ServerStatus): TemplateResult {
    const locale = this.hass?.locale;
    const meter = (key: "cpu" | "memory" | "disk", value: number | null, sub?: string) => {
      const name = this.localize(`card.server.${key}`);
      return html`<div class="meter" data-meter=${key}>
        <span class="name" aria-hidden="true">${name}</span>
        <bn-meter
          .hass=${this.hass}
          .value=${value}
          .label=${name}
          .warn=${METER_WARN}
          .bad=${METER_BAD}
          percent
        ></bn-meter>
        ${sub ? html`<span class="sub">${sub}</span>` : nothing}
      </div>`;
    };
    const { disk_free_gb: free, disk_total_gb: total } = server;
    return html`<div class="meters">
      ${meter("cpu", server.cpu_percent)} ${meter("memory", server.memory_percent)}
      ${meter(
        "disk",
        server.disk_used_percent,
        free != null && total != null
          ? this.localize("card.server.disk_free", {
              free: formatGigabytes(free, locale),
              total: formatGigabytes(total, locale),
            })
          : undefined,
      )}
    </div>`;
  }

  private renderDetails({ server, entry }: Snapshot): TemplateResult {
    const mode = entry.access_mode;
    return html`<ul class="details">
      ${server.version
        ? html`<li>${this.localize("card.server.version", { version: server.version })}</li>`
        : nothing}
      ${server.database_status
        ? html`<li>${this.localize("card.server.database", { status: server.database_status })}</li>`
        : nothing}
      <li class="access" data-mode=${mode}>
        ${mode === "guest" ? icon(mdiAlert) : nothing}
        <span>${this.localize(`card.server.access_${mode}`)}</span>
      </li>
      ${mode === "guest" ? html`<li class="note">${this.localize("card.server.guest_note")}</li>` : nothing}
    </ul>`;
  }
}
