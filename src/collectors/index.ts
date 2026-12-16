// Phase 2 pipeline: collect → normalize → dedupe (two levels). Each source runs on its own;
// one failing source never stops the others (builder rule 7).
import { createHash } from "node:crypto";
import type { CollectSettings, CollectSummary, Draft, RawItem, SourceConfig, SourceState, SourcesFile } from "../lib/types.js";
import { AntiBotError, BlockedUrlError, type Net } from "../lib/net.js";
import { cleanUrl, hostMatches, hostOf, isPublicUrl, normalizeKey } from "../lib/url.js";
import { mask } from "../lib/mask.js";
import { parseMarkdownList } from "./github-list.js";
import { parseListingPage } from "./web-list.js";
import { parseTelegramPreview } from "./telegram.js";
import { changeFeedToDrafts, feedToDrafts } from "./feed.js";
import { modelsDevFree, openRouterFree } from "./machine.js";

export const sha = (s: string, n = 20) => createHash("sha1").update(s).digest("hex").slice(0, n);
const DAY = 86_400_000;

/** seen index: hash of a key → first-seen date (YYYY-MM-DD). D-051. */
export type SeenIndex = Record<string, string>;
export interface GroupEntry { first_seen: string; last_seen: string; count: number; sources: string[]; items: string[] }
export type GroupIndex = Record<string, GroupEntry>;

export async function runCollector(src: SourceConfig, s: CollectSettings, net: Net): Promise<Draft[]> {
  const max = src.max_items ?? s.default_max_items;
  switch (src.collector) {
    case "github_list": {
      const repo = src.repo ?? new URL(src.url).pathname.replace(/^\/+|\/+$/g, "");
      const headers: Record<string, string> = { accept: "application/vnd.github.raw+json" };
      const tok = process.env.GITHUB_TOKEN;
      if (tok) headers.authorization = `Bearer ${tok}`; // api.github.com only; never logged
      const r = await net.fetchText(`https://api.github.com/repos/${repo}/readme`, { headers });
      return parseMarkdownList(r.text, repo);
    }
    case "web_list": {
      const r = await net.fetchText(src.url, { headers: { accept: "text/html" } });
      return parseListingPage(r.text, r.url, src.link_patterns ?? ["external"], s.official_key_excluded_hosts, max);
    }
    case "telegram": {
      const r = await net.fetchText(src.url, { headers: { accept: "text/html" } });
      const drafts = parseTelegramPreview(r.text);
      if (drafts.length === 0 && !/tgme_channel_info|tgme_widget_message/.test(r.text)) throw new Error("no public preview for this channel");
      return drafts;
    }
    case "feed":
      return feedToDrafts((await net.fetchText(src.url, { headers: { accept: "application/rss+xml, application/atom+xml, text/xml" } })).text);
    case "change_feed":
      return changeFeedToDrafts((await net.fetchText(src.url, { headers: { accept: "application/rss+xml, text/xml" } })).text, s.event_prefixes);
    case "openrouter_models":
      return openRouterFree((await net.fetchText(src.url, { headers: { accept: "application/json" } })).text);
    case "models_dev":
      return modelsDevFree((await net.fetchText(src.url, { headers: { accept: "application/json" } })).text, s.models_dev_exclude_provider_patterns, s.models_dev_exclude_providers);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error(`source timeout after ${ms} ms`)), ms); })]).finally(() => clearTimeout(t));
}

function freshState(src: SourceConfig, prev?: SourceState): SourceState {
  return {
    group: src.group, type: src.type, enabled: src.enabled,
    state: prev?.state ?? "ok", disabled_reason: prev?.disabled_reason ?? null, waiting_label: src.waiting_label ?? null,
    needs_bypass: prev?.needs_bypass ?? src.needs_bypass, recent: prev?.recent ?? [],
    last_attempt: prev?.last_attempt ?? null, last_ok: prev?.last_ok ?? null, fail_count: prev?.fail_count ?? 0,
    retry_after: prev?.retry_after ?? null, last_error: prev?.last_error ?? null, last_count: 0, last_new: 0, duration_ms: 0,
  };
}

/** D-058: a watched source that failed in more than half of its runs inside the window gets needs_bypass. */
export function checkInstability(st: SourceState, s: CollectSettings, now: Date): void {
  const cut = now.getTime() - s.instability_window_hours * 3_600_000;
  st.recent = [...st.recent.filter((r) => Date.parse(r.at) >= cut), { at: now.toISOString(), ok: st.state === "ok" }];
  const fails = st.recent.filter((r) => !r.ok).length;
  if (st.recent.length >= s.instability_min_attempts && fails * 2 > st.recent.length && st.state !== "needs_bypass") {
    st.state = "needs_bypass"; st.needs_bypass = true;
    st.disabled_reason = `unstable: failed ${fails} of ${st.recent.length} runs in ${s.instability_window_hours} h; waits for phase 3 bypass`;
    st.retry_after = new Date(now.getTime() + s.retry_disabled_after_days * DAY).toISOString();
  }
}

