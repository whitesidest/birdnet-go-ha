/**
 * Card strings (architecture.md §15.6).
 *
 * Every JSON file under `languages/<lang>/` is bundled and deep-merged into
 * one tree per language, so each card owns its own file (`species.json`,
 * ...) and nobody edits a shared one. Files namespace their keys themselves:
 * `common.json` holds `common.*`, `state.*`, `error.*`, `editor.*` and
 * `cards.*`; a card file holds `card.<name>.*`.
 *
 *   localize(hass, "card.species.title")
 *   localize(hass, "state.offline_since", { time: "12 minutes ago" })
 *
 * The language follows `hass.locale.language` (then `hass.language`), falls
 * back from `pt-BR` to `pt`, then to English, then to the key itself.
 */
import type { HomeAssistant } from "../types/ha";

type Tree = { [key: string]: string | Tree };

const modules = import.meta.glob<{ default: Tree }>("./languages/*/*.json", { eager: true });

function deepMerge(target: Tree, source: Tree): Tree {
  for (const [key, value] of Object.entries(source)) {
    const existing = target[key];
    if (typeof value === "object" && typeof existing === "object") {
      deepMerge(existing, value);
    } else {
      target[key] = typeof value === "object" ? deepMerge({}, value) : value;
    }
  }
  return target;
}

const languages: Record<string, Tree> = {};
for (const [path, mod] of Object.entries(modules)) {
  const match = /\.\/languages\/([^/]+)\//.exec(path);
  if (!match?.[1]) continue;
  const lang = match[1].toLowerCase();
  languages[lang] = deepMerge(languages[lang] ?? {}, mod.default);
}

const FALLBACK = "en";

function lookup(tree: Tree | undefined, key: string): string | undefined {
  let node: string | Tree | undefined = tree;
  for (const part of key.split(".")) {
    if (node === undefined || typeof node === "string") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

/** Candidate language trees for a language tag, most specific first. */
function candidates(language: string | undefined): string[] {
  const out: string[] = [];
  if (language) {
    const lower = language.toLowerCase();
    out.push(lower);
    const base = lower.split(/[-_]/)[0];
    if (base && base !== lower) out.push(base);
  }
  out.push(FALLBACK);
  return out;
}

export type LocalizeVars = Record<string, string | number>;

/** The language `localize` will use for this `hass`. */
export function languageOf(hass: Pick<HomeAssistant, "locale" | "language"> | undefined): string {
  return (
    hass?.locale?.language ??
    hass?.language ??
    (typeof navigator !== "undefined" ? navigator.language : FALLBACK)
  );
}

/** Look up a string. `{name}` placeholders are replaced from `vars`. */
export function localize(
  hass: Pick<HomeAssistant, "locale" | "language"> | undefined,
  key: string,
  vars?: LocalizeVars,
): string {
  let text: string | undefined;
  for (const lang of candidates(languageOf(hass))) {
    text = lookup(languages[lang], key);
    if (text !== undefined) break;
  }
  if (text === undefined) return key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole,
  );
}

/** Whether a key exists in English (for optional strings). */
export function hasKey(key: string): boolean {
  return lookup(languages[FALLBACK], key) !== undefined;
}
