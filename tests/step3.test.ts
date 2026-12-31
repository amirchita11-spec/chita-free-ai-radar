import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import type { Net } from "../src/lib/net.js";
import type { SourceConfig, SourcesFile } from "../src/lib/types.js";
import { collectAll } from "../src/collectors/index.js";
import { boxUrlAllowed, leaksSensitive, parseSensitive, scrub } from "../src/lib/sensitive.js";
import { agentRouterCard, applyCardRules, cardText, guardOutput, OutputLeak, telegramDraft } from "../src/output/cards.js";
import { agentRouterCredit, AGENTROUTER_URL, DONATED_LABEL_FA, extraRules, REGIONAL_LABEL_FA, SINGLE_ACCOUNT_LINE_FA } from "../src/output/rules.js";
import { preDrop } from "../src/ai/safety.js";
import { mask } from "../src/lib/mask.js";
import type { Candidate } from "../src/ai/types.js";

const root = new URL("../../", import.meta.url);
// Made-up names only: the real sensitive lists live in the repo secret, never in this public repository.
const FIXTURE = JSON.stringify({
  sources: [
    { id: "lx-01", group: "lead", type: "telegram_channel", collector: "telegram", url: "https://t.me/s/exampleleadchan", weight: 2, enabled: true, needs_bypass: false },
    { id: "bx-01", group: "box", type: "github_list", collector: "github_list", url: "https://github.com/boxowner/boxtool", repo: "boxowner/boxtool", weight: 1, enabled: true, needs_bypass: false },
  ],
  avoid: ["(^|//|\\.)badsite\\.example", "t\\.me/(s/)?badchannel\\b", "github\\.com/badowner(/|$)"],
  names: ["exampleleadchan", "boxowner", "boxtool", "badsite.example", "badchannel", "badowner"],
});
const sens = parseSensitive(FIXTURE);
async function cfgWith(sources: SourceConfig[]): Promise<SourcesFile> {
  const real = JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;
  return { settings: { ...real.settings, min_domain_interval_ms: 0, bypass_available: false }, sources };
}
const cand = (p: Partial<Candidate>): Candidate => ({
  id: "c", item_id: "i", title_fa: "پیشنهاد نمونه", provider: "example.ai", official_url: "https://example.ai/pricing", category: "always_free", domains: ["text"],
  what_you_get_fa: "۱۰۰۰ درخواست در روز", expires_at: null, conditions_fa: [], activity_rule_fa: "نامعلوم", needs_vpn: "unknown", phone: "unknown", phone_country: null,
  card_needed: "unknown", steps_fa: [], status: "unverified", warning_level: "none", warning_text_fa: null, section: "main", screen_label: "free", multi_account_converted: false,
  evidence: {}, sources: ["s"], first_seen: "2026-12-19T00:00:00Z", last_verified: null, ai: { screen: "", extract: "" }, ...p,
});

test("S-098: sensitive groups come only from the secret with opaque ids; resource-box tools are never read as code (rule 14)", () => {
  assert.equal(sens.sources.length, 2);
  assert.ok(sens.sources.every((s) => s.sensitive && s.lead_only));
  assert.throws(() => parseSensitive(JSON.stringify({ sources: [{ id: "named-source", group: "lead", collector: "telegram", url: "https://t.me/s/x" }] })), /opaque/);
  const box = (collector: SourceConfig["collector"], url: string) => ({ id: "bx-09", group: "box", collector, url } as SourceConfig);
  assert.ok(boxUrlAllowed(box("github_list", "https://github.com/o/r")));
  assert.ok(boxUrlAllowed(box("feed", "https://github.com/o/r/commits/main.atom")));
  assert.ok(boxUrlAllowed(box("data_diff", "https://api.github.com/repos/o/r/git/trees/HEAD?recursive=1")));
  assert.ok(boxUrlAllowed(box("data_diff", "https://api.github.com/repos/o/r/contents/catalog/plugin.json")));
  assert.ok(!boxUrlAllowed(box("data_diff", "https://api.github.com/repos/o/r/contents/src/index.js")), "code is never read");
  assert.ok(!boxUrlAllowed(box("feed", "https://github.com/o/r/releases.atom")), "releases (binaries) are never read");
  assert.throws(() => parseSensitive(JSON.stringify({ sources: [{ id: "bx-02", group: "box", collector: "data_diff", url: "https://raw.githubusercontent.com/o/r/main/run.py" }] })), /rule 14/);
});

