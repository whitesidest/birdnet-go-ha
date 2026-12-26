/**
 * Demo and test data shaped by `contract.ts`.
 *
 * Species, counts and hour patterns come from tests/fixtures/v2 (a capture
 * of a real BirdNET-Go 20260716). Sources are Deck, Front Yard and Guest
 * Gate. Times are generated relative to "now" so relative labels read
 * naturally. No real host, coordinate or person appears here.
 */
import type {
  ActivityDayResponse,
  ActivityRangeResponse,
  DailyCount,
  Detection,
  DetectionsResponse,
  EntriesResponse,
  PendingDetection,
  Snapshot,
  SourceRef,
  SourceState,
  Species,
  SpeciesResponse,
  SpeciesStats,
  SunTimes,
} from "../types/contract";

export const DEMO_ENTRY_ID = "01JF0000000000000000000000";
const BASE = `/api/birdnet_go/${DEMO_ENTRY_ID}/media`;

interface SpeciesSeed {
  scientific: string;
  common: string;
  code: string;
  count: number;
  maxConfidence: number;
  hourly: number[];
  /** Days since first ever heard. */
  firstSeenDaysAgo: number;
  weekCount: number;
  allCount: number;
  /** Days since last heard, for species not heard today. Default: 20 minutes ago. */
  lastHeardDaysAgo?: number;
}

const h = (pairs: Record<number, number>): number[] =>
  Array.from({ length: 24 }, (_, i) => pairs[i] ?? 0);

/** tests/fixtures/v2/auth/species_daily.json, plus week and all-time counts. */
export const SPECIES_SEEDS: SpeciesSeed[] = [
  { scientific: "Corvus brachyrhynchos", common: "American Crow", code: "amecro", count: 48, maxConfidence: 0.99, hourly: h({ 6: 11, 7: 22, 8: 5, 9: 10 }), firstSeenDaysAgo: 163, weekCount: 552, allCount: 20478 },
  { scientific: "Haemorhous mexicanus", common: "House Finch", code: "houfin", count: 30, maxConfidence: 0.99, hourly: h({ 7: 5, 8: 14, 9: 11 }), firstSeenDaysAgo: 163, weekCount: 301, allCount: 10123 },
  { scientific: "Melozone aberti", common: "Abert's Towhee", code: "abetow", count: 24, maxConfidence: 0.99, hourly: h({ 6: 1, 7: 8, 8: 11, 9: 4 }), firstSeenDaysAgo: 160, weekCount: 214, allCount: 6012 },
  { scientific: "Catherpes mexicanus", common: "Canyon Wren", code: "canwre", count: 16, maxConfidence: 1, hourly: h({ 1: 1, 2: 2, 8: 2, 9: 11 }), firstSeenDaysAgo: 150, weekCount: 120, allCount: 2875 },
  { scientific: "Anas crecca", common: "Green-winged Teal", code: "gnwtea", count: 11, maxConfidence: 0.98, hourly: h({ 3: 1, 6: 5, 7: 2, 8: 3 }), firstSeenDaysAgo: 41, weekCount: 77, allCount: 402 },
  { scientific: "Sayornis nigricans", common: "Black Phoebe", code: "blkpho", count: 7, maxConfidence: 0.94, hourly: h({ 7: 5, 8: 2 }), firstSeenDaysAgo: 163, weekCount: 96, allCount: 4210 },
  { scientific: "Melospiza melodia", common: "Song Sparrow", code: "sonspa", count: 5, maxConfidence: 0.84, hourly: h({ 7: 1, 8: 2, 9: 2 }), firstSeenDaysAgo: 3, weekCount: 18, allCount: 18 },
  { scientific: "Myiarchus cinerascens", common: "Ash-throated Flycatcher", code: "astfly", count: 5, maxConfidence: 0.99, hourly: h({ 1: 1, 2: 2, 8: 2 }), firstSeenDaysAgo: 0, weekCount: 5, allCount: 5 },
];

/**
 * Species heard this week but not today, so the week has the 21 species of
 * `summary.species_week` (tests/fixtures/v2 species_summary_*, filled out with
 * other local species). Week counts add up to `summary.detections_week`.
 */
