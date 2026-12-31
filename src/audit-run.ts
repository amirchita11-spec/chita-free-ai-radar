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
import { parseTelegramPreview } from "./collectors/telegram.js";
import { isAvoided, opaqueUrl, parseSensitive } from "./lib/sensitive.js";
import { OWN_ID, socialCap, enrich, ownQueueItems, readSocial, settleSocial, socialQueue, socialRefs, type OwnPost, type PendingPost } from "./own-channel.js";
import { updateQueue } from "./ai/queue.js";
import { AI_QUEUE_PATH, AI_UNFINISHED_PATH } from "./radar.js";
import { appendFile } from "node:fs/promises";
import { fullSensitive } from "./leakcheck.js";
import { leaksSensitive, scrub } from "./lib/sensitive.js";
import { readJson, writeJsonSorted } from "./lib/store.js";
import { AUDIT_LIST_PATH, AUDIT_PATH, auditDomain, extraHandles, listHandles, type AuditList, runAudit, sightings, summarize, type AuditDay, type AuditRow, type InspectorPost } from "./audit.js";

const dataDir = process.env.RADAR_DATA_DIR ?? "data-branch";
const secret = process.env.RADAR_SENSITIVE;
if (!hasVaultKey(secret)) throw new Error("vault key missing: nothing can be stored privately");
const cfgAll = JSON.parse(await readFile(new URL("../../config/audit.json", import.meta.url), "utf8")) as { enabled: boolean; gemini_per_day: number; gemini_under: number; window_hours: number; pages_per_channel: number; pause_ms: [number, number]; keep_days: number; own_channel?: boolean; own_window_hours?: number; own_pages?: number; social_pause_ms?: [number, number]; social_max?: number; social_trial?: { max: number; until: string } };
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
const handles: { id: string; h: string }[] = [...(own ? [{ id: OWN_ID, h: own }] : []), ...extra.map((h, i) => ({ id: `ax-${String(i + 1).padStart(2, "0")}`, h }))];
const cfg = await loadSources();
const net = createNet(cfg.settings.min_domain_interval_ms);
let webStopped = "";
let webRead = 0;
const sleep = (n: number) => new Promise<void>((r) => setTimeout(r, n));
for (const { id, h } of handles) {
  if (webStopped) break;
  let before = "";
  // س-۱۴۲: the manager's own channel is read over a slightly longer window (posts already queued are skipped)
  const winFrom = id === OWN_ID ? now.getTime() - (cfgAll.own_window_hours ?? 26) * 3_600_000 : from;
  for (let p = 0; p < (id === OWN_ID ? (cfgAll.own_pages ?? 5) : cfgAll.pages_per_channel); p++) {
    let html = "";
    try { html = (await net.fetchText(`https://t.me/s/${h}${before ? `?before=${before}` : ""}`, { timeoutMs: 20_000 })).text; webRead++; }
    catch (e) { if (e instanceof AntiBotError || (e as { status?: number }).status === 429) webStopped = "429 or anti-bot page"; break; }
    const got = parseTelegramPreview(html);
    if (!got.length) break;
    for (const d of got) if (d.published_at && Date.parse(d.published_at) >= winFrom) posts.push({ inspector: id, url: opaqueUrl(d.url), at: d.published_at, text: `${d.title}\n${d.text}`, links: d.links });
    const ids = got.map((d) => Number(d.url.split("/").pop())).filter(Number.isFinite);
    const oldest = got.map((d) => Date.parse(d.published_at ?? "")).filter(Number.isFinite).sort((a, b) => a - b)[0];
    if (!ids.length || oldest === undefined || oldest < winFrom) break;
    before = String(Math.min(...ids));
    await sleep(cfgAll.pause_ms[0] + Math.random() * (cfgAll.pause_ms[1] - cfgAll.pause_ms[0]));
  }
  await sleep(cfgAll.pause_ms[0] + Math.random() * (cfgAll.pause_ms[1] - cfgAll.pause_ms[0]));
}

// س-۱۴۲: the manager's own channel is kept apart: its own line in the report, never in the six inspectors' coverage
const ownAll: OwnPost[] = posts.filter((p) => p.inspector === OWN_ID).map((p) => ({ url: p.url, at: p.at, text: p.text, links: p.links }));
for (let i = posts.length - 1; i >= 0; i--) if (posts[i]!.inspector === OWN_ID) posts.splice(i, 1);

// what the radar saw: raw posts of every other source (8 days) and stored cards
const index = await loadOfferIndex(dataDir, secret!, now);
// س-۱۴۲: a card that only the manager's own channel brought is not the radar's own sighting
const cards = index.offers.filter((o) => !(o.card.sources?.length && o.card.sources.every((x) => x === OWN_ID))).map((o) => ({ domain: auditDomain(o.card.official_url), first_seen: o.first_seen, name: o.card.provider, official: [(o.card.evidence as unknown as { what_src_official?: string } | undefined)?.what_src_official ?? null] }));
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

