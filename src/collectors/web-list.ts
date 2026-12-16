// Group ب: listing sites. Items are anchors matching the source's link patterns (D-054 cap).
import type { Draft } from "../lib/types.js";
import { decodeEntities, htmlToText, oneLine } from "./text.js";
import { hostMatches } from "../lib/url.js";

export function parseListingPage(html: string, baseUrl: string, patterns: string[], excludedHosts: string[], max: number): Draft[] {
  const baseHost = new URL(baseUrl).hostname.replace(/^www\./, "");
  const regexes = patterns.filter((p) => p !== "external").map((p) => new RegExp(p, "i"));
  const wantExternal = patterns.includes("external");
  const out: Draft[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<a\b([^>]*?)href\s*=\s*"([^"]+)"([^>]*)>([\s\S]*?)<\/a>/gi)) {
    if (out.length >= max) break;
    let abs: URL;
    try { abs = new URL(decodeEntities(m[2] ?? ""), baseUrl); } catch { continue; }
    if (abs.protocol !== "http:" && abs.protocol !== "https:") continue;
    const host = abs.hostname.replace(/^www\./, "");
    const external = host !== baseHost && !host.endsWith("." + baseHost);
    const href = abs.toString();
    const ok = (wantExternal && external && !hostMatches(host, excludedHosts)) || regexes.some((re) => re.test(href));
    if (!ok) continue;
    const key = href.replace(/#.*$/, "");
    if (seen.has(key)) continue;
    const title = oneLine(htmlToText(m[4] ?? ""), 120);
    if (title.length < 2) continue;
    seen.add(key);
    out.push({ url: href, title, text: title, published_at: null, links: [href] });
  }
  return out;
}