export const WEEK_ONLY_SEEDS: SpeciesSeed[] = [
  { scientific: "Corvus corax", common: "Common Raven", code: "comrav", count: 0, maxConfidence: 0.97, hourly: h({}), firstSeenDaysAgo: 160, weekCount: 40, allCount: 4004, lastHeardDaysAgo: 1 },
  { scientific: "Myadestes townsendi", common: "Townsend's Solitaire", code: "towsol", count: 0, maxConfidence: 0.93, hourly: h({}), firstSeenDaysAgo: 4, weekCount: 30, allCount: 38, lastHeardDaysAgo: 1 },
  { scientific: "Columba livia", common: "Rock Pigeon", code: "rocpig", count: 0, maxConfidence: 0.96, hourly: h({}), firstSeenDaysAgo: 158, weekCount: 18, allCount: 5069, lastHeardDaysAgo: 2 },
  { scientific: "Zenaida macroura", common: "Mourning Dove", code: "moudov", count: 0, maxConfidence: 0.95, hourly: h({}), firstSeenDaysAgo: 150, weekCount: 14, allCount: 1630, lastHeardDaysAgo: 1 },
  { scientific: "Calypte anna", common: "Anna's Hummingbird", code: "annhum", count: 0, maxConfidence: 0.9, hourly: h({}), firstSeenDaysAgo: 140, weekCount: 12, allCount: 812, lastHeardDaysAgo: 3 },
  { scientific: "Thryomanes bewickii", common: "Bewick's Wren", code: "bewwre", count: 0, maxConfidence: 0.91, hourly: h({}), firstSeenDaysAgo: 120, weekCount: 10, allCount: 655, lastHeardDaysAgo: 2 },
  { scientific: "Spinus psaltria", common: "Lesser Goldfinch", code: "lesgol", count: 0, maxConfidence: 0.88, hourly: h({}), firstSeenDaysAgo: 110, weekCount: 9, allCount: 590, lastHeardDaysAgo: 4 },
  { scientific: "Zonotrichia leucophrys", common: "White-crowned Sparrow", code: "whcspa", count: 0, maxConfidence: 0.92, hourly: h({}), firstSeenDaysAgo: 60, weekCount: 7, allCount: 233, lastHeardDaysAgo: 2 },
  { scientific: "Mimus polyglottos", common: "Northern Mockingbird", code: "normoc", count: 0, maxConfidence: 0.89, hourly: h({}), firstSeenDaysAgo: 155, weekCount: 6, allCount: 1290, lastHeardDaysAgo: 5 },
  { scientific: "Sayornis saya", common: "Say's Phoebe", code: "saypho", count: 0, maxConfidence: 0.86, hourly: h({}), firstSeenDaysAgo: 90, weekCount: 5, allCount: 140, lastHeardDaysAgo: 3 },
  { scientific: "Corthylio calendula", common: "Ruby-crowned Kinglet", code: "ruckin", count: 0, maxConfidence: 0.84, hourly: h({}), firstSeenDaysAgo: 50, weekCount: 4, allCount: 61, lastHeardDaysAgo: 6 },
  { scientific: "Campylorhynchus brunneicapillus", common: "Cactus Wren", code: "cacwre", count: 0, maxConfidence: 0.82, hourly: h({}), firstSeenDaysAgo: 130, weekCount: 2, allCount: 97, lastHeardDaysAgo: 5 },
  { scientific: "Callipepla gambelii", common: "Gambel's Quail", code: "gamqua", count: 0, maxConfidence: 0.8, hourly: h({}), firstSeenDaysAgo: 100, weekCount: 2, allCount: 44, lastHeardDaysAgo: 6 },
];

export const SOURCES: SourceRef[] = [
  { key: "deck", name: "Deck" },
  { key: "front_yard", name: "Front Yard" },
  { key: "guest_gate", name: "Guest Gate" },
];

export function speciesImagePath(scientificName: string): string {
  return `${BASE}/species/${encodeURIComponent(scientificName)}`;
}

function toSpecies(seed: SpeciesSeed): Species {
  return {
    scientific_name: seed.scientific,
    common_name: seed.common,
    species_code: seed.code,
    image: speciesImagePath(seed.scientific),
    image_credit:
      seed.code === "amecro"
        ? {
            author: "Demo Photographer",
            license: "CC0 1.0 Universal",
            license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
            provider: "avicommons",
          }
        : null,
  };
}

