import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { arcticBudgetLeft, resetArcticPacing } from "../src/collectors/arctic.js";
import { holdCheck } from "../src/collectors/index.js";
import { HttpError, type Net } from "../src/lib/net.js";
import type { SourceConfig, SourcesFile, SourceState } from "../src/lib/types.js";

const SRC: SourceConfig = { id: "reddit-arctic-x", group: "he", type: "feed", collector: "arctic_shift", url: "https://arctic-shift.photon-reddit.com/api/posts/search?subreddit=LocalLLaMA", weight: 1, enabled: true, needs_bypass: false, schedule: "hourly", lead_only: true, pause_ms: 0, max_requests: 2 };

test("Q84: daily cap counts every attempt and retry (2 per Tehran day)", () => {
  assert.equal(arcticBudgetLeft(SRC, undefined, "2026-12-22"), 2);
  assert.equal(arcticBudgetLeft(SRC, { date: "2026-12-22", n: 1 }, "2026-12-22"), 1);
  assert.equal(arcticBudgetLeft(SRC, { date: "2026-12-22", n: 5 }, "2026-12-22"), 0);
  assert.equal(arcticBudgetLeft(SRC, { date: "2026-12-21", n: 5 }, "2026-12-22"), 2);
  assert.equal(arcticBudgetLeft({ ...SRC, max_daily_requests: 1 }, undefined, "2026-12-22"), 1);
});

test("Q84: hold until a time, off for good after the final try", () => {
  const st = {} as SourceState;
  const s2 = { ...SRC, hold_until: "2026-12-31T05:00:00+03:30" };
  assert.match(holdCheck(s2, st, new Date("2026-12-30T12:00:00+03:30"))!, /held/);
  assert.equal(holdCheck(s2, st, new Date("2026-12-31T05:00:00+03:30")), null);
  assert.match(holdCheck(SRC, { off_for_good: true } as SourceState, new Date())!, /for good/);
});

test("Q84: the 22 Dec case: hourly retries of a 500 send at most 2 requests that day, then the final try turns it off for good", async () => {
  const { collectAll } = await import("../src/collectors/index.js");
  const cfg = JSON.parse(await readFile("config/sources.json", "utf8")) as SourcesFile;
  const src = { ...SRC, final_try_on: "2026-12-31" };
  cfg.sources = [src];
  let sent = 0;
  const net: Net = { fetchText: async () => { sent++; throw new HttpError("HTTP 500", 500); } } as unknown as Net;
  let prev: Record<string, SourceState> = {};
  for (const h of ["05:40", "06:40", "07:40", "08:40", "09:27"]) {
    resetArcticPacing();
    const r = await collectAll(cfg, net, { now: new Date(`2026-12-22T${h}:00+03:30`), seen: {}, groups: {}, prevStates: prev });
    prev = r.states;
  }
  assert.equal(sent, 2);
  assert.deepEqual(prev[src.id]!.day_requests, { date: "2026-12-22", n: 2 });
  assert.notEqual(prev[src.id]!.off_for_good, true);
  // final day: one failing try turns it off for good; later runs send nothing
  prev[src.id]!.state = "ok"; prev[src.id]!.retry_after = null;
  resetArcticPacing();
  let r = await collectAll(cfg, net, { now: new Date("2026-12-31T05:05:00+03:30"), seen: {}, groups: {}, prevStates: prev });
  assert.equal(r.states[src.id]!.off_for_good, true);
  assert.equal(r.states[src.id]!.state, "disabled_manual");
  const before = sent;
  r = await collectAll(cfg, net, { now: new Date("2027-01-02T05:05:00+03:30"), seen: {}, groups: {}, prevStates: r.states });
  assert.equal(sent, before);
  assert.equal(r.states[src.id]!.off_for_good, true);
});

