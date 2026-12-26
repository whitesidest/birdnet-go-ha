/**
 * A mocked `hass` for the demo page and for tests. It answers the
 * integration's WebSocket commands from `fixtures.ts` and streams
 * subscription events, in one of the states the demo page offers.
 */
import type {
  ActivityDayRequest,
  ActivityRangeRequest,
  DetectionsRequest,
  MediaSignRequest,
  SpeciesRequest,
  SubscribeRequest,
  SubscriptionEvent,
} from "../types/contract";
import type { HassConnection, HassMessage, HomeAssistant } from "../types/ha";
import {
  buildActivityDay,
  buildActivityRange,
  buildDetections,
  buildEntries,
  buildPending,
  buildSnapshot,
  buildSpecies,
  makeDetection,
  randomSeed,
  SOURCES,
} from "./fixtures";
import { demoMediaUrl } from "./media";

export type DemoScenario = "ready" | "loading" | "empty" | "offline" | "error" | "guest";

export const DEMO_SCENARIOS: DemoScenario[] = ["ready", "loading", "empty", "offline", "error", "guest"];

export interface MockHassOptions {
  scenario?: DemoScenario;
  dark?: boolean;
  language?: string;
  /** Push a new detection this often (ms) in the ready and guest states. 0 = never. */
  liveIntervalMs?: number;
  /** Delay before the first snapshot (ms). */
  snapshotDelayMs?: number;
  /** Error code for the error scenario. Default `unavailable`. */
  errorCode?: string;
}

/** Calls received by the mock, for tests. */
export interface MockLog {
  messages: HassMessage[];
}

export function createMockHass(options: MockHassOptions = {}): HomeAssistant & { mockLog: MockLog } {
  const scenario = options.scenario ?? "ready";
  const guest = scenario === "guest";
  const log: MockLog = { messages: [] };
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const answer = async (message: HassMessage): Promise<unknown> => {
    log.messages.push(message);
    if (scenario === "error") {
      throw { code: options.errorCode ?? "unavailable", message: "Demo error" };
    }
    switch (message.type) {
      case "birdnet_go/entries":
        return buildEntries();
      case "birdnet_go/species": {
        const req = message as unknown as SpeciesRequest;
        const result = buildSpecies(req.period ?? "today", req.limit);
        return scenario === "empty" ? { ...result, species: [], species_count: 0, detections: 0 } : result;
      }
      case "birdnet_go/detections": {
        const req = message as unknown as DetectionsRequest;
        if (guest && req.source) throw { code: "not_supported", message: "Guest mode" };
        return buildDetections({ ...req, guest });
      }
      case "birdnet_go/activity/day":
        return buildActivityDay((message as unknown as ActivityDayRequest).date);
      case "birdnet_go/activity/range": {
        const req = message as unknown as ActivityRangeRequest;
        return buildActivityRange(req.days ?? 7, undefined, req.species);
      }
      case "birdnet_go/media/sign": {
        const req = message as unknown as MediaSignRequest;
        return {
          urls: Object.fromEntries(req.paths.map((p) => [p, demoMediaUrl(p)])),
          expires_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
        };
      }
      default:
        throw { code: "unknown_command", message: `Unknown command ${message.type}` };
    }
  };

  const connection: HassConnection = {
    sendMessagePromise: <T>(message: HassMessage) => answer(message) as Promise<T>,
    subscribeMessage: async <T>(callback: (event: T) => void, message: HassMessage) => {
      log.messages.push(message);
      const emit = (event: SubscriptionEvent) => callback(event as T);
      const req = message as unknown as SubscribeRequest;
      if (scenario === "error") {
        throw { code: options.errorCode ?? "unavailable", message: "Demo error" };
      }
      const own = new Set<ReturnType<typeof setTimeout>>();
      const later = (fn: () => void, ms: number, repeat = false) => {
        const id = repeat ? setInterval(fn, ms) : setTimeout(fn, ms);
        own.add(id);
        timers.add(id);
      };
      if (scenario !== "loading") {
        let snapshot = buildSnapshot({
          guest,
          empty: scenario === "empty",
          offline: scenario === "offline",
        });
        later(() => emit({ type: "snapshot", snapshot }), options.snapshotDelayMs ?? 250);

        const live = options.liveIntervalMs ?? 12_000;
        if (live > 0 && (scenario === "ready" || guest)) {
          later(
            () => {
              const detection = makeDetection(randomSeed(), new Date(), { guest });
              const recent = [detection, ...snapshot.recent].slice(0, 20);
              const sources = snapshot.sources.map((s) =>
                s.key === detection.source?.key
                  ? { ...s, last_detection: detection, active: true, detections_today: (s.detections_today ?? 0) + 1 }
                  : s,
              );
              snapshot = { ...snapshot, latest: detection, recent, sources };
              emit({ type: "update", changes: { latest: detection, recent, sources } });
            },
            live,
            true,
          );
        }
        if (req.levels && !guest && scenario !== "offline") {
          later(
            () => {
              const t = Date.now() / 1000;
              emit({
                type: "levels",
                levels: Object.fromEntries(
                  SOURCES.map((s, i) => [
                    s.key,
                    { level: i === 2 ? 0 : Math.round(30 + 25 * Math.abs(Math.sin(t * (i + 1)))), clipping: false },
                  ]),
                ),
              });
            },
            500,
            true,
          );
        }
        if (req.pending && scenario === "ready") {
          later(() => emit({ type: "pending", pending: buildPending() }), 1500);
        }
      }
      return async () => {
        for (const id of own) {
          clearTimeout(id);
          clearInterval(id);
          timers.delete(id);
        }
      };
    },
  };

  const language = options.language ?? "en";
  return {
    connection,
    callWS: <T>(message: HassMessage) => answer(message) as Promise<T>,
    locale: {
      language,
      number_format: "language",
      time_format: "language",
      time_zone: "local",
    },
    language,
    config: { time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    themes: { darkMode: Boolean(options.dark), theme: "default" },
    user: { id: "demo", name: "Demo", is_admin: true, is_owner: true },
    entities: {},
    mockLog: log,
  };
}
