// س-۱۳۴ (step 3a; answer 95, manager 2026-12-26 00:55): unofficial bridges that repost a company's X posts.
// Conditions: a bridge is only an early warning, never evidence; a card that came only from bridges is complete only
// with the company's own official page; a bridge that said something the official page did not confirm, or posted a
// suspicious link, is switched off by itself and named (by its opaque id) in the next report; a bridge silent for 14
// days is switched off by itself. The bridges' names and addresses live only in the sealed list (config/bridges.enc,
// key from the repo secret); this code knows only the opaque ids (ub-NN).
import { readFile } from "node:fs/promises";
import type { BridgeOffCode, Draft, SourceConfig, SourceState } from "./lib/types.js";
import { hasVaultKey, unseal } from "./lib/vault.js";
import { hostOf } from "./lib/url.js";
import type { Candidate } from "./ai/types.js";

export const BRIDGE_LIST_URL = new URL("../../config/bridges.enc", import.meta.url);
export const BRIDGE_ID = /^ub-\d{2}$/;
export const BRIDGE_SILENT_DAYS = 14;
export const BRIDGE_FLAG = "bridge_unofficial";
/** Gate line of a card that came only from bridges and has no official read yet. */
export const BRIDGE_GATE_FA = "تأیید از صفحه‌ی رسمی (هشدار پل)";
const OFFICIAL_GATE_FA = "صفحه‌ی رسمی خود شرکت";

/** One sealed entry. */
export interface BridgeEntry {
  id: string; // ub-NN
  company: string;
  provider: string; // the company's own main domain
  collector: "bsky_feed" | "feed" | "telegram"; // س-۱۴۱: a public Telegram channel as an alarm (web preview), many companies: brand/official_hosts empty
  url: string;
  names: string[]; // every name or address part that must never appear unsealed
  brand: string[]; // brand words: a link host carrying one of them must be on official_hosts
  official_hosts: string[];
}
export interface BridgeList { at: string; bridges: BridgeEntry[] }

export function bridgeSources(list: BridgeList | null): SourceConfig[] {
  if (!list) return [];
  return list.bridges.map((b) => {
    if (!BRIDGE_ID.test(b.id)) throw new Error("bridge ids must be opaque (ub-NN)");
    return {
      id: b.id, group: "he", type: b.collector === "bsky_feed" ? "bsky_account" : b.collector === "telegram" ? "telegram_channel" : "feed", collector: b.collector, url: b.url, weight: 1,
      enabled: true, needs_bypass: false, provider: b.provider, schedule: "hourly", trial: true, trial_since: list.at.slice(0, 10),
      max_bytes: 500000, sensitive: true, lead_only: true, low_trust: true, paced: true,
      bridge: { brand: b.brand, official_hosts: b.official_hosts },
    } satisfies SourceConfig;
  });
}

export const bridgeNames = (list: BridgeList | null): string[] => [...new Set((list?.bridges ?? []).flatMap((b) => b.names).filter((n) => n.trim().length >= 4))];

/** The sealed list; null without the secret's vault key or without the file. */
export async function loadBridgeList(secret: string | undefined, path: URL | string = BRIDGE_LIST_URL): Promise<BridgeList | null> {
  if (!hasVaultKey(secret)) return null;
  let line = "";
  try { line = (await readFile(path, "utf8")).trim(); } catch { return null; }
  if (!line) return null;
  return unseal<BridgeList>(line, secret);
}

const ipHost = (h: string) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(h) || h.includes(":");
const onHost = (h: string, list: string[]) => list.some((x) => h === x || h.endsWith(`.${x}`));

/** A link is suspicious when its host is punycode, a bare IP, or carries the company's brand word without being one
 * of the company's own hosts (a look-alike). Ordinary third-party links (news, video) are not suspicious. */
