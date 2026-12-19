// Step 3 (SPEC §6 sensitive sources, §10 rules 9 and 14; S-098). The three sensitive groups (lead only, resource-box
// watch, full avoid) are never written in this public repository: they come from the repo secret RADAR_SENSITIVE.
// Lead-only and resource-box sources get opaque ids; their names and addresses are scrubbed from everything stored
// or shown. Avoid-list sources are never read; a lead that points to one is dropped and counted.
import { createHash } from "node:crypto";
import type { SourceConfig } from "./types.js";

export interface Sensitive {
  sources: SourceConfig[];
  avoid: RegExp[];
  names: string[];
  /** س-۱۰۸: the patterns that may switch a source off (the secret's avoid list only, never the hunt's automatic avoids). */
  sourceAvoid?: RegExp[];
}
export const EMPTY_SENSITIVE: Sensitive = { sources: [], avoid: [], names: [] };
export const SCRUBBED_FA = "[حذف‌شده]";

interface RawSensitive { sources?: SourceConfig[]; avoid?: string[]; names?: string[]; vault_key?: string }

export function parseSensitive(json: string | undefined): Sensitive {
  if (!json || !json.trim()) return EMPTY_SENSITIVE;
  const r = JSON.parse(json) as RawSensitive;
  const sources = (r.sources ?? []).map((s) => ({ ...s, sensitive: true, lead_only: true, trial: s.trial ?? true }));
  for (const s of sources) {
    if (!/^(lx|bx)-\d+$/.test(s.id)) throw new Error("sensitive source ids must be opaque (lx-NN / bx-NN)");
    if (s.group === "box" && !boxUrlAllowed(s)) throw new Error(`resource-box source ${s.id} must read only README, data files, file lists or commit feeds (rule 14)`);
  }
  return { sources, avoid: (r.avoid ?? []).map((p) => new RegExp(p, "i")), names: (r.names ?? []).filter((n) => n.trim().length >= 4) };
}

/** Rule 14: from resource-box tools only the README, data files, the file list and the commit feed — never code. */
export function boxUrlAllowed(s: SourceConfig): boolean {
  if (s.collector === "github_list") return true;
  if (s.collector === "feed") return /\/commits(?:\/[^?#]+)?\.atom$/i.test(s.url) && !/\/(releases|archive|zipball|tarball)\//i.test(s.url);
  if (s.collector === "data_diff") return /\/git\/trees\/|\.(?:json|ya?ml|toml|md)$/i.test(new URL(s.url).pathname);
  return false;
}

export const isAvoided = (url: string, s: Sensitive): boolean => s.avoid.some((re) => re.test(url));

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Removes every sensitive name and every avoid-list address from a text. */
export function scrub(text: string, s: Sensitive): string {
  if (!s.names.length && !s.avoid.length) return text;
  let out = text.replace(/https?:\/\/[^\s"'<>)\]]+/g, (u) => (isAvoided(u, s) || s.names.some((n) => u.toLowerCase().includes(n.toLowerCase())) ? SCRUBBED_FA : u));
  for (const n of s.names) out = out.replace(new RegExp(esc(n), "gi"), SCRUBBED_FA);
  return out;
}

/** True when a text still holds a sensitive name or an avoid-list address (output guard for site and Telegram). */
export function leaksSensitive(text: string, s: Sensitive): boolean {
  const low = text.toLowerCase();
  if (s.names.some((n) => low.includes(n.toLowerCase()))) return true;
  return (text.match(/https?:\/\/[^\s"'<>)\]]+|(?:t\.me|github\.com)\/[^\s"'<>)\]]+/g) ?? []).some((u) => isAvoided(u, s));
}

/** Opaque stand-in for the address of a post from a sensitive source (dedupe still works, nothing is revealed). */
export const opaqueUrl = (url: string) => `https://lead.invalid/${createHash("sha1").update(url).digest("hex").slice(0, 16)}`;
