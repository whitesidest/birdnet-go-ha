/**
 * Stand-in media for the demo page: generated species plates and
 * spectrograms (SVG data URLs) and a short synthetic chirp (WAV blob URL),
 * so the page loads nothing from any host.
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

/** A field-guide plate: soft tone, a bird glyph and the species initials. */
export function speciesPlate(scientificName: string): string {
  const hue = hashOf(scientificName) % 360;
  const initials = scientificName
    .split(" ")
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
      <rect width="96" height="96" fill="hsl(${hue} 32% 78%)"/>
      <path transform="translate(24 18) scale(2)" fill="hsl(${hue} 30% 38%)"
        d="M23 11.1L20.9 10.8L20 9L18.1 6.6C17.6 6 16.9 5.6 16.1 5.6C15 5.6 14 6.3 13.7 7.4L12.2 12.7L4.7 14.2C4 14.4 3.5 15 3.5 15.7C3.5 16.4 4.1 17 4.8 17H9.2L7.6 21H9.6L11.2 17H14.6L16.5 13.9C17.4 13.6 18.6 13.2 19.4 12.6L23 11.1Z"/>
      <text x="88" y="88" text-anchor="end" font-family="sans-serif" font-size="12"
        fill="hsl(${hue} 30% 30%)">${initials}</text>
    </svg>`,
  );
}

/** A plausible sonogram: a few harmonic chirps over faint noise. */
export function spectrogram(id: string): string {
  let seed = hashOf(id);
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const marks: string[] = [];
  for (let i = 0; i < 260; i++) {
    marks.push(
      `<rect x="${(rand() * 400).toFixed(1)}" y="${(rand() * 100).toFixed(1)}" width="2" height="1.5" opacity="${(rand() * 0.25).toFixed(2)}"/>`,
    );
  }
  const calls = 3 + Math.floor(rand() * 4);
  for (let c = 0; c < calls; c++) {
    const x = 30 + c * (340 / calls) + rand() * 20;
    const y = 30 + rand() * 30;
    const w = 25 + rand() * 30;
    for (let k = 0; k < 3; k++) {
      marks.push(
        `<path d="M${x.toFixed(1)} ${(y + k * 14).toFixed(1)} q ${(w / 2).toFixed(1)} -${(14 + rand() * 10).toFixed(1)} ${w.toFixed(1)} ${(4 + rand() * 6).toFixed(1)}" stroke-width="${3 - k}" fill="none" stroke="currentColor" opacity="${(0.9 - k * 0.25).toFixed(2)}"/>`,
      );
    }
  }
  return svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100" preserveAspectRatio="none" color="#1b1b1b" fill="#1b1b1b">
      <rect width="400" height="100" fill="#f4f4f2"/>${marks.join("")}
    </svg>`,
  );
}

let chirp: string | undefined;

/** A 1.5 s synthetic chirp as a WAV blob URL, generated once. */
export function chirpAudio(): string {
  if (chirp) return chirp;
  const rate = 16000;
  const samples = Math.floor(rate * 1.5);
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples * 2, true);
  let phase = 0;
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const local = t % 0.3;
    const freq = 2600 + 1800 * Math.sin(local * 22);
    phase += (2 * Math.PI * freq) / rate;
    const envelope = local < 0.18 ? Math.sin((local / 0.18) * Math.PI) : 0;
    view.setInt16(44 + i * 2, Math.round(Math.sin(phase) * envelope * 0.3 * 32767), true);
  }
  chirp = URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
  return chirp;
}

/** The demo's answer to `birdnet_go/media/sign` for one path. */
export function demoMediaUrl(path: string): string {
  const match = /\/media\/(species|spectrogram|audio)\/(.+)$/.exec(path);
  if (!match) return path;
  const [, kind, ident = ""] = match;
  if (kind === "species") return speciesPlate(decodeURIComponent(ident));
  if (kind === "spectrogram") return spectrogram(ident);
  return chirpAudio();
}