// own channel: only posts not handled before; X/Instagram links read without sign-in, then audited and queued
type OwnSeen = Record<string, string>;
let sealedPrev: { own_seen?: OwnSeen; own_pending?: PendingPost[] } = {};
try { const l = (await readFile(join(dataDir, AUDIT_PATH), "utf8")).trim(); if (l) sealedPrev = unseal<{ own_seen?: OwnSeen; own_pending?: PendingPost[] }>(l, secret!); } catch { /* first run */ }
const ownSeen: OwnSeen = { ...(sealedPrev.own_seen ?? {}) };
const ownNew = ownAll.filter((p) => !ownSeen[p.url]);
// س-۱۴۶ (3-a): posts whose X/Instagram link was not read before wait here and are read first, oldest first
const pendingPrev: PendingPost[] = (sealedPrev.own_pending ?? []).filter((p) => !ownNew.some((n) => n.url === p.url));
const refs = socialQueue(pendingPrev, ownNew);
const socialFetch = async (url: string) => {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 25_000);
  try { const r = await fetch(url, { signal: ctl.signal, headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36" } }); return { status: r.status, body: await r.text() }; }
  finally { clearTimeout(t); }
};
// س-۱۵۱ (manager 2026-12-31, item 2): 120 a day for 3 days, then back to social_max (60) by itself; the first limit or
// challenge still stops the reading (readSocial)
const social = refs.length ? await readSocial(refs, socialFetch, { pause: cfgAll.social_pause_ms ?? [2000, 9000], max: socialCap(cfgAll, new Date()), sleep }) : { reads: [], stopped: null, x: 0, ig: 0 };
const settled = settleSocial([...pendingPrev, ...ownNew], social.reads, now.toISOString());
// a waiting post older than keep_days is given up too (never sent to the gate empty)
const tooOld = now.getTime() - cfgAll.keep_days * 86_400_000;
const waiting = settled.waiting.filter((p) => Date.parse(p.at) >= tooOld);
const givenUp = [...settled.given_up, ...settled.waiting.filter((p) => Date.parse(p.at) < tooOld)];
const fromWaiting = settled.ready.filter((p) => pendingPrev.some((w) => w.url === p.url)).length;
const ownPosts = enrich(settled.ready, social.reads);
const ownRes = await runAudit(ownPosts.map((p) => ({ inspector: OWN_ID, ...p })), seen, classify);
const hadPosts = new Set(ownRes.rows.filter((r) => r.had).map((r) => r.post));
// س-۱۴۶ fix: the 30 Dec audit wrote a guarded name (from a post's text) into the public queue and the leak test
// refused the whole commit. Posts are cleaned first; a post that links an avoid-list address is not queued.
const guard = await fullSensitive(dataDir, secret, undefined); // the publishing channel is never given to the audit (س-۱۳۹)
let guardedOut = 0;
const toQueue = ownPosts.filter((p) => !hadPosts.has(p.url)).flatMap((p) => {
  const urls = [...p.links, ...(p.text.match(/https?:\/\/[^\s"'<>)\]]+|(?:t\.me|github\.com)\/[^\s"'<>)\]]+/g) ?? [])];
  if (urls.some((u) => isAvoided(u, guard))) { guardedOut++; return []; }
  const c = { ...p, text: scrub(p.text, guard), links: p.links.filter((l) => !leaksSensitive(l, guard)) };
  if (leaksSensitive(`${c.text}\n${c.links.join("\n")}`, guard)) { guardedOut++; return []; }
  return [c];
});
let queued = 0;
if (toQueue.length) {
  const prevQ = await readJson<{ items: import("./ai/types.js").AiItem[] }>(dataDir, AI_QUEUE_PATH, { items: [] });
  const before = new Set(prevQ.items.map((i) => i.id));
  const q = updateQueue(prevQ.items, ownQueueItems(toQueue, now.toISOString()), now);
  queued = q.queue.filter((i) => !before.has(i.id)).length;
  await writeJsonSorted(dataDir, AI_QUEUE_PATH, { items: q.queue } as Record<string, unknown>);
}
// a bare post whose link could not be read at all goes to the private «ناتمام» list, never to the gate
if (givenUp.length && hasVaultKey(secret)) {
  await mkdir(join(dataDir, "state/review"), { recursive: true });
  await appendFile(join(dataDir, AI_UNFINISHED_PATH), seal({ at: now.toISOString(), label: "ناتمام", items: givenUp.map((p) => ({ item_id: ownQueueItems([p], now.toISOString())[0]!.id, source_id: OWN_ID, url: p.url, title: p.text.split("\n")[0]!.slice(0, 200), reason: "متن پست ایکس یا اینستاگرام خوانده نشد (س-۱۴۶)", at: now.toISOString() })) }, secret!) + "\n", "utf8");
}
for (const p of ownNew) ownSeen[p.url] = now.toISOString();
const ownSum = own ? {
  posts: ownAll.length, new_posts: ownNew.length, offers: ownRes.rows.length, had: ownRes.rows.filter((r) => r.had).length, missed: ownRes.rows.filter((r) => !r.had).length,
  x_links: refs.filter((r) => r.kind === "x").length, x_read: social.x, ig_links: refs.filter((r) => r.kind === "ig").length, ig_read: social.ig, social_stopped: social.stopped, queued,
  waiting: waiting.length, from_waiting: fromWaiting, given_up: givenUp.length, guarded_out: guardedOut,
} : null;
au.runs++;
const sum: AuditDay = summarize(day, now.toISOString(), res.rows, posts.length, { bench: bench.size, extra: extra.length, own: !!own }, gemini, res.unclassified);

// sealed detail (names, posts, sources) for the 31 December report; public status gets counts only
type Sealed = { days: Record<string, { summary: AuditDay; rows: AuditRow[]; web: { read: number; stopped: string | null }; own?: { summary: typeof ownSum; rows: AuditRow[]; social_read?: string[] } }>; own_seen?: OwnSeen; own_pending?: PendingPost[] };
let sealed: Sealed = { days: {} };
try { const l = (await readFile(join(dataDir, AUDIT_PATH), "utf8")).trim(); if (l) sealed = unseal<Sealed>(l, secret!); } catch { /* first run */ }
sealed.days[day] = { summary: sum, rows: res.rows, web: { read: webRead, stopped: webStopped || null }, ...(ownSum ? { own: { summary: ownSum, rows: ownRes.rows, social_read: social.reads.filter((r) => r.text).map((r) => `${r.ref.kind}:${r.ref.id}`) } } : {}) }; // س-۱۴۵: which X/Instagram links had their text read, for the scorecard
const seenFrom = new Date(now.getTime() - cfgAll.keep_days * 86_400_000).toISOString();
sealed.own_seen = Object.fromEntries(Object.entries(ownSeen).filter(([, t]) => t >= seenFrom));
sealed.own_pending = waiting; // س-۱۴۶ (3-a)
const keepFrom = tehranDay(new Date(now.getTime() - cfgAll.keep_days * 86_400_000));
for (const k of Object.keys(sealed.days)) if (k < keepFrom) delete sealed.days[k];
for (const k of Object.keys(auAll)) if (k < keepFrom) delete auAll[k];
await mkdir(join(dataDir, "state/review"), { recursive: true });
await writeFile(join(dataDir, AUDIT_PATH), seal(sealed, secret!) + "\n", "utf8");
const st = JSON.parse(await readFile(statusPath, "utf8")) as Record<string, unknown> & { ai?: { state?: AiState } };
if (st.ai?.state) { st.ai.state.usage = state.usage; (st.ai.state as { audit_usage?: unknown }).audit_usage = auAll; }
const hist = Object.values(sealed.days).map((d) => ({ day: d.summary.day, offers: d.summary.offers, coverage_pct: d.summary.coverage_pct, median_lead_h: d.summary.median_lead_h })).sort((a, b) => a.day.localeCompare(b.day));
st.audit = { ...sum, web_pages: webRead, web_stopped: webStopped || null, history: hist, own_channel: ownSum };
await writeFile(statusPath, JSON.stringify(st, null, 2) + "\n", "utf8");
console.log(`audit: inspectors bench ${bench.size} + own ${own ? "yes" : "no"} + extra ${extra.length}; posts ${posts.length}; offers ${sum.offers}; had ${sum.had} (late ${sum.late}); missed ${sum.missed} (no source ${sum.miss_reasons.no_source}, x only ${sum.miss_reasons.x_only}); coverage ${sum.coverage_pct ?? "-"}%; median lead ${sum.median_lead_h ?? "-"} h; gemini ${gemini} (day ${chain.requestsToday("gemini")}); unclassified ${sum.unclassified}; web pages ${webRead}${webStopped ? `, stopped: ${webStopped}` : ""}`);
if (ownSum) console.log(`audit own channel (apart from coverage): posts ${ownSum.posts} (new ${ownSum.new_posts}); offers ${ownSum.offers}; had ${ownSum.had}; missed ${ownSum.missed}; x ${ownSum.x_read}/${ownSum.x_links}; instagram ${ownSum.ig_read}/${ownSum.ig_links}${ownSum.social_stopped ? ` (stopped: ${ownSum.social_stopped})` : ""}; queued ${ownSum.queued}; waiting ${ownSum.waiting} (from waiting ${ownSum.from_waiting}, given up ${ownSum.given_up})`);