test("Q84: both Reddit sources are held until 31 Dec with a final try and a 2-request day cap", async () => {
  const cfg = JSON.parse(await readFile("config/sources.json", "utf8")) as SourcesFile;
  for (const id of ["reddit-arctic-localllama", "reddit-arctic-singularity"]) {
    const s = cfg.sources.find((x) => x.id === id)!;
    assert.equal(s.max_daily_requests, 2); assert.equal(s.final_try_on, "2026-12-31"); assert.equal(s.hold_until, "2026-12-31T05:00:00+03:30");
  }
});

test("S-122: label rule — «آزموده‌شده توسط ما» only with a real manual test, else «بررسی‌شده از منبع رسمی، تاریخ» from the last official read", async () => {
  const { cardCheckLine } = await import("../src/output/card32.js");
  const { mergeBetter } = await import("../src/ai/better.js");
  const base = { tested_by_us: [] } as unknown as Parameters<typeof cardCheckLine>[0];
  assert.equal(cardCheckLine(base), "آزموده شده: هنوز نه");
  assert.equal(cardCheckLine({ ...base, official_read_at: "2026-12-24T10:00:00Z" }), "بررسی‌شده از منبع رسمی، ۳ دی ۱۴۰۵");
  assert.equal(cardCheckLine({ ...base, official_read_at: "2026-12-24T10:00:00Z", tested_by_us: [{ at: "2026-12-23", field: "untestable", v: "x" }] }), "بررسی‌شده از منبع رسمی، ۳ دی ۱۴۰۵");
  assert.match(cardCheckLine({ ...base, official_read_at: "2026-12-24T10:00:00Z", tested_by_us: [{ at: "2026-12-23", field: "intl_card", v: "no" }] }), /^آزموده شده: آزموده‌شده توسط ما، ۲ دی ۱۴۰۵$/);
  // the merge keeps the newest official read
  const m = mergeBetter({ ...base, official_read_at: "2026-12-20T00:00:00Z" } as never, { ...base, official_read_at: "2026-12-24T00:00:00Z" } as never);
  assert.equal(m.official_read_at, "2026-12-24T00:00:00Z");
});

test("S-122: at most 2 manual-test suggestions a week; unclear card or region first; tested and untestable never; picks kept inside the week", async () => {
  const { weeklyPicks, weekOf } = await import("../src/ai/depth.js");
  const mk = (id: string, p: Record<string, unknown>) => ({ copies: 0, card: { item_id: id, provider: id, title_fa: id, kind: "api_key", category: "unknown", requirements: { intl_card: "no" }, info: { blocked_regions: { v: "x", src: "terms" } }, ...p } as never });
  const cards = [mk("a", {}), mk("b", { requirements: { intl_card: "unchecked" } }), mk("c", { info: {} }), mk("d", { untestable: "x", requirements: { intl_card: "unchecked" } }), mk("e", { requirements: { intl_card: "unchecked" }, tested_by_us: [{ at: "2026-12-23", field: "foreign_phone", v: "no" }] })];
  const now = new Date("2026-12-24T12:00:00+03:30");
  const w = weeklyPicks(null, cards, now);
  assert.equal(w.picks.length, 2);
  assert.deepEqual(w.picks.map((p) => p.item_id), ["b", "c"]);
  assert.equal(w.picks[0]!.why, "کارت بانکی مبهم"); assert.equal(w.picks[1]!.why, "منطقه مبهم");
  // same week: kept, no third
  assert.deepEqual(weeklyPicks(w, [mk("z", { requirements: { intl_card: "unchecked" } }), ...cards], new Date("2026-12-25T12:00:00+03:30")).picks.map((p) => p.item_id), ["b", "c"]);
  // next week starts Saturday (Tehran)
  assert.equal(weekOf(new Date("2026-12-25T23:00:00+03:30")), "2026-12-19");
  assert.equal(weekOf(new Date("2026-12-26T00:30:00+03:30")), "2026-12-26");
});