export function suspiciousLink(url0: string, b: NonNullable<SourceConfig["bridge"]>): boolean {
  // a link cut by the bridge ("https://www.…") is not judged; trailing punctuation of the sentence is dropped
  if (/[…]|\.\.\.$/.test(url0)) return false;
  const url = url0.replace(/[.,;:!?'"»)\]]+$/, "");
  const rawHost = url.match(/^https?:\/\/([^/?#:]+)/i)?.[1]?.toLowerCase() ?? "";
  if (rawHost.split(".").some((l) => l.startsWith("xn--"))) return true; // punycode, even when not valid
  const h = hostOf(url)?.toLowerCase().replace(/\.$/, "");
  if (!h || !h.includes(".") || h.split(".").some((l) => !l)) return false;
  if (h.split(".").some((l) => l.startsWith("xn--")) || ipHost(h)) return true;
  if (onHost(h, b.official_hosts)) return false;
  const labels = h.split(".");
  return b.brand.some((w) => labels.some((l) => l.includes(w.toLowerCase())));
}

/** Newest post time: the newest of this read and the one stored before. */
export function newestPost(drafts: Draft[], prev: string | null | undefined): string | null {
  let best = prev ? Date.parse(prev) : NaN;
  for (const d of drafts) { const t = d.published_at ? Date.parse(d.published_at) : NaN; if (Number.isFinite(t) && !(t <= best)) best = t; }
  return Number.isFinite(best) ? new Date(best).toISOString() : null;
}

export const isSilent = (newest: string | null | undefined, now: Date, days = BRIDGE_SILENT_DAYS): boolean =>
  !!newest && now.getTime() - Date.parse(newest) > days * 86_400_000;

/** What one bridge read means: off (with why) or the drafts that go on, each flagged as an early warning. */
export function judgeBridgeRead(src: SourceConfig, st: SourceState, drafts: Draft[], now: Date): { off: BridgeOffCode | null; drafts: Draft[] } {
  if (!src.bridge) return { off: null, drafts };
  st.newest_post = newestPost(drafts, st.newest_post);
  const linksOf = (d: Draft) => [...d.links, ...(`${d.title}\n${d.text}`.match(/https?:\/\/[^\s"'<>)\]]+/g) ?? [])];
  if (drafts.some((d) => linksOf(d).some((l) => suspiciousLink(l, src.bridge!)))) return { off: "suspicious_link", drafts: [] };
  if (isSilent(st.newest_post, now)) return { off: "silent_14d", drafts: [] };
  return { off: null, drafts: drafts.map((d) => ({ ...d, flags: [...new Set([...(d.flags ?? []), BRIDGE_FLAG])] })) };
}

export const onlyFromBridges = (c: Pick<Candidate, "sources">): boolean => !!c.sources?.length && c.sources.every((s) => BRIDGE_ID.test(s));

/** Gate rule: a card that came only from bridges needs an official read on the company's own site. */
export function bridgeGateMissing(c: Pick<Candidate, "sources" | "official_read_at">): string[] {
  // س-۱۴۲: the manager's own offers channel ("ax-own") is an alarm too: never enough on its own
  const alarmsOnly = !!c.sources?.length && c.sources.every((s) => BRIDGE_ID.test(s) || s === "ax-own");
  return alarmsOnly && !c.official_read_at ? [BRIDGE_GATE_FA] : [];
}

/** Bridges whose claim the official page did not confirm: a card only bridges reported, read deeply on the official
 * side, that still misses the company's own official page or the official confirmation. */
export function unconfirmedBridges(offers: { card: Candidate }[], missing: (c: Candidate) => string[]): string[] {
  const out = new Set<string>();
  for (const { card } of offers) {
    if (!onlyFromBridges(card) || !card.deep_at) continue;
    const m = missing(card);
    if (m.includes(OFFICIAL_GATE_FA) || m.includes(BRIDGE_GATE_FA)) for (const s of card.sources) out.add(s);
  }
  return [...out].sort();
}

/** Switches a bridge off in its state (kept until the config is changed by hand). */
export function switchOff(st: SourceState, code: BridgeOffCode, at: string): void {
  st.bridge_off = { code, at };
  st.state = "disabled_auto";
  st.disabled_reason = `bridge off: ${code} (answer 95)`;
  st.retry_after = null;
}
