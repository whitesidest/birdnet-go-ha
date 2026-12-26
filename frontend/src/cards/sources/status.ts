/** What one source's status line says (architecture.md §18.3). */
import type { StatusTone } from "../../components/bn-status";
import { localize } from "../../localize/localize";
import type { SourceState } from "../../types/contract";
import type { HomeAssistant } from "../../types/ha";
import { formatRelative } from "../../util/time";

const UNITS = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
] as const;

/** A length of time in words: "3 hours", "1 day". At least one minute. */
export function formatDuration(ms: number, hass: HomeAssistant | undefined): string {
  const [unit, size] = UNITS.find(([, s]) => ms >= s) ?? UNITS[2];
  const value = Math.max(1, Math.floor(ms / size));
  const options: Intl.NumberFormatOptions = { style: "unit", unit, unitDisplay: "long" };
  try {
    return new Intl.NumberFormat(hass?.locale?.language, options).format(value);
  } catch {
    return new Intl.NumberFormat(undefined, options).format(value);
  }
}

export interface SourceStatus {
  tone: StatusTone;
  text: string;
  /** A second line: when a source the server dropped was last heard. */
  detail?: string;
}

export function sourceStatus(
  source: SourceState,
  hass: HomeAssistant | undefined,
  now: number = Date.now(),
): SourceStatus {
  const heardAt = source.last_detection?.detected_at;
  const heard = heardAt
    ? localize(hass, "card.sources.heard", { time: formatRelative(heardAt, hass, now) })
    : undefined;
  if (!source.present) {
    return { tone: "warn", text: localize(hass, "card.sources.not_reported"), detail: heard };
  }
  if (!heardAt || !heard) {
    return { tone: "neutral", text: localize(hass, "card.sources.no_detections") };
  }
  if (source.active) return { tone: "good", text: heard };
  const duration = formatDuration(now - Date.parse(heardAt), hass);
  return { tone: "neutral", text: localize(hass, "card.sources.quiet", { duration }) };
}
