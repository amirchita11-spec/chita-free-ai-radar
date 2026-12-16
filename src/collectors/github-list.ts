// Group الف: curated GitHub lists, read as raw README (SPEC §6).
import type { Draft } from "../lib/types.js";
import { oneLine } from "./text.js";

const SKIP_HOSTS = /(^|\.)(shields\.io|img\.shields\.io|badgen\.net|star-history\.com|api\.star-history\.com)$/i;

export function parseMarkdownList(md: string, repo: string): Draft[] {
  const out: Draft[] = [];
  const seen = new Set<string>();
  const selfPrefix = `https://github.com/${repo.toLowerCase()}`;
  for (const rawLine of md.split(/\r?\n/)) {
    const line = rawLine.trim();
    const isItem = /^([-*+]|\d+[.)])\s+/.test(line) || line.startsWith("|");
    if (!isItem || /^\|?\s*:?-{3,}/.test(line)) continue;
    const links: { text: string; url: string }[] = [];
    for (const m of line.matchAll(/(!?)\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)) {
      if (m[1] === "!") continue; // image
      links.push({ text: m[2] ?? "", url: m[3] ?? "" });
    }
    if (links.length === 0) {
      for (const m of line.matchAll(/https?:\/\/[^\s)|>\]<"']+/g)) links.push({ text: "", url: m[0] });
    }
    const usable = links.map((l) => ({ ...l, url: l.url.replace(/[`'".,;:!?*_]+$/, "") })).filter((l) => {
      try {
        const u = new URL(l.url);
        if (SKIP_HOSTS.test(u.hostname)) return false;
        if (l.url.toLowerCase().startsWith(selfPrefix)) return false;
        return true;
      } catch { return false; }
    });
    const first = usable[0];
    if (!first || seen.has(first.url)) continue;
    seen.add(first.url);
    const plain = line
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[|*_`#>]/g, " ");
    const cells = line.startsWith("|") ? line.split("|").map((c) => c.trim()).filter(Boolean) : [];
    const firstCell = (cells[0] ?? "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "").trim();
    const title = oneLine(first.text.replace(/[*_`]/g, "") || firstCell || plain, 120);
    out.push({ url: first.url, title, text: oneLine(plain, 400), published_at: null, links: usable.map((l) => l.url) });
  }
  return out;
}