test("S-098: an avoid-list source is never read; a lead pointing to the avoid list is dropped and counted; names are scrubbed; sensitive posts keep no address", async () => {
  const cfg = await cfgWith([
    { id: "av", group: "dal", type: "telegram_channel", collector: "telegram", url: "https://t.me/s/badchannel", weight: 1, enabled: true, needs_bypass: false },
    { id: "news", group: "he", type: "feed", collector: "feed", url: "https://news.example.com/rss", weight: 1, enabled: true, needs_bypass: false },
    ...sens.sources,
  ]);
  const calls: string[] = [];
  const rss = `<rss><channel>
    <item><title>Free API credits via badsite</title><link>https://news.example.com/a</link><description>Get it at https://badsite.example/signup today, free credits for all</description></item>
    <item><title>Free tier from example.ai, see boxtool list</title><link>https://news.example.com/b</link><description>example.ai gives 1000 free requests a day, found in the boxtool list by boxowner</description></item>
  </channel></rss>`;
  const tgHtml = (await readFile(new URL("tests/fixtures/phase2/telegram.html", root), "utf8")).replace(/data-post="[^"/]+\//g, 'data-post="exampleleadchan/').replace(/t\.me\/[A-Za-z0-9_]+\/(\d+)/g, "t.me/exampleleadchan/$1");
  const net: Net = {
    async fetchText(url) { calls.push(url); if (url.includes("t.me")) return { status: 200, url, text: tgHtml }; if (url.includes("api.github.com")) return { status: 200, url, text: "# list\n- [Free X](https://free-x.example.com) free tier" }; return { status: 200, url, text: rss }; },
    async resolveFinal(x) { return x; },
  };
  const r = await collectAll(cfg, net, { now: new Date("2026-12-19T10:00:00Z"), seen: {}, groups: {}, prevStates: {}, pages: {}, sensitive: sens });
  assert.ok(!calls.some((c) => c.includes("badchannel")), "avoid-list source never requested");
  assert.equal(r.states.av!.state, "disabled_manual");
  assert.equal(r.summary.avoid_dropped, 1);
  const stored = JSON.stringify({ items: r.items, states: r.states, summary: r.summary });
  assert.ok(!leaksSensitive(stored, sens), "no sensitive name or avoid address in stored data");
  const leads = r.items.filter((i) => i.source_id === "lx-01");
  assert.ok(r.states["lx-01"]!.state === "ok");
  assert.ok(leads.every((i) => i.url.startsWith("https://lead.invalid/") && i.key.startsWith("https://lead.invalid/")), "posts of a sensitive source keep no address");
});

test("S-098: rule samples — multi-account, regional plan, leaked key, donated key, suspicious item (no card), forged documents (removed)", () => {
  // multi-account post → single-account card with the fixed responsibility line
  const multi = applyCardRules(cand({ multi_account_converted: true }), { title: "", text: "Make 5 accounts with temp mail to stack 1000 requests each", url: "https://news.example.com/m" }, false);
  assert.ok(multi.card && multi.card.body.includes(SINGLE_ACCOUNT_LINE_FA) && multi.card.section === "main");
  // regional plan → warning section, label «منطقه‌ای», fixed text
  const reg = applyCardRules(cand({}), { title: "", text: "The free Pro plan is only available in India for one year", url: "https://news.example.com/r" }, false);
  assert.ok(reg.card && reg.card.section === "warning" && reg.card.labels.includes(REGIONAL_LABEL_FA));
  assert.equal(telegramDraft(reg.card!, "https://site/x"), null, "warning section never goes to Telegram");
  // leaked key → warning, no link, no key, no name of who spread it
  const leakedText = mask("Found this key on GitHub, still works: sk-abcdefghijklmnopqrstuvwxyz123456");
  const leaked = applyCardRules(cand({ provider: "OpenAI" }), { title: "", text: leakedText, url: "https://t.me/someone/1" }, false);
  // س-۱۴۷: held for manual review while HOLD_KEY_CARDS is on (both layers agree, still no card)
  assert.ok(!leaked.card && /held for manual review/.test((leaked as { reason: string }).reason) && /\(leaked\)/.test((leaked as { reason: string }).reason));
  // donated key → label «اهدایی», the owner's announcement link, never the key
  const donatedText = mask("I'm sharing my API key for the community: sk-zyxwvutsrqponmlkjihgfedcba654321, limit 100 requests per day until Friday");
  const donated = applyCardRules(cand({}), { title: "", text: donatedText, url: "https://owner.example.com/announce" }, false);
  assert.ok(!donated.card && /\(donated\)/.test((donated as { reason: string }).reason));
  void DONATED_LABEL_FA;
  // suspicious: a key with no sign of leak or donation → no card
  const sus = applyCardRules(cand({}), { title: "", text: mask("api key: sk-qwertyuiopasdfghjklzxcvbnm987654 enjoy"), url: "https://t.me/x/2" }, false);
  assert.equal(sus.card, null);
  // forged documents → removed like rule 1, before any AI
  assert.equal(preDrop("Generate a fake student ID to get the student plan for free"), "forged_docs");
  assert.equal(extraRules("A free plan for students with a real .edu email").forged_docs, false);
});

test("S-098: AgentRouter fixed warning card: main address only, credit only from its own page", () => {
  const c = agentRouterCard(agentRouterCredit("Daily check-in gives $25 credit. Invite friends for more."));
  assert.equal(c.link, AGENTROUTER_URL);
  assert.ok(c.section === "warning" && /\$25/.test(cardText(c)));
  assert.ok(!/aff=/.test(cardText(c)));
});

