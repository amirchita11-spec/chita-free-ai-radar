// S-097 (step 2): machine data files and pages without a feed are compared with the previous run, like the
// official pages (SPEC §6 ح+: "a new offer = the difference with the previous run"). Each entry becomes one line;
// an optional line filter keeps only the lines that can be free (price 0, ":free", is_free ...).
import { normalizePageText } from "./official.js";

const LINE_MAX = 600;

function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x));
}

/** The biggest list inside a JSON document (top level or one level down), as lines; else one line per key. */
export function jsonLines(j: unknown): string[] {
  if (Array.isArray(j)) return j.map((x) => stable(x));
  if (!j || typeof j !== "object") return [stable(j)];
  const o = j as Record<string, unknown>;
  let best: unknown[] | null = null;
  for (const v of Object.values(o)) if (Array.isArray(v) && v.length >= 3 && (!best || v.length > best.length)) best = v;
  if (best) return best.map((x) => stable(x));
  const entries = Object.entries(o);
  // A map of many objects (models.dev, litellm): one line per key.
  return entries.map(([k, v]) => `${k} ${stable(v)}`);
}

export function dataLines(text: string, format: "json" | "text" | "html", lineFilter: string | undefined, maxChars: number): string {
  let lines: string[];
  if (format === "json") {
    try { lines = jsonLines(JSON.parse(text)); } catch { lines = text.split("\n"); }
  } else if (format === "html") {
    lines = normalizePageText(text, Number.MAX_SAFE_INTEGER).split("\n");
  } else lines = text.split("\n");
  lines = lines.map((l) => l.replace(/\s+/g, " ").trim().slice(0, LINE_MAX)).filter((l) => l.length > 1);
  if (lineFilter) { const re = new RegExp(lineFilter, "i"); lines = lines.filter((l) => re.test(l)); }
  return [...new Set(lines)].join("\n").slice(0, maxChars);
}
