// س-۱۳۲: one daily audit run (23:30 Tehran). Inspectors: the sealed benchmark channels (already read hourly, posts in
// raw), the manager's own channel (TELEGRAM_CHANNEL_ID, only when a public @username) and up to 8 channels from the
// secret's "audit_channels" (read here from the public web preview, 3–12 s apart, at most 3 pages each). No search.
// Gemini at most 15 a day, only while the day's Gemini count is under 300, only to tell a miss from news.
// Output: the sealed day detail (names and posts) and a counts-only line in status.json. The first 429 or anti-bot page
// stops the web reading for this run (counted, not retried).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createNet, AntiBotError } from "./lib/net.js";
import { hasVaultKey, seal, unseal } from "./lib/vault.js";
import { loadBenchmark, readRaw } from "./lead.js";
import { loadChain, loadOfferIndex, loadSources } from "./radar.js";
import { tehranDay } from "./ai/offers.js";
import { Chain, parseJsonAnswer } from "./ai/chain.js";
import { emptyAiState, type AiState } from "./ai/index.js";
import { siteDomain } from "./ai/search.js";
import { parseTelegramPreview } from "./collectors/telegram.js";
import { isAvoided, opaqueUrl, parseSensitive } from "./lib/sensitive.js";
import { AUDIT_LIST_PATH, AUDIT_PATH, extraHandles, listHandles, type AuditList, runAudit, sightings, summarize, type AuditDay, type AuditRow, type InspectorPost } from "./audit.js";

const dataDir = process.env.RADAR_DATA_DIR ?? "data-branch";
const secret = process.env.RADAR_SENSITIVE;
if (!hasVaultKey(secret)) throw new Error("vault key missing: nothing can be stored privately");
const cfgAll = JSON.parse(await readFile(new URL("../../config/audit.json", import.meta.url), "utf8")) as { enabled: boolean; gemini_per_day: number; gemini_under: number; window_hours: number; pages_per_channel: number; pause_ms: [number, number]; keep_days: number; own_channel?: boolean };
if (!cfgAll.enabled) { console.log("audit: switched off in config"); process.exit(0); }
const now = new Date();
const day = tehranDay(now);
const from = now.getTime() - cfgAll.window_hours * 3_600_000;
const statusPath = join(dataDir, "state/status.json");
const status = JSON.parse(await readFile(statusPath, "utf8")) as Record<string, unknown> & { ai?: { state?: AiState } };
const state: AiState = JSON.parse(JSON.stringify(status.ai?.state ?? emptyAiState()));

// inspectors
const bench = await loadBenchmark(dataDir, secret!);
const rows = await readRaw(dataDir, 8, now);
const posts: InspectorPost[] = [];
const at = (r: { published_at: string | null; collected_at: string }) => (r.published_at && Number.isFinite(Date.parse(r.published_at)) ? r.published_at : r.collected_at);
for (const r of rows as (typeof rows[number] & { text?: string; title?: string })[]) {
  if (!bench.has(r.source_id) || Date.parse(at(r)) < from) continue;
  posts.push({ inspector: r.source_id, url: r.id, at: at(r), text: `${r.title ?? ""}\n${r.text ?? ""}`, links: r.links ?? [] });
}
// س-۱۳۳: the sealed inspector list (state/review/audit-list.enc) first; the secret's field and a public
// TELEGRAM_CHANNEL_ID are kept as fallbacks. A channel on the avoid list is never read.
let sealedList: AuditList | null = null;
try { const l = (await readFile(join(dataDir, AUDIT_LIST_PATH), "utf8")).trim(); if (l) sealedList = unseal<AuditList>(l, secret!); } catch { /* none */ }
const lh = listHandles(sealedList);
const sens = parseSensitive(secret);
// س-۱۳۷ (answer 97): the manager has no channel yet, so reading his own channel is off until he gives one
// س-۱۳۹ (manager 2026-12-27 01:49): TELEGRAM_CHANNEL_ID is the publishing channel, never an inspector; it is not read here
const own = cfgAll.own_channel === false ? null : lh.own;
const extra = [...new Set([...lh.channels, ...extraHandles(secret)])].filter((h) => h.toLowerCase() !== own?.toLowerCase() && !isAvoided(`https://t.me/${h}`, sens)).slice(0, 8);
const handles: { id: string; h: string }[] = [...(own ? [{ id: "ax-own", h: own }] : []), ...extra.map((h, i) => ({ id: `ax-${String(i + 1).padStart(2, "0")}`, h }))];
const cfg = await loadSources();
const net = createNet(cfg.settings.min_domain_interval_ms);
let webStopped = "";
let webRead = 0;
const sleep = (n: number) => new Promise((r) => setTimeout(r, n));
for (const { id, h } of handles) {
  if (webStopped) break;
  let before = "";
  for (let p = 0; p < cfgAll.pages_per_channel; p++) {
    let html = "";
    try { html = (await net.fetchText(`https://t.me/s/${h}${before ? `?before=${before}` : ""}`, { timeoutMs: 20_000 })).text; webRead++; }
    catch (e) { if (e instanceof AntiBotError || (e as { status?: number }).status === 429) webStopped = "429 or anti-bot page"; break; }
    const got = parseTelegramPreview(html);
    if (!got.length) break;
    for (const d of got) if (d.published_at && Date.parse(d.published_at) >= from) posts.push({ inspector: id, url: opaqueUrl(d.url), at: d.published_at, text: `${d.title}\n${d.text}`, links: d.links });
    const ids = got.map((d) => Number(d.url.split("/").pop())).filter(Number.isFinite);
    const oldest = got.map((d) => Date.parse(d.published_at ?? "")).filter(Number.isFinite).sort((a, b) => a - b)[0];
    if (!ids.length || oldest === undefined || oldest < from) break;
    before = String(Math.min(...ids));
    await sleep(cfgAll.pause_ms[0] + Math.random() * (cfgAll.pause_ms[1] - cfgAll.pause_ms[0]));
  }
  await sleep(cfgAll.pause_ms[0] + Math.random() * (cfgAll.pause_ms[1] - cfgAll.pause_ms[0]));
}

