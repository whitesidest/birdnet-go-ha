/**
 * Stand-in media for the demo page: drawn species plates (SVG data URLs),
 * synthetic bird song (WAV blob URLs) and the spectrogram computed from it
 * (PNG data URLs), so the page loads nothing from any host.
 */

function hashOf(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

interface PlatePalette {
  sky: string;
  leaf: string;
  body: string;
  belly: string;
  wing: string;
  head: string;
  beak: string;
}

/** Plumage for the fixture species, so each plate reads as its bird. */
const PLATES: Record<string, PlatePalette> = {
  "Corvus brachyrhynchos": { sky: "#cfdbe3", leaf: "#b9cad4", body: "#262a30", belly: "#30353c", wing: "#17191d", head: "#262a30", beak: "#101113" },
  "Haemorhous mexicanus": { sky: "#dde6c9", leaf: "#c6d4a9", body: "#8a6a52", belly: "#dccbb8", wing: "#6b4f3c", head: "#c9463b", beak: "#b9a590" },
  "Melozone aberti": { sky: "#ead9c0", leaf: "#dcc5a3", body: "#a17b5b", belly: "#c99d79", wing: "#8a6548", head: "#9a7353", beak: "#d9c9b3" },
  "Catherpes mexicanus": { sky: "#e3cfb8", leaf: "#d2b697", body: "#a5582f", belly: "#f3eee6", wing: "#8a4526", head: "#8f7a6a", beak: "#4a3a30" },
  "Anas crecca": { sky: "#c9dedd", leaf: "#b1cfcd", body: "#9aa3a8", belly: "#dbd0bb", wing: "#2f8c58", head: "#8b4b2f", beak: "#33363a" },
  "Sayornis nigricans": { sky: "#d6e3ea", leaf: "#c1d3dc", body: "#2b2d31", belly: "#f4f4f1", wing: "#1d1f22", head: "#232528", beak: "#101113" },
  "Melospiza melodia": { sky: "#e5e1c9", leaf: "#d3cdaa", body: "#8b6f55", belly: "#ebe2d2", wing: "#6f553f", head: "#7a5c46", beak: "#a8947c" },
  "Myiarchus cinerascens": { sky: "#ebe4c8", leaf: "#dad0a8", body: "#8d8a7e", belly: "#efe6a8", wing: "#7a6a58", head: "#8c8478", beak: "#3a3632" },
};

function fallbackPalette(scientificName: string): PlatePalette {
  const hue = hashOf(scientificName) % 360;
  return {
    sky: `hsl(${hue} 30% 86%)`,
    leaf: `hsl(${hue} 28% 78%)`,
    body: `hsl(${hue} 22% 42%)`,
    belly: `hsl(${hue} 30% 80%)`,
    wing: `hsl(${hue} 24% 32%)`,
    head: `hsl(${hue} 22% 40%)`,
    beak: `hsl(${hue} 14% 24%)`,
  };
}

/**
 * A stand-in for a species photo: a flat drawing of a perched bird in the
 * species' colours, 4:3 like a typical photo, with the bird in the middle
 * so square and 16:9 crops both keep it.
 */
export function speciesPlate(scientificName: string): string {
  const c = PLATES[scientificName] ?? fallbackPalette(scientificName);
  return svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
      <rect width="400" height="300" fill="${c.sky}"/>
      <circle cx="70" cy="60" r="90" fill="${c.leaf}" opacity=".7"/>
      <circle cx="350" cy="250" r="110" fill="${c.leaf}" opacity=".6"/>
      <circle cx="330" cy="40" r="46" fill="${c.leaf}" opacity=".45"/>
      <path d="M-10 226 C 110 212, 250 220, 410 198" stroke="#6b5140" stroke-width="13" stroke-linecap="round" fill="none"/>
      <path d="M286 211 C 318 190, 340 186, 372 160" stroke="#6b5140" stroke-width="6" stroke-linecap="round" fill="none"/>
      <path d="M178 204 v20 M204 200 v20" stroke="#3a2f28" stroke-width="5" stroke-linecap="round"/>
      <path d="M132 176 L62 232 L84 246 L150 200 Z" fill="${c.wing}"/>
      <ellipse cx="190" cy="152" rx="80" ry="58" transform="rotate(-20 190 152)" fill="${c.body}"/>
      <ellipse cx="206" cy="168" rx="58" ry="38" transform="rotate(-20 206 168)" fill="${c.belly}"/>
      <path d="M118 150 C 150 110, 214 122, 226 150 C 206 190, 150 200, 112 190 Z" fill="${c.wing}"/>
      <circle cx="252" cy="104" r="38" fill="${c.head}"/>
      <path d="M284 92 L322 106 L284 118 Z" fill="${c.beak}"/>
      <circle cx="262" cy="96" r="7.5" fill="#fff" opacity=".9"/>
      <circle cx="263" cy="96" r="5" fill="#0d0d0d"/>
      <circle cx="264.6" cy="94.4" r="1.6" fill="#fff"/>
    </svg>`,
  );
}

const RATE = 16000;
const CLIP_SECONDS = 6;

function seeded(id: string): () => number {
  let seed = hashOf(id) || 1;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

const clips = new Map<string, Float32Array>();

/**
 * Six seconds of synthetic bird song for one detection id: whistles, trills
 * or harsh calls over a faint noise floor. The demo spectrogram is computed
 * from these very samples, so the playhead crosses the calls you hear.
 */
export function synthClip(id: string): Float32Array {
  const cached = clips.get(id);
  if (cached) return cached;
  const rand = seeded(id);
  const out = new Float32Array(RATE * CLIP_SECONDS);

  // One note: a frequency sweep with harmonics under a smooth envelope.
  const note = (start: number, length: number, f0: number, f1: number, gain: number, harmonics: number[], wobble = 0) => {
    const from = Math.floor(start * RATE);
    const n = Math.floor(length * RATE);
    let phase = 0;
    for (let i = 0; i < n && from + i < out.length; i++) {
      const u = i / n;
      const freq = f0 + (f1 - f0) * u + wobble * Math.sin(u * Math.PI * 14);
      phase += (2 * Math.PI * freq) / RATE;
      const envelope = Math.sin(Math.PI * u) ** 1.5;
      let v = 0;
      harmonics.forEach((h, k) => {
        if (freq * (k + 1) < RATE / 2 - 400) v += h * Math.sin(phase * (k + 1));
      });
      out[from + i] = (out[from + i] ?? 0) + v * envelope * gain;
    }
  };

  const style = Math.floor(rand() * 4);
  const phrases = 3 + Math.floor(rand() * 3);
  for (let p = 0; p < phrases; p++) {
    let t = 0.35 + (p * (CLIP_SECONDS - 1)) / phrases + rand() * 0.25;
    const gain = 0.16 + rand() * 0.1;
    if (style === 0) {
      // Clear down-slurred whistles.
      const notes = 2 + Math.floor(rand() * 4);
      for (let k = 0; k < notes; k++) {
        const top = 3600 + rand() * 1800;
        note(t, 0.13 + rand() * 0.08, top, top - 900 - rand() * 900, gain, [1, 0.22, 0.06]);
        t += 0.2 + rand() * 0.06;
      }
    } else if (style === 1) {
      // A trill of short rising notes.
      const notes = 8 + Math.floor(rand() * 8);
      const base = 2800 + rand() * 2200;
      for (let k = 0; k < notes; k++) {
        note(t, 0.035, base, base + 1100, gain, [1, 0.3]);
        t += 0.055;
      }
    } else if (style === 2) {
      // Harsh calls: a low fundamental with a tall stack of harmonics.
      const calls = 2 + Math.floor(rand() * 2);
      for (let k = 0; k < calls; k++) {
        const f = 520 + rand() * 160;
        note(t, 0.26 + rand() * 0.1, f * 1.08, f * 0.92, gain * 0.7, [0.5, 1, 0.9, 0.7, 0.75, 0.5, 0.35, 0.25, 0.15], 22);
        t += 0.42 + rand() * 0.1;
      }
    } else {
      // A warble: a long note that wavers, then two quick chips.
      const f = 3200 + rand() * 1400;
      note(t, 0.5 + rand() * 0.25, f, f + 300, gain, [1, 0.18], 420);
      note(t + 0.75, 0.05, f + 1500, f + 500, gain, [1, 0.25]);
      note(t + 0.86, 0.05, f + 1500, f + 500, gain, [1, 0.25]);
    }
  }
  // The noise floor: louder at low frequencies, like wind and distant traffic.
  let low = 0;
  for (let i = 0; i < out.length; i++) {
    const white = rand() * 2 - 1;
    low = low * 0.96 + white * 0.04;
    out[i] = (out[i] ?? 0) + white * 0.004 + low * 0.06;
  }
  clips.set(id, out);
  return out;
}

function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i] as number;
      re[i] = re[j] as number;
      re[j] = tr;
      const ti = im[i] as number;
      im[i] = im[j] as number;
      im[j] = ti;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = (-2 * Math.PI) / size;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < size / 2; k++) {
        const a = start + k;
        const b = a + size / 2;
        const xr = (re[b] as number) * cr - (im[b] as number) * ci;
        const xi = (re[b] as number) * ci + (im[b] as number) * cr;
        re[b] = (re[a] as number) - xr;
        im[b] = (im[a] as number) - xi;
        re[a] = (re[a] as number) + xr;
        im[a] = (im[a] as number) + xi;
        const next = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = next;
      }
    }
  }
}

/** SoX's spectrogram colours, quiet to loud. */
const HEAT: [number, number, number, number][] = [
  [0, 0, 0, 0],
  [0.18, 10, 4, 60],
  [0.36, 78, 12, 132],
  [0.54, 176, 24, 96],
  [0.7, 232, 68, 28],
  [0.84, 252, 156, 22],
  [0.94, 255, 232, 96],
  [1, 255, 255, 255],
];

function heat(v: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, v));
  for (let i = 1; i < HEAT.length; i++) {
    const hi = HEAT[i] as [number, number, number, number];
    if (x <= hi[0]) {
      const lo = HEAT[i - 1] as [number, number, number, number];
      const u = (x - lo[0]) / (hi[0] - lo[0] || 1);
      return [lo[1] + (hi[1] - lo[1]) * u, lo[2] + (hi[2] - lo[2]) * u, lo[3] + (hi[3] - lo[3]) * u];
    }
  }
  return [255, 255, 255];
}

const spectrograms = new Map<string, string>();

/**
 * A stand-in for a BirdNET-Go spectrogram, computed from the demo clip of
 * the same id and coloured as SoX colours the real ones: no axes, black
 * where it is quiet, then purple, red, orange and yellow as it gets louder.
 * Without a canvas (unit tests) it is a plain dark image.
 */
export function spectrogram(id: string): string {
  const cached = spectrograms.get(id);
  if (cached) return cached;
  const width = 600;
  const height = 150;
  const fallback = svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 1" preserveAspectRatio="none"><rect width="4" height="1" fill="#0a0414"/></svg>`,
  );
  let url = fallback;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx && typeof ctx.createImageData === "function") {
      const samples = synthClip(id);
      const size = 512;
      const bins = size / 2;
      const hop = (samples.length - size) / (width - 1);
      const window = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)));
      const image = ctx.createImageData(width, height);
      const re = new Float32Array(size);
      const im = new Float32Array(size);
      for (let x = 0; x < width; x++) {
        const offset = Math.floor(x * hop);
        for (let i = 0; i < size; i++) {
          re[i] = (samples[offset + i] ?? 0) * (window[i] as number);
          im[i] = 0;
        }
        fft(re, im);
        for (let y = 0; y < height; y++) {
          const bin = Math.min(bins - 1, Math.floor(((height - 1 - y) / height) * bins));
          const power = (re[bin] as number) ** 2 + (im[bin] as number) ** 2;
          const db = 10 * Math.log10(power / (size * size) + 1e-12);
          const [r, g, b] = heat((db + 96) / 62);
          const at = (y * width + x) * 4;
          image.data[at] = r;
          image.data[at + 1] = g;
          image.data[at + 2] = b;
          image.data[at + 3] = 255;
        }
      }
      ctx.putImageData(image, 0, 0);
      const png = canvas.toDataURL("image/png");
      if (png.startsWith("data:image/png")) url = png;
    }
  } catch {
    url = fallback;
  }
  spectrograms.set(id, url);
  return url;
}

const audioUrls = new Map<string, string>();

/** The demo clip of one detection id as a WAV blob URL, generated once. */
export function chirpAudio(id = "0"): string {
  const cached = audioUrls.get(id);
  if (cached) return cached;
  const samples = synthClip(id);
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(44 + i * 2, Math.round(v * 32767), true);
  }
  const url = URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
  audioUrls.set(id, url);
  return url;
}

/** The demo's answer to `birdnet_go/media/sign` for one path. */
export function demoMediaUrl(path: string): string {
  const match = /\/media\/(species|spectrogram|audio)\/(.+)$/.exec(path);
  if (!match) return path;
  const [, kind, ident = ""] = match;
  if (kind === "species") return speciesPlate(decodeURIComponent(ident));
  if (kind === "spectrogram") return spectrogram(ident);
  return chirpAudio(ident);
}