test("Q83: hot list — light hourly sources with the most offers, at most 12, no benchmark channel, no failing source; kept for the day", async () => {
  const { pickHot, hotListFor } = await import("../src/hot.js");
  const S = (id: string, p: Partial<SourceConfig> = {}): SourceConfig => ({ id, group: "b", type: "telegram", collector: "telegram", url: "https://t.me/s/" + id, weight: 1, enabled: true, needs_bypass: false, ...p } as SourceConfig);
  const srcs = [S("a"), S("b"), S("bench"), S("off", { enabled: false }), S("daily", { schedule: "daily" }), S("api", { collector: "arctic_shift" }), S("bad"), ...Array.from({ length: 15 }, (_, i) => S("x" + i))];
  const y: Record<string, { free?: number; trial?: number; candidates?: number }> = { a: { free: 9 }, b: { free: 1, candidates: 5 }, bench: { free: 99 }, off: { free: 99 }, daily: { free: 99 }, api: { free: 99 }, bad: { free: 50 } };
  srcs.forEach((s, i) => { if (s.id.startsWith("x")) y[s.id] = { free: i % 4 }; });
  const ids = pickHot(srcs, y, { bad: { state: "failing" } as SourceState }, new Set(["bench"]));
  assert.ok(ids.length <= 12);
  assert.equal(ids[0], "b"); assert.equal(ids[1], "a");
  for (const no of ["bench", "off", "daily", "api", "bad"]) assert.ok(!ids.includes(no), no);
  assert.deepEqual(hotListFor("2026-12-24", { list_day: "2026-12-24", ids: ["k"] }, () => ["new"]).ids, ["k"]);
  assert.deepEqual(hotListFor("2026-12-25", { list_day: "2026-12-24", ids: ["k"] }, () => ["new"]).ids, ["new"]);
});

test("Q83: the first 429 drops the whole pass", async () => {
  const { abortingNet, HotAbort } = await import("../src/hot.js");
  let n = 0;
  const base = { fetchText: async () => { n++; if (n === 2) throw new HttpError("HTTP 429", 429); return { text: "ok", url: "u", status: 200 } as never; }, resolveFinal: async (u: string) => u } as Net;
  const a = abortingNet(base);
  await a.net.fetchText("https://t.me/s/a");
  await assert.rejects(a.net.fetchText("https://t.me/s/b"));
  assert.equal(a.aborted(), true);
  await assert.rejects(a.net.fetchText("https://t.me/s/c"), HotAbort);
  assert.equal(n, 2);
});