test("S-098: output guard: no sensitive name or avoid address, no key, no referral parameter in a site card or Telegram draft", () => {
  const ok = applyCardRules(cand({}), { title: "", text: "1000 free requests a day", url: "https://example.ai" }, false);
  assert.ok(guardOutput(cardText(ok.card!), sens));
  assert.throws(() => guardOutput("Get it from boxtool now", sens), OutputLeak);
  assert.throws(() => guardOutput("see https://badsite.example/x", sens), OutputLeak);
  assert.throws(() => guardOutput("https://example.ai/?ref=abc", sens), OutputLeak);
  assert.throws(() => guardOutput("key sk-abcdefghijklmnopqrstuvwxyz123456", sens), OutputLeak);
  assert.equal(scrub("from boxtool by boxowner", sens), "from [حذف‌شده] by [حذف‌شده]");
});

test("S-098: the fixed page «what we do not cover» has the seven items, the warning paragraph and the three placements", async () => {
  const t = await readFile(new URL("content/not-covered.md", root), "utf8");
  for (const n of ["۱.", "۲.", "۳.", "۴.", "۵.", "۶.", "۷."]) assert.ok(t.includes(`## ${n}`), n);
  for (const h of ["## بخش هشدار", "## پیوند بالای صفحه‌ی اصلی", "## خط زیر بخش هشدار", "## پیام سنجاق‌شده‌ی کانال"]) assert.ok(t.includes(h), h);
  assert.ok(!leaksSensitive(t, sens));
});

test("S-098: the public repository holds no name or address from the sensitive groups (checked with the real secret when present)", async () => {
  const real = parseSensitive(process.env.RADAR_SENSITIVE);
  const lists = [sens, ...(real.names.length ? [real] : [])];
  const files = ["SPEC.md", "PROGRESS.md", "README.md", "config/sources.json", "config/blocklist.json", "content/not-covered.md"];
  for (const dir of ["src/output", "src/lib", "src/collectors"]) for (const f of await readdir(new URL(dir + "/", root))) files.push(`${dir}/${f}`);
  for (const f of files) {
    let t = "";
    try { t = await readFile(new URL(f, root), "utf8"); } catch { continue; }
    for (const l of lists) if (l !== sens) assert.ok(!leaksSensitive(t, l), `${f} holds a sensitive name`);
  }
  if (!real.names.length) console.log("RADAR_SENSITIVE not set: the real-name check runs in CI only");
});

test("S-147: code layer — Base64 key masked, Chinese/Russian donation and leak words, Base64 key is a key post", async () => {
  const { extraRules } = await import("../src/output/rules.js");
  const b64 = mask("gpt2.6 生图2000次 https://x.example/v1 base64 key:c2stZmFrZTAwMDBmYWtlMDAwMGZha2UwMDAwZmFrZTAwMDBmYWtl");
  assert.ok(/c2st…\[masked\]/.test(b64) && !/c2stZmFr/.test(b64));
  assert.equal(extraRules(b64).key, "suspicious");
  assert.equal(extraRules(mask("放一个公共 Key 给大家免费体验，总额度 $2000，用完即止 sk-abcdefghijklmnopqrstuvwxyz12")).key, "donated");
  assert.equal(extraRules(mask("Ключ утёк, ещё работает: sk-abcdefghijklmnopqrstuvwxyz12")).key, "leaked");
  assert.equal(extraRules(mask("user@mail.example Passw0rd!x shared account")).key, "suspicious");
  assert.ok(/Pa…\[masked\]/.test(mask("user@mail.example Passw0rd!x")));
  assert.equal(mask("contact me@x.com today https://github.com/foo/barbazquxquux"), "contact me@x.com today https://github.com/foo/barbazquxquux");
});

test("S-148: key gate — code reading a secret by name passes; a real key or a Base64 key in code fails; data files are masked in place", async () => {
  const { keysInCode } = await import("../src/lib/mask.js");
  assert.equal(keysInCode("const secret = process.env.RADAR_SENSITIVE;\nconst token = cfg.telegram.token;").length, 0);
  assert.equal(keysInCode('const k = "sk-abcdefghijklmnopqrstuvwxyz123456";').length, 1);
  assert.equal(keysInCode("key: c2stZmFrZTAwMDBmYWtlMDAwMGZha2UwMDAwZmFrZTAwMDBmYWtl").length, 1);
  const { mkdtemp, writeFile, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const d = await mkdtemp(join(tmpdir(), "kg-"));
  await writeFile(join(d, "a.jsonl"), JSON.stringify({ id: "x", text: "base64 key: c2stZmFrZTAwMDBmYWtlMDAwMGZha2UwMDAwZmFrZTAwMDBmYWtl" }) + "\n");
  const { keyGate } = await import("../src/leakcheck.js");
  const r = await keyGate(d);
  assert.equal(r.fixed.length, 1); assert.equal(r.left.length, 0);
  assert.ok(!/c2stZmFr/.test(await readFile(join(d, "a.jsonl"), "utf8")));
});
