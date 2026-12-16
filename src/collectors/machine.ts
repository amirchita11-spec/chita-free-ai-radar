// Group ح: machine-readable model lists (SPEC §6 ح, D-048).
import type { Draft } from "../lib/types.js";
import { oneLine } from "./text.js";

const isZero = (v: unknown) => v !== null && v !== undefined && v !== "" && Number(v) === 0;

interface OpenRouterModel { id?: string; name?: string; description?: string; pricing?: { prompt?: unknown; completion?: unknown } }

/** Only models whose input AND output prices are both exactly zero. */
export function openRouterFree(json: string): Draft[] {
  const data = (JSON.parse(json) as { data?: OpenRouterModel[] }).data ?? [];
  return data
    .filter((m) => m.id && isZero(m.pricing?.prompt) && isZero(m.pricing?.completion))
    .map((m) => {
      const url = `https://openrouter.ai/${m.id}`;
      return { url, title: oneLine(m.name ?? m.id ?? "", 120), text: oneLine(m.description ?? "", 600), published_at: null, links: [url], event_id: m.id, provider: "openrouter", official_url: url };
    });
}

interface MdModel { id?: string; name?: string; description?: string; cost?: { input?: unknown; output?: unknown } }
interface MdProvider { id?: string; name?: string; doc?: string; api?: string; models?: Record<string, MdModel> }

export function modelsDevFree(json: string, excludePatterns: string[], excludeIds: string[]): Draft[] {
  const d = JSON.parse(json) as Record<string, MdProvider>;
  const pats = excludePatterns.map((p) => new RegExp(p, "i"));
  const out: Draft[] = [];
  for (const [pid, p] of Object.entries(d)) {
    if (excludeIds.includes(pid) || pats.some((re) => re.test(pid))) continue;
    for (const [mid, m] of Object.entries(p.models ?? {})) {
      if (!isZero(m.cost?.input) || !isZero(m.cost?.output)) continue;
      const doc = p.doc && /^https?:\/\//.test(p.doc) ? p.doc : `https://models.dev/`;
      out.push({
        url: doc,
        title: oneLine(`${p.name ?? pid}: ${m.name ?? mid}`, 160),
        text: oneLine(m.description ?? "", 600),
        published_at: null,
        links: [doc],
        event_id: `${pid}/${mid}`,
        provider: pid,
        official_url: p.doc && /^https?:\/\//.test(p.doc) ? p.doc : undefined,
      });
    }
  }
  return out;
}