test("Q83: hot pass — only hot sources read, hot failures keep the state, Gemini only, at most 3 calls, skipped at 300 a day, history untouched", async () => {
  const { mkdtemp, writeFile, mkdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { runRadar } = await import("../src/radar.js");
  const cfg = JSON.parse(await readFile("config/sources.json", "utf8")) as SourcesFile;
  const chain = JSON.parse(await readFile("config/ai-chain.json", "utf8"));
  assert.equal(chain.hot_max_calls, 3); assert.equal(chain.hot_gemini_below, 300);
  const S = (id: string): SourceConfig => ({ id, group: "b", type: "feed", collector: "feed", url: "https://example.org/" + id + ".xml", weight: 1, enabled: true, needs_bypass: false } as SourceConfig);
  cfg.sources = [S("hot1"), S("cold1")];
  const dir = await mkdtemp(join(tmpdir(), "hot-"));
  const now = new Date("2026-12-24T12:07:00+03:30");
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  await mkdir(join(dir, "state"), { recursive: true });
  const prevSt = { state: "ok", fail_count: 0, last_ok: "old" };
  await writeFile(join(dir, "state/status.json"), JSON.stringify({ schema_version: 1, updated_at: "x", last_run: {}, consecutive_failures: 0, history: [{ workflow: "radar" }], sources: { hot1: prevSt, cold1: prevSt }, ai: { last: { calls: 7 }, state: { usage: { gemini: { [day]: { calls: 300, tokens: 0 } } }, last_used: {}, exhausted: {} } } }));
  const seen: string[] = [];
  const net = { fetchText: async (u: string) => { seen.push(u); throw new HttpError("HTTP 500", 500); }, resolveFinal: async (u: string) => u } as Net;
  let posts = 0;
  const out = await runRadar({ dataDir: dir, net, cfg, chain: { ...chain, ai_enabled: true }, env: {}, now: () => now, aiPost: (async () => { posts++; throw new Error("no"); }) as never,
    hot: { ids: ["hot1"], aborted: () => false, maxCalls: 3, geminiBelow: 300 } });
  assert.deepEqual(seen, ["https://example.org/hot1.xml"]);
  const st = out.status as unknown as { sources: Record<string, { fail_count: number }>; hot: { ai: string; last_run: { workflow: string } }; history: unknown[]; ai: { last: { calls: number } } };
  assert.equal(st.sources.hot1!.fail_count, 0); // a hot failure is left to the hourly run
  assert.match(String(st.hot.ai), /skipped: Gemini 300/);
  assert.equal(posts, 0);
  assert.equal(st.hot.last_run.workflow, "radar-hot");
  assert.equal(st.history.length, 1);
  assert.equal(st.ai.last.calls, 7);
});

test("S-122 (card 9): a long page keeps its head and the credit / install / sign-in sections, not only its first characters", async () => {
  const { focusText } = await import("../src/ai/depth.js");
  const filler = Array.from({ length: 400 }, (_, i) => `Feature line ${i} about the editor and permissions.`).join("\n");
  const page = `Sakana Code\nA coding agent.\n${filler}\nGet started\nInstall\ncurl -fsSL https://dl.code.sakana.ai/cli/install.sh | sh\nSign in\nsakana login\nAbout the launch credits\n$10 in credits\nOnce per account.\nAccounts that sign in to the Sakana API Platform from Sakana Code receive $10 in credits.\nThe credits are held in your account balance on console.sakana.ai.\nWindows is not supported yet.`;
  const t = focusText(page, 5000);
  assert.ok(t.length <= 5000);
  for (const s of ["Sakana Code", "sakana login", "$10 in credits", "sign in to the Sakana API Platform from Sakana Code", "console.sakana.ai", "Windows is not supported"]) assert.ok(t.includes(s), s);
  assert.equal(focusText("short", 5000), "short");
});

test("S-122 (card 9): an off-route console guide is replaced by app-route steps whose quote spans lines of the sent text", async () => {
  const { applyDeep } = await import("../src/ai/depth.js");
  const text = "Sakana Code\nfiller one\nGet started\n01 Install\nfiller two\n02 Sign in\nCredits\naccounts that sign in to the Sakana API Platform from Sakana Code receive $10 in credits";
  const pages = [{ url: "https://sakana.ai/code/", html: "", text, rendered: false, role: "offer" as const, sent: "Sakana Code\nGet started\n01 Install\n02 Sign in\nCredits\naccounts that sign in to the Sakana API Platform from Sakana Code receive $10 in credits" }];
  const c = { item_id: "x", provider: "Sakana AI", guide_fa: ["به کنسول بروید.", "کلید بسازید.", "از مدل استفاده کنید."], guide_official: true, guide_url: "https://console.sakana.ai/get-started", evidence: {},
    info: { claim_route: { v: "فقط حسابی که از داخل Sakana Code وارد شود", src: "terms", quote: "from Sakana Code" } } } as never;
  const raw = { guide_fa: ["برنامه‌ی Sakana Code را روی مک یا لینوکس نصب کنید.", "از داخل Sakana Code وارد حساب Sakana API Platform شوید.", "موجودی ۱۰ دلار را در console.sakana.ai ببینید."], guide_evidence: "01 Install 02 Sign in", guide_url: "https://sakana.ai/code/" };
  const out = applyDeep(c, raw, pages).card;
  assert.equal(out.guide_url, "https://sakana.ai/code/");
  assert.match(out.guide_fa![0]!, /نصب/);
  // a terminal command never stays a step
  const out2 = applyDeep(c, { ...raw, guide_fa: ["curl -fsSL https://dl.code.sakana.ai/cli/install.sh | sh", ...raw.guide_fa.slice(1)] }, pages).card;
  assert.equal(out2.guide_url, "https://console.sakana.ai/get-started");
});
