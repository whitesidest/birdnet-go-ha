/**
 * `?view=dashboard`: the dashboard strategy's output rendered as a full page,
 * the way Home Assistant's sections view lays it out (§16.7). Only an
 * approximation of Home Assistant's own CSS: columns of 320 to 500 px with a
 * 32 px gap, up to `max_columns`, stacking into one column on a phone.
 *
 * `?entries=0` shows the no-integration state and `?entries=2` two servers
 * (one tab each).
 */
import { LitElement, css, html, nothing } from "lit";
import { property } from "lit/decorators.js";
import { generateDashboard, generateView, type LovelaceConfig } from "../strategy/index";
import type { EntrySummary, StrategyConfig } from "../types/contract";
import type { HassMessage, HomeAssistant, LovelaceCard } from "../types/ha";
import { defineElement } from "../util/dom";
import { buildEntries } from "./fixtures";

type Config = Record<string, unknown>;

/** Escape, then turn the little markdown the strategy writes into HTML. */
function miniMarkdown(source: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (s: string) =>
    esc(s)
      .replace(/\\([\\`*_[\]<>#|])/g, "$1")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  return source
    .split(/\n{2,}/)
    .map((block) => {
      if (block.startsWith("## ")) return `<h2>${inline(block.slice(3))}</h2>`;
      if (block.startsWith("- ")) {
        return `<ul>${block
          .split("\n")
          .map((l) => `<li>${inline(l.replace(/^- /, ""))}</li>`)
          .join("")}</ul>`;
      }
      return `<p>${inline(block)}</p>`;
    })
    .join("");
}

class DemoMarkdownCard extends LitElement {
  static override styles = css`
    ha-card {
      display: block;
      padding: 8px 16px 16px;
      font-size: 14px;
      line-height: 20px;
    }
    h2 {
      margin: 12px 0 8px;
      font-size: 20px;
      line-height: 28px;
      font-weight: 400;
    }
    p {
      margin: 8px 0;
    }
    a {
      color: var(--primary-color);
    }
    code {
      font-family: ui-monospace, monospace;
      font-size: 13px;
    }
  `;
  @property({ attribute: false }) config: Config = {};
  setConfig(config: Config) {
    this.config = config;
  }
  protected override render() {
    const div = document.createElement("div");
    div.innerHTML = miniMarkdown(String(this.config.content ?? ""));
    return html`<ha-card>${div}</ha-card>`;
  }
}

class DemoHeadingCard extends LitElement {
  static override styles = css`
    :host {
      display: block;
      padding: 20px 4px 4px;
      font-size: 16px;
      line-height: 24px;
      font-weight: 500;
      color: var(--primary-text-color);
    }
  `;
  @property({ attribute: false }) config: Config = {};
  setConfig(config: Config) {
    this.config = config;
  }
  protected override render() {
    return html`${this.config.heading ?? nothing}`;
  }
}

defineElement("bn-demo-markdown", DemoMarkdownCard);
defineElement("bn-demo-heading", DemoHeadingCard);

const PAGE_STYLES = `
  .demo-dashboard { --column-gap: 32px; --row-gap: 32px; min-height: 100vh; }
  .demo-toolbar { display: flex; align-items: center; gap: 24px; height: 56px; padding: 0 16px;
    background: var(--app-header-background-color, var(--card-background-color));
    border-bottom: 1px solid var(--divider-color); font-size: 20px; }
  .demo-tabs { display: flex; gap: 4px; font-size: 14px; }
  .demo-tabs[hidden] { display: none; }
  .demo-tabs button { height: 56px; padding: 0 12px; border: 0; background: none; color: var(--secondary-text-color);
    font: inherit; cursor: pointer; border-bottom: 2px solid transparent; }
  .demo-tabs button[aria-selected="true"] { color: var(--primary-text-color); border-bottom-color: var(--primary-color); }
  .demo-sections { display: grid; gap: var(--row-gap) var(--column-gap); padding: 8px 32px 32px; margin: 0 auto;
    grid-template-columns: repeat(var(--column-count), minmax(0, 1fr));
    max-width: calc(var(--column-count) * 500px + (var(--column-count) - 1) * var(--column-gap)); }
  .demo-section { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  @media (max-width: 600px) {
    .demo-sections { padding: 8px 8px 16px; }
    .demo-toolbar { padding: 0 8px; }
  }
`;

/** The mocked hass, answering `birdnet_go/entries` with `count` servers. */
export function withEntries(hass: HomeAssistant, count: number, guest: boolean): HomeAssistant {
  const base = buildEntries().entries[0] as EntrySummary;
  const entries: EntrySummary[] = [
    { ...base, access_mode: guest ? "guest" : base.access_mode },
    { ...base, entry_id: "01JF0000000000000000000001", title: "Lake Cabin" },
  ].slice(0, count);
  const callWS = <T>(message: HassMessage): Promise<T> =>
    message.type === "birdnet_go/entries" ? Promise.resolve({ entries } as T) : hass.callWS<T>(message);
  return { ...hass, callWS };
}

function createCard(config: Config, hass: HomeAssistant): HTMLElement {
  const type = String(config.type);
  const tag = type.startsWith("custom:") ? type.slice(7) : `bn-demo-${type}`;
  const card = document.createElement(tag) as LovelaceCard;
  card.setConfig(config);
  card.hass = hass;
  return card;
}

function columnCount(view: Config, width: number): number {
  const sections = (view.sections as Config[]).length;
  const fit = Math.max(1, Math.floor((width - 64 + 32) / (320 + 32)));
  return Math.min(Number(view.max_columns ?? 4), sections, fit);
}

export async function mountDashboard(root: HTMLElement, hass: HomeAssistant): Promise<void> {
  if (!document.querySelector("#demo-dashboard-styles")) {
    const style = document.createElement("style");
    style.id = "demo-dashboard-styles";
    style.textContent = PAGE_STYLES;
    document.head.append(style);
  }
  const dashboard = (await generateDashboard({ type: "custom:birdnet-go" }, hass)) as {
    title: string;
    views: Config[];
  };
  const page = document.createElement("div");
  page.className = "demo-dashboard";
  const toolbar = document.createElement("div");
  toolbar.className = "demo-toolbar";
  toolbar.textContent = dashboard.title;
  const tabs = document.createElement("div");
  tabs.className = "demo-tabs";
  tabs.setAttribute("role", "tablist");
  toolbar.append(tabs);
  const body = document.createElement("div");
  page.append(toolbar, body);
  root.replaceChildren(page);

  const show = async (index: number) => {
    const entry = dashboard.views[index] as Config;
    const view = entry.strategy
      ? { ...(await generateView(entry.strategy as StrategyConfig, hass)), title: entry.title }
      : (entry as LovelaceConfig);
    [...tabs.children].forEach((tab, i) => tab.setAttribute("aria-selected", String(i === index)));
    const grid = document.createElement("div");
    grid.className = "demo-sections";
    const layout = () => grid.style.setProperty("--column-count", String(columnCount(view, window.innerWidth)));
    layout();
    window.addEventListener("resize", layout);
    for (const section of view.sections as Config[]) {
      const column = document.createElement("div");
      column.className = "demo-section";
      for (const card of section.cards as Config[]) column.append(createCard(card, hass));
      grid.append(column);
    }
    body.replaceChildren(grid);
  };

  dashboard.views.forEach((view, i) => {
    const tab = document.createElement("button");
    tab.setAttribute("role", "tab");
    tab.textContent = String(view.title);
    tab.addEventListener("click", () => void show(i));
    tabs.append(tab);
  });
  if (dashboard.views.length < 2) tabs.hidden = true;
  await show(0);
}
