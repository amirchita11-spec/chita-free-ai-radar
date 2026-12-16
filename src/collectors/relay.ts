// Group ج: the free-relays directory renders its cards from embedded page data, not plain links.
// Each card → one lead; every item from group ج carries the relay_hub flag (D-022: warning section only).
import type { Draft } from "../lib/types.js";
import { oneLine } from "./text.js";

export function parseRelayCards(html: string, baseUrl: string, max: number): Draft[] {
  const flat = html.replace(/\\"/g, '"');
  const out: Draft[] = [];
  const seen = new Set<string>();
  for (const chunk of flat.split('"className":"fr-card"').slice(1)) {
    if (out.length >= max) break;
    const pick = (cls: string) => chunk.match(new RegExp(`"className":"${cls}","children":"([^"]{1,400})"`))?.[1];
    const id = chunk.match(/"href":"\/free-relays\/(\d+)"/)?.[1];
    const name = pick("fr-name-text");
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const host = pick("fr-host");
    const summary = pick("fr-summary") ?? "";
    const url = new URL(`/free-relays/${id}`, baseUrl).toString();
    const links = host && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ? [`https://${host.toLowerCase()}`] : [];
    out.push({ url, title: oneLine(name, 120), text: oneLine([name, host, summary].filter(Boolean).join(" — "), 600), published_at: null, links });
  }
  return out;
}