// what the radar saw: raw posts of every other source (8 days) and stored cards
const index = await loadOfferIndex(dataDir, secret!, now);
const cards = index.offers.map((o) => ({ domain: siteDomain(o.card.official_url), first_seen: o.first_seen }));
const inspectorIds = new Set([...bench, ...handles.map((x) => x.id)]);
const seen = sightings(rows, inspectorIds, cards);

// Gemini only to tell a miss from news, within the audit's own share
const chainCfg = await loadChain();
const chain = new Chain({ ...chainCfg, max_calls_per_run: cfgAll.gemini_per_day, ai_budget_ms: 300_000 }, { env: process.env, state, disabled: [...chainCfg.screen, ...chainCfg.extract].map((l) => l.id).filter((x) => x !== "gemini") });
const auAll = ((state as { audit_usage?: Record<string, { gemini: number; runs: number }> }).audit_usage ??= {});
const au = (auAll[day] ??= { gemini: 0, runs: 0 });
let gemini = 0;
const classify = async (p: InspectorPost): Promise<"offer" | "not_offer" | null> => {
  if (au.gemini >= cfgAll.gemini_per_day || chain.requestsToday("gemini") >= cfgAll.gemini_under) return null;
  try {
    const r = await chain.chat("screen", [
      { role: "system", content: "You read one public channel post. Answer only JSON {\"offer\": true|false}. true only when the post announces a free AI offer people can claim now (free credits, a free API key or tier, a free trial or plan of an AI product). News, opinions, paid deals and tutorials are false." },
      { role: "user", content: p.text.slice(0, 1500) },
    ], 40);
    au.gemini++; gemini++;
    const j = parseJsonAnswer(r.text) as { offer?: unknown } | null;
    return j && typeof j.offer === "boolean" ? (j.offer ? "offer" : "not_offer") : null;
  } catch { return null; }
};
const res = await runAudit(posts, seen, classify);
au.runs++;
const sum: AuditDay = summarize(day, now.toISOString(), res.rows, posts.length, { bench: bench.size, extra: extra.length, own: !!own }, gemini, res.unclassified);

// sealed detail (names, posts, sources) for the 31 December report; public status gets counts only
type Sealed = { days: Record<string, { summary: AuditDay; rows: AuditRow[]; web: { read: number; stopped: string | null } }> };
let sealed: Sealed = { days: {} };
try { const l = (await readFile(join(dataDir, AUDIT_PATH), "utf8")).trim(); if (l) sealed = unseal<Sealed>(l, secret!); } catch { /* first run */ }
sealed.days[day] = { summary: sum, rows: res.rows, web: { read: webRead, stopped: webStopped || null } };
const keepFrom = tehranDay(new Date(now.getTime() - cfgAll.keep_days * 86_400_000));
for (const k of Object.keys(sealed.days)) if (k < keepFrom) delete sealed.days[k];
for (const k of Object.keys(auAll)) if (k < keepFrom) delete auAll[k];
await mkdir(join(dataDir, "state/review"), { recursive: true });
await writeFile(join(dataDir, AUDIT_PATH), seal(sealed, secret!) + "\n", "utf8");
const st = JSON.parse(await readFile(statusPath, "utf8")) as Record<string, unknown> & { ai?: { state?: AiState } };
if (st.ai?.state) { st.ai.state.usage = state.usage; (st.ai.state as { audit_usage?: unknown }).audit_usage = auAll; }
const hist = Object.values(sealed.days).map((d) => ({ day: d.summary.day, offers: d.summary.offers, coverage_pct: d.summary.coverage_pct, median_lead_h: d.summary.median_lead_h })).sort((a, b) => a.day.localeCompare(b.day));
st.audit = { ...sum, web_pages: webRead, web_stopped: webStopped || null, history: hist };
await writeFile(statusPath, JSON.stringify(st, null, 2) + "\n", "utf8");
console.log(`audit: inspectors bench ${bench.size} + own ${own ? "yes" : "no"} + extra ${extra.length}; posts ${posts.length}; offers ${sum.offers}; had ${sum.had} (late ${sum.late}); missed ${sum.missed} (no source ${sum.miss_reasons.no_source}, x only ${sum.miss_reasons.x_only}); coverage ${sum.coverage_pct ?? "-"}%; median lead ${sum.median_lead_h ?? "-"} h; gemini ${gemini} (day ${chain.requestsToday("gemini")}); unclassified ${sum.unclassified}; web pages ${webRead}${webStopped ? `, stopped: ${webStopped}` : ""}`);