/** Whether a source is attempted this run (D-025, D-046, D-047). */
export function shouldAttempt(src: SourceConfig, st: SourceState, now: Date): boolean {
  if (!src.enabled) return false;
  if ((st.state === "disabled_auto" || st.state === "needs_bypass") && st.retry_after && Date.parse(st.retry_after) > now.getTime()) return false;
  return true;
}

export interface CollectResult {
  items: RawItem[];
  states: Record<string, SourceState>;
  summary: CollectSummary;
  seen: SeenIndex;
  groups: GroupIndex;
}

export interface CollectOptions {
  now: Date;
  seen: SeenIndex;
  groups: GroupIndex;
  prevStates: Record<string, SourceState>;
  breakSource?: string | null;
}

export async function collectAll(cfg: SourcesFile, net: Net, opts: CollectOptions): Promise<CollectResult> {
  const s = cfg.settings;
  const now = opts.now;
  const iso = now.toISOString();
  const day = iso.slice(0, 10);
  const states: Record<string, SourceState> = {};
  const perSource: { src: SourceConfig; drafts: Draft[] }[] = [];

  const sources = cfg.sources.map((src) =>
    opts.breakSource && src.id === opts.breakSource ? { ...src, url: `https://broken-source-test.invalid/${src.id}`, repo: "broken-source-test/does-not-exist-404", enabled: true } : src,
  );
  if (opts.breakSource && !sources.some((x) => x.id === opts.breakSource)) throw new Error(`unknown source for break test: ${opts.breakSource}`);

  await Promise.all(sources.map(async (src) => {
    const st = freshState(src, opts.prevStates[src.id]);
    states[src.id] = st;
    if (!src.enabled) {
      st.state = "disabled_manual"; st.disabled_reason = src.disabled_reason ?? "disabled in config"; return;
    }
    if (!shouldAttempt(src, st, now)) return; // keeps disabled_auto / needs_bypass until retry_after
    const t0 = Date.now();
    st.last_attempt = iso;
    try {
      const target = src.collector === "github_list" ? "https://api.github.com/" : src.url;
      if (!isPublicUrl(target)) throw new BlockedUrlError("blocked non-public source URL");
      const drafts = await withTimeout(runCollector(src, s, net), s.source_timeout_ms);
      perSource.push({ src, drafts });
      st.state = "ok"; st.last_ok = iso; st.fail_count = 0; st.retry_after = null; st.last_error = null;
      st.needs_bypass = false; st.disabled_reason = null; st.last_count = drafts.length;
    } catch (err) {
      const msg = mask(err instanceof Error ? `${err.name}: ${err.message}` : String(err)).slice(0, 300);
      st.last_error = msg;
      if (err instanceof AntiBotError && !s.bypass_available) {
        // D-047: anti-bot only → label, move to phase 3, not counted as a failure.
        st.state = "needs_bypass"; st.needs_bypass = true;
        st.disabled_reason = "anti-bot wall; waits for phase 3 bypass";
        st.retry_after = new Date(now.getTime() + s.retry_disabled_after_days * DAY).toISOString();
      } else {
        st.fail_count += 1;
        if (st.fail_count >= s.auto_disable_after) {
          st.state = "disabled_auto";
          st.disabled_reason = `${st.fail_count} consecutive failures`;
          st.retry_after = new Date(now.getTime() + s.retry_disabled_after_days * DAY).toISOString();
        } else st.state = "failing";
      }
    } finally {
      st.duration_ms = Date.now() - t0;
      if (src.watch_instability) checkInstability(st, s, now);
    }
  }));

  // Normalize + dedupe in config order, so results are deterministic.
  const order = new Map(sources.map((x, i) => [x.id, i]));
  perSource.sort((a, b) => (order.get(a.src.id) ?? 0) - (order.get(b.src.id) ?? 0));

  const seen: SeenIndex = { ...opts.seen };
  const groups: GroupIndex = structuredClone(opts.groups);
  const items: RawItem[] = [];
  const byGroup: CollectSummary["by_group"] = {};
  const ce = { total: 0, new_free: 0, needs_recheck: 0, unknown: 0, unknown_pct: 0 };
  let rawTotal = 0, dup = 0, expansions = 0;
  const shortCache = new Map<string, string | null>();
  const touched = new Set<string>();

  async function officialKey(src: SourceConfig, d: Draft): Promise<string | null> {
    const srcHost = hostOf(src.url);
    const cands = d.official_url ? [d.official_url] : [d.url, ...d.links];
    for (const raw of cands) {
      let u = cleanUrl(raw, s.strip_params);
      if (!u || !isPublicUrl(u)) continue; // rule 7: never use or request internal addresses
      let h = hostOf(u);
      if (!h) continue;
      if (hostMatches(h, s.short_link_hosts)) {
        if (!shortCache.has(u)) {
          if (expansions >= s.max_short_link_expansions) { shortCache.set(u, null); }
          else {
            expansions++;
            try { shortCache.set(u, cleanUrl(await net.resolveFinal(u), s.strip_params)); } catch { shortCache.set(u, null); }
          }
        }
        const fin = shortCache.get(u);
        if (!fin || !isPublicUrl(fin)) continue;
        u = fin; h = hostOf(u);
        if (!h || hostMatches(h, s.short_link_hosts)) continue;
      }
      if (hostMatches(h, s.official_key_excluded_hosts)) continue;
      if (!d.official_url && srcHost && h === srcHost) continue; // a listing site is never its own items' official page
      return normalizeKey(u);
    }
    return null;
  }

  for (const { src, drafts } of perSource) {
    const st = states[src.id]!;
    const g = (byGroup[src.group] ??= { raw: 0, new: 0 });
    for (const d of drafts) {
      rawTotal++; g.raw++;
      if (d.event_kind) { ce.total++; ce[d.event_kind]++; }
      const url = cleanUrl(d.url, s.strip_params);
      if (!url) continue;
      const key = d.event_id ? `${url}#ev:${d.event_id}` : url;
      const text = mask(d.text);
      const keyHash = sha(`u:${key}`);
      const norm = text.toLowerCase().replace(/https?:\/\/\S+/g, "").replace(/[\s\p{P}]+/gu, " ").trim();
      const textHash = !d.event_id && norm.length >= 40 ? sha(`t:${norm}`) : null;
      if (seen[keyHash] || (textHash && seen[textHash])) { dup++; continue; }
      seen[keyHash] = day;
      if (textHash) seen[textHash] = day;
      const ok = await officialKey(src, d);
      const provider = d.provider ?? (ok ? ok.split("/")[0]! : null);
      const group_key = ok && provider ? `${provider}|${ok}` : null;
      const id = sha(key, 16);
      const links = [...new Set(d.links.map((l) => cleanUrl(l, s.strip_params)).filter((l): l is string => !!l && isPublicUrl(l)))].slice(0, 20);
      items.push({
        id, key, source_id: src.id, source_group: src.group, url, title: mask(d.title), text,
        published_at: d.published_at, collected_at: iso, links, event_id: d.event_id ?? null, event_kind: d.event_kind ?? null,
        provider, official_key: ok, group_key,
      });
      st.last_new++; g.new++;
      if (group_key) {
        const e = (groups[group_key] ??= { first_seen: day, last_seen: day, count: 0, sources: [], items: [] });
        e.last_seen = day; e.count++;
        if (!e.sources.includes(src.id)) e.sources.push(src.id);
        e.items = [...e.items, id].slice(-20);
        touched.add(group_key);
      }
    }
  }
  ce.unknown_pct = ce.total ? Math.round((ce.unknown / ce.total) * 1000) / 10 : 0;

  const vals = Object.values(states);
  const summary: CollectSummary = {
    at: iso, dry_run: !!opts.breakSource, broken_source: opts.breakSource ?? null,
    sources_total: vals.length,
    sources_ok: vals.filter((v) => v.state === "ok" && v.last_attempt === iso).length,
    sources_failed: vals.filter((v) => v.last_attempt === iso && v.state !== "ok").length,
    sources_skipped: vals.filter((v) => v.last_attempt !== iso).length,
    not_read: Object.entries(states).filter(([, v]) => !(v.state === "ok" && v.last_attempt === iso))
      .map(([id, v]) => ({ id, state: v.state, reason: (v.last_attempt === iso ? v.last_error : v.disabled_reason) ?? v.last_error ?? "skipped" }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    raw_total: rawTotal, raw_new: items.length, duplicates: dup, by_group: byGroup, change_events: ce,
    groups_touched: touched.size, short_links_expanded: expansions,
  };
  return { items, states, summary, seen, groups };
}

/** D-051 / SPEC §15 pruning. */
export function pruneSeen(seen: SeenIndex, now: Date, days: number): SeenIndex {
  const cut = new Date(now.getTime() - days * DAY).toISOString().slice(0, 10);
  return Object.fromEntries(Object.entries(seen).filter(([, d]) => d >= cut));
}
export function pruneGroups(groups: GroupIndex, now: Date, days: number): GroupIndex {
  const cut = new Date(now.getTime() - days * DAY).toISOString().slice(0, 10);
  return Object.fromEntries(Object.entries(groups).filter(([, g]) => g.last_seen >= cut));
}