/** `YYYY-MM-DD` of a local date. */
export function isoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** RFC 3339 with the browser's local offset. */
export function isoDateTime(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${isoDate(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

const minutesAgo = (now: Date, minutes: number) => new Date(now.getTime() - minutes * 60_000);
const daysAgo = (now: Date, days: number) => {
  const d = new Date(now);
  d.setDate(d.getDate() - days);
  return d;
};

let nextId = 85001;

export interface DetectionOptions {
  guest?: boolean;
  source?: SourceRef;
  confidence?: number;
  hasClip?: boolean;
}

export function makeDetection(
  seed: SpeciesSeed,
  at: Date,
  options: DetectionOptions = {},
): Detection {
  const id = nextId++;
  const hasClip = options.hasClip ?? true;
  const source = options.guest ? null : (options.source ?? SOURCES[id % SOURCES.length] ?? null);
  return {
    id,
    detected_at: isoDateTime(at),
    begin_time: isoDateTime(new Date(at.getTime() - 11_000)),
    end_time: isoDateTime(new Date(at.getTime() + 17_000)),
    species: toSpecies(seed),
    confidence: options.confidence ?? Math.round((0.7 + ((id * 37) % 30) / 100) * 100) / 100,
    source,
    verified: "unverified",
    locked: false,
    is_new_species: seed.firstSeenDaysAgo === 0,
    days_since_first_seen: seed.firstSeenDaysAgo,
    media: hasClip
      ? { spectrogram: `${BASE}/spectrogram/${id}`, audio: `${BASE}/audio/${id}` }
      : { spectrogram: null, audio: null },
  };
}

export const SUN = (date: string): SunTimes => ({
  date,
  civil_dawn: 390,
  sunrise: 420,
  sunset: 1080,
  civil_dusk: 1110,
});

function dayStats(seed: SpeciesSeed, now: Date): SpeciesStats {
  const first = seed.hourly.findIndex((n) => n > 0);
  const last = seed.hourly.length - 1 - [...seed.hourly].reverse().findIndex((n) => n > 0);
  const at = (hour: number, minute: number) => {
    const d = new Date(now);
    d.setHours(hour, minute, 0, 0);
    return d > now ? now : d;
  };
  return {
    species: toSpecies(seed),
    count: seed.count,
    max_confidence: seed.maxConfidence,
    avg_confidence: null,
    first_heard: isoDateTime(at(Math.max(first, 0), 12)),
    last_heard: isoDateTime(at(Math.max(last, 0), 42)),
    hourly_counts: seed.hourly,
    first_seen: isoDateTime(daysAgo(now, seed.firstSeenDaysAgo)),
    is_new: seed.firstSeenDaysAgo === 0,
  };
}

function rangeStats(seed: SpeciesSeed, now: Date, count: number, periodDays: number | null): SpeciesStats {
  return {
    species: toSpecies(seed),
    count,
    max_confidence: seed.maxConfidence,
    avg_confidence: Math.round((seed.maxConfidence - 0.2) * 100) / 100,
    first_heard: isoDateTime(daysAgo(now, periodDays === null ? seed.firstSeenDaysAgo : Math.min(seed.firstSeenDaysAgo, periodDays - 1))),
    last_heard: isoDateTime(
      seed.lastHeardDaysAgo != null ? daysAgo(now, seed.lastHeardDaysAgo) : minutesAgo(now, 20),
    ),
    hourly_counts: null,
    first_seen: isoDateTime(daysAgo(now, seed.firstSeenDaysAgo)),
    is_new: periodDays === null ? seed.firstSeenDaysAgo < 7 : seed.firstSeenDaysAgo < periodDays,
  };
}

const WEEK_COUNTS = [303, 99, 199, 271, 293, 215];

export function weekDays(now: Date, todayCount: number, days = 7): DailyCount[] {
  return Array.from({ length: days }, (_, i) => {
    const back = days - 1 - i;
    const count = back === 0 ? todayCount : (WEEK_COUNTS[(i + 6 - (days - 7)) % WEEK_COUNTS.length] ?? 0) - (back % 5) * 7;
    return { date: isoDate(daysAgo(now, back)), count: Math.max(0, count) };
  });
}

export interface SnapshotOptions {
  now?: Date;
  guest?: boolean;
  empty?: boolean;
  offline?: boolean;
}

export function buildSnapshot(options: SnapshotOptions = {}): Snapshot {
  const now = options.now ?? new Date();
  const guest = Boolean(options.guest);
  const empty = Boolean(options.empty);
  const seeds = empty ? [] : SPECIES_SEEDS;

  const recentPlan = [2, 6, 9, 14, 21, 33, 47, 58, 71, 90, 112, 140];
  const recent = empty
    ? []
    : recentPlan.map((m, i) =>
        makeDetection(seeds[i % seeds.length] as SpeciesSeed, minutesAgo(now, m), {
          guest,
          hasClip: i !== 3,
        }),
      );
  const speciesToday = seeds.map((s) => dayStats(s, now));
  const detectionsToday = seeds.reduce((sum, s) => sum + s.count, 0);
  const hourlyToday = Array.from({ length: 24 }, (_, hour) =>
    seeds.reduce((sum, s) => sum + (s.hourly[hour] ?? 0), 0),
  );
  const today = isoDate(now);
  const newToday = seeds.filter((s) => s.firstSeenDaysAgo === 0).map(toSpecies);
  const top = seeds[0];
  const lastNew = [...SPECIES_SEEDS].sort((a, b) => a.firstSeenDaysAgo - b.firstSeenDaysAgo)[0] as SpeciesSeed;

  const sources: SourceState[] = guest
    ? []
    : SOURCES.map((ref, i) => {
        const last = recent.find((d) => d.source?.key === ref.key) ?? null;
        return {
          key: ref.key,
          name: ref.name,
          type: i === 0 ? "audio_card" : "rtsp",
          device_id: `demo-device-${ref.key}`,
          present: i !== 2 || !empty,
          active: Boolean(last) && i !== 2,
          last_detection: last,
          detections_today: empty ? 0 : [61, 74, 11][i] ?? 0,
          level: [34, 47, 0][i] ?? null,
          clipping: false,
        };
      });

  return {
    entry: {
      entry_id: DEMO_ENTRY_ID,
      title: "BirdNET-Go",
      access_mode: guest ? "guest" : "password",
      device_id: "demo-device-hub",
    },
    server: {
      online: !options.offline,
      stream_connected: !options.offline,
      audio_stream_connected: guest ? null : !options.offline,
      version: "20260716",
      build_date: "2026-07-16T20:04:17Z",
      database_status: "connected",
      started_at: isoDateTime(daysAgo(now, 10)),
      cpu_percent: 12.4,
      memory_percent: 36.1,
      disk_used_percent: 80.2,
      disk_free_gb: 9.18,
      disk_total_gb: 48.91,
      last_update: isoDateTime(minutesAgo(now, options.offline ? 12 : 1)),
      error: options.offline ? { code: "cannot_connect", message: "Cannot reach BirdNET-Go" } : null,
    },
    summary: {
      date: today,
      detections_today: detectionsToday,
      species_today: seeds.length,
      detections_week: empty ? 0 : 1542,
      species_week: empty ? 0 : 21,
      species_total: empty ? 0 : 64,
      new_species_today: newToday,
      top_species_today: top ? { species: toSpecies(top), count: top.count } : null,
      last_new_species: empty
        ? null
        : { species: toSpecies(lastNew), first_seen: isoDateTime(daysAgo(now, lastNew.firstSeenDaysAgo)) },
    },
    latest: recent[0] ?? null,
    recent: recent.slice(0, 20),
    species_today: speciesToday,
    activity: {
      days: empty ? weekDays(now, 0).map((d) => ({ ...d, count: 0 })) : weekDays(now, detectionsToday),
      hourly_today: hourlyToday,
      sun: SUN(today),
    },
    sources,
  };
}

export function buildEntries(): EntriesResponse {
  return {
    entries: [
      { entry_id: DEMO_ENTRY_ID, title: "BirdNET-Go", loaded: true, access_mode: "password", version: "20260716" },
    ],
  };
}

export function buildSpecies(
  period: "today" | "week" | "all",
  limit?: number,
  now: Date = new Date(),
): SpeciesResponse {
  const rows =
    period === "today"
      ? SPECIES_SEEDS.map((s) => dayStats(s, now))
      : [...SPECIES_SEEDS, ...WEEK_ONLY_SEEDS].map((s) =>
          rangeStats(s, now, period === "week" ? s.weekCount : s.allCount, period === "week" ? 7 : null),
        );
  rows.sort((a, b) => b.count - a.count);
  return {
    period,
    start_date: period === "all" ? null : isoDate(daysAgo(now, period === "week" ? 6 : 0)),
    end_date: period === "all" ? null : isoDate(now),
    species: limit ? rows.slice(0, limit) : rows,
    species_count: rows.length,
    detections: rows.reduce((sum, r) => sum + r.count, 0),
  };
}

export function buildDetections(
  options: { limit?: number; offset?: number; species?: string; guest?: boolean },
  now: Date = new Date(),
): DetectionsResponse {
  const limit = options.limit ?? 20;
  const offset = options.offset ?? 0;
  const seeds = options.species
    ? [...SPECIES_SEEDS, ...WEEK_ONLY_SEEDS].filter((s) => s.scientific === options.species)
    : SPECIES_SEEDS;
  const total = seeds.reduce((sum, s) => sum + s.allCount, 0);
  const detections = seeds.length
    ? Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) =>
        makeDetection(seeds[(offset + i) % seeds.length] as SpeciesSeed, minutesAgo(now, (offset + i) * 7 + 2), {
          guest: options.guest ?? false,
        }),
      )
    : [];
  return { detections, total, limit, offset };
}

export function buildActivityDay(date: string | undefined, now: Date = new Date()): ActivityDayResponse {
  const day = date ?? isoDate(now);
  const species = SPECIES_SEEDS.map((s) => dayStats(s, now));
  const hourly = Array.from({ length: 24 }, (_, hour) =>
    SPECIES_SEEDS.reduce((sum, s) => sum + (s.hourly[hour] ?? 0), 0),
  );
  return {
    date: day,
    total: hourly.reduce((a, b) => a + b, 0),
    hourly_totals: hourly,
    species,
    sun: SUN(day),
  };
}

export function buildActivityRange(
  days = 7,
  now: Date = new Date(),
  species?: string,
): ActivityRangeResponse {
  const today = SPECIES_SEEDS.reduce((sum, s) => sum + s.count, 0);
  let rows = weekDays(now, today, days);
  const seed = species ? [...SPECIES_SEEDS, ...WEEK_ONLY_SEEDS].find((s) => s.scientific === species) : undefined;
  if (species) {
    // One species: its share of each day, with some day-to-day variation.
    const share = seed ? seed.weekCount / 1542 : 0;
    rows = rows.map((d, i) => {
      const back = rows.length - 1 - i;
      if (!seed) return { ...d, count: 0 };
      if (back === 0) return { ...d, count: seed.count };
      if (seed.lastHeardDaysAgo != null && back < seed.lastHeardDaysAgo) return { ...d, count: 0 };
      if (back > seed.firstSeenDaysAgo) return { ...d, count: 0 };
      const wobble = 0.55 + (((i * 7919 + seed.code.length * 31) % 97) / 97) * 0.9;
      const base = WEEK_COUNTS[i % WEEK_COUNTS.length] ?? 0;
      return { ...d, count: Math.round(base * share * wobble) };
    });
  }
  return {
    start_date: rows[0]?.date ?? isoDate(now),
    end_date: isoDate(now),
    days: rows,
    total: rows.reduce((sum, d) => sum + d.count, 0),
  };
}

export function buildPending(now: Date = new Date()): PendingDetection[] {
  const seed = SPECIES_SEEDS[1] as SpeciesSeed;
  return [
    {
      species: toSpecies(seed),
      source: SOURCES[1] ?? null,
      status: "active",
      first_detected: isoDateTime(new Date(now.getTime() - 4_000)),
      last_updated: isoDateTime(now),
      hit_count: 2,
    },
  ];
}

export function randomSeed(): SpeciesSeed {
  return SPECIES_SEEDS[Math.floor(Math.random() * SPECIES_SEEDS.length)] as SpeciesSeed;
}
