// Step 4 tests: SPEC §6 ح (tool hunt), §10 rules 12, 13, 14, and the manager's four conditions (2026-12-19).
// Made-up names only: real names live in the repo secret and the encrypted hunt file, never in this repository.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Net } from "../src/lib/net.js";
import { HttpError } from "../src/lib/net.js";
import type { SourceConfig, SourcesFile } from "../src/lib/types.js";
import { boxUrlAllowed, leaksSensitive, parseSensitive } from "../src/lib/sensitive.js";
import { seal, unseal, vaultKey } from "../src/lib/vault.js";
import { classify, credibility, huntUrlAllowed, type RepoFacts } from "../src/hunt/filter.js";
import { REPO_LABEL_FA, repoNamesFromHtml, stripRepoRefs } from "../src/hunt/refs.js";
import { appendHuntInbox, applyRestores, emptyHuntState, WARN_THIRD_FA, HUNT_INBOX_PATH, HUNT_STATE_PATH, huntAvoid, runHunt, weekPrivate, weekPublic, type HuntConfig, type HuntState } from "../src/hunt/index.js";
import { collectAll } from "../src/collectors/index.js";

const root = new URL("../../", import.meta.url);
const NOW = new Date("2026-12-19T16:00:00Z");
const SECRET = JSON.stringify({ sources: [{ id: "bx-01", group: "box", type: "github_list", collector: "github_list", url: "https://github.com/boxowner/boxtool", repo: "boxowner/boxtool", weight: 1, enabled: true, needs_bypass: false }], avoid: ["github\\.com/badowner(/|$)"], names: ["boxowner", "boxtool", "badowner"], vault_key: "0123456789abcdef0123456789abcdef" });
const sens = parseSensitive(SECRET);
const HUNT_CFG: HuntConfig = {
  search: { topics: ["free-llm", "llm-gateway", "openai-proxy", "free-api"], lookback_days: 7, per_page: 30, min_interval_ms: 6500, max_per_minute: 10 },
  topic_page: "https://github.com/topics/{topic}",
  pages: [{ id: "hunt-github-trending-zh", url: "https://github.com/trending?spoken_language_code=zh", kind: "github_trending" }],
  max_checks_per_run: 15, max_check_failures: 2, keep_days: 180,
};

const facts = (p: Partial<RepoFacts>): RepoFacts => ({
  repo: "someone/tool", stars: 10, forks: 2, is_fork: false, parent: null, created_at: "2026-10-01T00:00:00Z", pushed_at: "2026-12-10T00:00:00Z", homepage: null,
  description: "An OpenAI-compatible gateway", files: ["README.md", "src/main.py", "src/router.py", "src/keys.py", "requirements.txt"], release_assets: [], commits: 5, contributors: 3,
  readme: "# Tool\nA gateway.", owner_repos: [], claimed_parent: null, parent_readme: null, ...p,
});

test("step 4, rule 12: a repo with no code, a ready-made executable and a fork claim is avoided automatically and never makes a card", () => {
  const c = classify(facts({ repo: "fakeowner/fake-tool", files: ["README.md", "LICENSE"], release_assets: ["FreeLLM-Setup-x64.exe"], commits: 1, description: "Enhanced version of a popular free LLM gateway, forked from the original" }), NOW);
  assert.equal(c.verdict, "avoid");
  assert.ok(c.signals.some((s) => s.signal === "no_code") && c.signals.some((s) => s.signal === "fake_fork"));
  assert.equal(c.can_card, false);
  assert.ok(c.reason_fa && c.reason_fa.startsWith("پرهیز خودکار چون") && c.reason_fa.split(".").filter((x) => x.trim()).length === 1, "س-۱۰۸: one plain Persian sentence per avoid");
  assert.ok(!c.reason_fa.includes("fakeowner") && !c.reason_fa.includes("fake-tool"));
});

test("step 4, rule 12: one sign only → «suspicious» with one plain Persian sentence (condition 3), no card", () => {
  const c = classify(facts({ repo: "realowner/one-sign", readme: "# Tool\nUpdated 2024-01-05: new release\nA gateway." }), NOW);
  assert.equal(c.verdict, "suspicious");
  assert.deepEqual(c.signals.map((s) => s.signal), ["readme_dates"]);
  assert.ok(c.reason_fa && c.reason_fa.startsWith("مشکوک چون") && c.reason_fa.trim().endsWith(".") && c.reason_fa.split(".").filter((x) => x.trim()).length === 1);
  assert.ok(!c.reason_fa.includes("realowner") && !c.reason_fa.includes("one-sign"), "the reason sentence names nothing");
  assert.equal(c.can_card, false);
  assert.equal(classify(facts({}), NOW).verdict, "clean");
});

test("step 4, rule 12: each of the six signs is detected", () => {
  const sig = (p: Partial<RepoFacts>) => classify(facts(p), NOW).signals.map((s) => s.signal);
  assert.ok(sig({ files: ["README.md"], release_assets: ["tool.zip"] }).includes("no_code"));
  assert.ok(sig({ commits: 2, description: "fork of another gateway" }).includes("fake_fork"));
  assert.ok(sig({ readme: "Added: multi key rotation, streaming, vision models", parent_readme: "Supports multi key rotation, streaming and vision models", claimed_parent: "orig/gw" }).includes("official_has_it"));
  assert.ok(sig({ files: ["README.md", "a.txt"], stars: 900, forks: 400 }).includes("stars_mismatch"));
  assert.ok(sig({ repo: "QuietMarbleLantern/x", owner_repos: [{ name: "Cursor-Windows-Version", description: "" }, { name: "x", description: "" }] }).includes("windows_clones"));
  assert.ok(sig({ owner_repos: [{ name: "PhotoApp-for-Windows", description: "" }, { name: "Editor-Portable", description: "" }] }).includes("windows_clones"));
  assert.ok(!sig({ owner_repos: [{ name: "Cataly_Desktop_App", description: "desktop app" }, { name: "age-verification-sample-windows-python", description: "" }, { name: "setup-tools-guide", description: "Windows setup notes" }] }).includes("windows_clones"), "ordinary repos that mention Windows are not clones");
  assert.ok(sig({ files: ["README.md"], stars: 15, created_at: "2026-12-16T00:00:00Z" }).includes("stars_mismatch"), "readme-only repo with fast stars");
  assert.ok(!sig({ files: ["README.md"], stars: 15, created_at: "2026-06-01T00:00:00Z" }).includes("stars_mismatch"), "an older readme-only list with some stars is fine");
  assert.ok(sig({ readme: "Release v2.1 — 2027-06-01" }).includes("readme_dates"));
});

test("step 4, rule 13: stars weigh zero in the credibility score of this family", () => {
  assert.equal(credibility(facts({ stars: 0 }), NOW), credibility(facts({ stars: 50_000 }), NOW));
  assert.ok(credibility(facts({ homepage: "https://tool.example.com", contributors: 4 }), NOW) > credibility(facts({ contributors: 1, files: ["README.md"] }), NOW));
});

test("step 4, rule 14: the hunt asks only for metadata paths; never an archive, a release file or code", () => {
  assert.ok(huntUrlAllowed("https://api.github.com/repos/o/r"));
  assert.ok(huntUrlAllowed("https://api.github.com/repos/o/r/releases?per_page=5"), "release list (asset names) is metadata");
  assert.ok(huntUrlAllowed("https://api.github.com/search/repositories?q=topic:free-llm"));
  for (const bad of ["https://api.github.com/repos/o/r/zipball", "https://api.github.com/repos/o/r/tarball/main", "https://github.com/o/r/releases/download/v1/x.exe",
    "https://api.github.com/repos/o/r/contents/src/main.py", "https://raw.githubusercontent.com/o/r/main/run.sh", "https://api.github.com/repos/o/r/releases/assets/1"]) assert.ok(!huntUrlAllowed(bad), bad);
  // Group ب: README, file list, data files and commit feeds only (default branch feed included).
  const box = (collector: SourceConfig["collector"], url: string) => ({ id: "bx-10", group: "box", collector, url } as SourceConfig);
  assert.ok(boxUrlAllowed(box("feed", "https://github.com/o/r/commits.atom")));
  assert.ok(!boxUrlAllowed(box("feed", "https://github.com/o/r/releases.atom")));
});

test("step 4: the secret's vault key keeps private files readable when the source lists in the secret change", () => {
  const changed = JSON.stringify({ ...JSON.parse(SECRET), sources: [], names: ["other"] });
  assert.deepEqual(vaultKey(SECRET), vaultKey(changed));
  const line = seal({ a: 1 }, SECRET);
  assert.deepEqual(unseal(line, changed), { a: 1 });
  assert.throws(() => unseal(line, JSON.stringify({ sources: [] })));
});

test("step 4: names on GitHub trending and Trendshift pages are read; ح posts keep no repo name", () => {
  assert.deepEqual(repoNamesFromHtml('<h2 class="h3 lh-condensed"><a href="/a-b/c_d">x</a></h2>', "github_trending"), ["a-b/c_d"]);
  assert.deepEqual(repoNamesFromHtml('{\\"full_name\\":\\"Own/Rep\\"}', "trendshift"), ["Own/Rep"]);
  const s = stripRepoRefs("Try https://github.com/gw-owner/free-gw and also github.com/gw-owner/free-gw/releases, or gw-owner/free-gw");
  assert.deepEqual(s.refs, ["gw-owner/free-gw"]);
  assert.ok(!/gw-owner|free-gw/.test(s.text) && s.text.includes(REPO_LABEL_FA));
  assert.deepEqual(stripRepoRefs("see https://github.com/topics/free-llm").refs, []);
});

// A fake GitHub: search, trending, repo metadata for three candidates (avoid / suspicious / clean) and one known.
function fakeGithub(log: string[]): Net {
  const meta = (full: string, extra: Record<string, unknown> = {}) => JSON.stringify({ full_name: full, stargazers_count: 5, forks_count: 1, fork: false, created_at: "2026-11-01T00:00:00Z", pushed_at: "2026-12-15T00:00:00Z", default_branch: "main", description: "", owner: { login: full.split("/")[0] }, ...extra });
  const tree = (paths: string[]) => JSON.stringify({ tree: paths.map((p) => ({ path: p, type: "blob" })), truncated: false });
  const repos: Record<string, Record<string, string>> = {
    "fakeowner/fake-gw": { "": meta("fakeowner/fake-gw", { description: "Modified version of a famous gateway, forked from it", stargazers_count: 700, forks_count: 350 }), tree: tree(["README.md"]), releases: JSON.stringify([{ assets: [{ name: "Gateway-Setup.exe" }] }]), commits: JSON.stringify([{}]), contributors: "[]", readme: "# Gateway", owner: "[]" },
    "realowner/one-sign": { "": meta("realowner/one-sign"), tree: tree(["README.md", "src/a.ts", "src/b.ts", "src/c.ts", "package.json", "tsconfig.json", "LICENSE"]), releases: "[]", commits: JSON.stringify([{}, {}, {}, {}, {}]), contributors: JSON.stringify([{ login: "a" }, { login: "b" }]), readme: "# Tool\nUpdated 2025-03-01: v1.2 release", owner: "[]" },
    "goodowner/good-gw": { "": meta("goodowner/good-gw", { homepage: "https://good-gw.example.com" }), tree: tree(["README.md", "src/a.go", "src/b.go", "src/c.go", "go.mod", "LICENSE", "Makefile"]), releases: "[]", commits: JSON.stringify([{}, {}, {}, {}, {}]), contributors: JSON.stringify([{ login: "a" }, { login: "b" }, { login: "dependabot[bot]", type: "Bot" }]), readme: "# Good gateway", owner: "[]" },
  };
  return {
    async fetchText(url) {
      log.push(url);
      const u = new URL(url);
      if (u.pathname === "/search/repositories") return { status: 200, url, text: JSON.stringify({ items: [{ full_name: "fakeowner/fake-gw" }, { full_name: "realowner/one-sign" }, { full_name: "boxowner/boxtool" }] }) };
      if (u.hostname === "github.com" && u.pathname === "/trending") return { status: 200, url, text: '<h2 class="h3 lh-condensed"><a href="/goodowner/good-gw">x</a></h2><h2 class="h3"><a href="/badowner/listed">y</a></h2>' };
      const m = u.pathname.match(/^\/repos\/([^/]+\/[^/]+)(?:\/(git\/trees|releases|commits|contributors|readme))?/);
      const um = u.pathname.match(/^\/users\/([^/]+)\/repos$/);
      if (um) return { status: 200, url, text: "[]" };
      if (m && repos[m[1]!]) { const k = m[2] === "git/trees" ? "tree" : m[2] ?? ""; return { status: 200, url, text: repos[m[1]!]![k] ?? "[]" }; }
      throw new HttpError(`HTTP 404 for ${url}`, 404);
    },
    async resolveFinal(x) { return x; },
  };
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir)) { const p = join(dir, e); if ((await stat(p)).isDirectory()) out.push(...(await walk(p))); else out.push(p); }
  return out;
}

test("step 4, condition 1: the hunt stores names only encrypted; the public summary has counts only; nothing becomes a card", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hunt-"));
  const log: string[] = [];
  const sleeps: number[] = [];
  const srcFile = { settings: {} as SourcesFile["settings"], sources: [] } as SourcesFile;
  // The ح lead sources filled the inbox during the hourly runs.
  await appendHuntInbox(dir, [{ repo: "goodowner/good-gw", source_id: "hunt-tg-x", at: NOW.toISOString() }], SECRET);
  const sum = await runHunt({ dataDir: dir, net: fakeGithub(log), cfg: HUNT_CFG, sources: srcFile, sens, secret: SECRET, now: NOW, sleep: async (ms) => { sleeps.push(ms); } });
  assert.equal(sum.searches, 4);
  assert.ok(sleeps.length === 3 && sleeps.every((ms) => ms >= 6000), "at most 10 searches a minute");
  assert.ok(log.every((u) => u.startsWith("https://github.com/trending") || huntUrlAllowed(u)), "only metadata paths (rule 14)");
  assert.equal(sum.known_skipped, 2, "the resource-box repo and the avoid-list repo are not hunted");
  assert.deepEqual(sum.verdicts, { avoid: 1, suspicious: 1, clean: 1 });
  assert.equal(sum.can_card, 0);
  assert.deepEqual(sum.week.auto_avoid.map((a) => a.n), [1]);
  assert.ok(sum.week.auto_avoid[0]!.signals.length >= 2, "condition 2: each automatic avoid with its signs");
  // Nothing readable anywhere in the data folder or the public summary.
  const names = ["fakeowner", "fake-gw", "realowner", "one-sign", "goodowner", "good-gw"];
  const pub = JSON.stringify(sum);
  for (const n of names) assert.ok(!pub.includes(n), `summary holds ${n}`);
  for (const f of await walk(dir)) { const t = await readFile(f, "utf8"); for (const n of names) assert.ok(!t.includes(n), `${f} holds ${n}`); }
  await assert.rejects(stat(join(dir, HUNT_INBOX_PATH)), "inbox emptied after the check");
  // The private file opens with the secret and holds the names, signs and the suspicious reason.
  const st = unseal<HuntState>(await readFile(join(dir, HUNT_STATE_PATH), "utf8"), SECRET);
  const w = weekPrivate(st, NOW);
  assert.equal(w.auto_avoid[0]!.repo, "fakeowner/fake-gw");
  assert.equal(w.suspicious[0]!.repo, "realowner/one-sign");
  assert.ok(w.suspicious[0]!.reason_fa.startsWith("مشکوک چون"));
  assert.equal(w.clean[0]!.repo, "goodowner/good-gw");
  assert.deepEqual(weekPublic(w), sum.week);
  // The automatic avoid joins the avoid filter of the hourly run.
  const ha = await huntAvoid(dir, SECRET);
  assert.ok(ha.avoid.some((re) => re.test("https://github.com/fakeowner/fake-gw")));
  assert.ok(!ha.avoid.some((re) => re.test("https://github.com/realowner/one-sign")), "suspicious is never avoided automatically");
  // A second day: nothing is checked twice.
  const again = await runHunt({ dataDir: dir, net: fakeGithub([]), cfg: HUNT_CFG, sources: srcFile, sens, secret: SECRET, now: NOW, sleep: async () => {} });
  assert.equal(again.checked, 0);
});

test("step 4, condition 1: without the secret the hunt reads nothing and stores nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hunt-"));
  const log: string[] = [];
  const sum = await runHunt({ dataDir: dir, net: fakeGithub(log), cfg: HUNT_CFG, sources: { settings: {} as SourcesFile["settings"], sources: [] }, sens: parseSensitive(undefined), secret: undefined, now: NOW, sleep: async () => {} });
  assert.equal(sum.secret, false);
  assert.equal(log.length, 0);
  assert.deepEqual(await walk(dir), []);
  assert.equal(await appendHuntInbox(dir, [{ repo: "a/b", source_id: "s", at: "" }], undefined), false);
  const old = JSON.stringify({ sources: [], avoid: [], names: [] }); // a secret without its vault_key: nothing stored
  assert.equal(await appendHuntInbox(dir, [{ repo: "a/b", source_id: "s", at: "" }], old), false);
  const s2 = await runHunt({ dataDir: dir, net: fakeGithub(log), cfg: HUNT_CFG, sources: { settings: {} as SourcesFile["settings"], sources: [] }, sens: parseSensitive(old), secret: old, now: NOW, sleep: async () => {} });
  assert.ok(s2.secret && !s2.secret_ready && log.length === 0);
  assert.deepEqual(await walk(dir), []);
});

test("step 4, condition 1: a ح lead post keeps no repo name in stored data; the name goes only to the hunt refs", async () => {
  const real = JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;
  const cfg: SourcesFile = { settings: { ...real.settings, min_domain_interval_ms: 0, bypass_available: false }, sources: [
    { id: "hunt-feed", group: "hah", type: "feed", collector: "feed", url: "https://forum.example.com/feed.xml", weight: 1, enabled: true, needs_bypass: false, hunt: true, lead_only: true },
    { id: "hunt-data", group: "hah", type: "github_list", collector: "data_diff", url: "https://api.github.com/repos/x/y/contents/sources.yaml", data_format: "text", weight: 1, enabled: true, needs_bypass: false, hunt: true, lead_only: true },
  ] };
  const rss = `<rss><channel><item><title>New free gateway gw-owner/free-gw</title><link>https://github.com/gw-owner/free-gw</link><description>Free credits through https://github.com/gw-owner/free-gw and https://provider.example.ai/free</description></item></channel></rss>`;
  let yaml = "- url: https://github.com/old-owner/old-list\n";
  const net: Net = { async fetchText(url) { return { status: 200, url, text: url.includes("sources.yaml") ? yaml : rss }; }, async resolveFinal(x) { return x; } };
  const before = process.env.RADAR_SENSITIVE;
  process.env.RADAR_SENSITIVE = SECRET; // keyed codes keep two repos apart without a name
  const prevStates = { "hunt-feed": { last_ok: "2026-12-18T00:00:00Z" }, "hunt-data": { last_ok: "2026-12-18T00:00:00Z" } } as never;
  const r1 = await collectAll(cfg, net, { now: NOW, seen: {}, groups: {}, prevStates, pages: {}, sensitive: sens });
  yaml += "- url: https://github.com/new-owner/new-gw\n";
  const r2 = await collectAll(cfg, net, { now: new Date(NOW.getTime() + 86_400_000), seen: r1.seen, groups: {}, prevStates, pages: { "hunt-data": r1.pages["hunt-data"]! }, sensitive: sens });
  const parts = { i1: r1.items, p1: r1.pages, s1: r1.summary, i2: r2.items, p2: r2.pages, s2: r2.summary, seen: r1.seen, g: r1.groups };
  const stored = JSON.stringify(Object.values(parts));
  for (const n of ["gw-owner", "free-gw", "old-owner", "new-owner", "new-gw"]) assert.ok(!stored.includes(n), `stored data holds ${n}`);
  assert.ok(r1.items[0]!.url.startsWith("https://lead.invalid/") && r1.items[0]!.text.includes("https://provider.example.ai/free"), "the rest of the post stays");
  assert.deepEqual(r1.huntRefs.map((x) => x.repo), ["gw-owner/free-gw"]);
  assert.deepEqual(r2.huntRefs.map((x) => x.repo), ["new-owner/new-gw"], "only the new line of the data file");
  if (before === undefined) delete process.env.RADAR_SENSITIVE; else process.env.RADAR_SENSITIVE = before;
});

test("step 4: the new public files hold no name from the sensitive groups (real secret in CI)", async () => {
  const real = parseSensitive(process.env.RADAR_SENSITIVE);
  const files = ["config/hunt.json", "config/sources.json", ".github/workflows/scout.yml"];
  for (const f of await readdir(new URL("src/hunt/", root))) files.push(`src/hunt/${f}`);
  for (const f of files) {
    const t = await readFile(new URL(f, root), "utf8");
    assert.ok(!leaksSensitive(t, sens), `${f}: fixture name`);
    if (real.names.length) assert.ok(!leaksSensitive(t, real), `${f} holds a sensitive name`);
  }
});

test("step 4: a check that cannot read the file list, releases, commits or the account's repos fails and waits; it is never classified on half the facts", async () => {
  const { gatherFacts } = await import("../src/hunt/filter.js");
  const net: Net = {
    async fetchText(url) {
      if (url.endsWith("/repos/o/r")) return { status: 200, url, text: JSON.stringify({ full_name: "o/r", default_branch: "main", owner: { login: "o" } }) };
      if (url.includes("/commits")) throw new HttpError("HTTP 500", 500);
      return { status: 200, url, text: "[]" };
    },
    async resolveFinal(x) { return x; },
  };
  await assert.rejects(gatherFacts(net, "o/r"));
});

// س-۱۰۸ (manager's approval 2026-12-20): restore with one line, account-level avoid never switches an existing source off, one-third warning.
test("س-۱۰۸: one restore line takes an automatic avoid back to its earlier state; it leaves the avoid filter and is never avoided again", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hunt-"));
  const srcFile = { settings: {} as SourcesFile["settings"], sources: [] } as SourcesFile;
  const first = await runHunt({ dataDir: dir, net: fakeGithub([]), cfg: HUNT_CFG, sources: srcFile, sens, secret: SECRET, now: NOW, sleep: async () => {} });
  assert.equal(first.verdicts.avoid, 1);
  let st = unseal<HuntState>(await readFile(join(dir, HUNT_STATE_PATH), "utf8"), SECRET);
  assert.equal(st.auto_avoid[0]!.n, 1, "every avoid has a number");
  const w0 = weekPrivate(st, NOW);
  assert.equal(w0.auto_avoid[0]!.n, 1);
  assert.ok(w0.auto_avoid[0]!.reason_fa.startsWith("پرهیز خودکار چون"), "private weekly report: the tool's name with one Persian sentence");
  assert.ok((await huntAvoid(dir, SECRET)).avoid.some((re) => re.test("https://github.com/fakeowner/fake-gw")));
  // The manager says «برگردان»: one number in config/overrides.json hunt_restore.
  const later = new Date(NOW.getTime() + 86_400_000);
  const second = await runHunt({ dataDir: dir, net: fakeGithub([]), cfg: HUNT_CFG, sources: srcFile, sens, secret: SECRET, now: later, sleep: async () => {}, restore: [1] });
  assert.equal(second.restored_now, 1);
  assert.equal(second.auto_avoid_total, 0);
  assert.equal(second.checked, 0, "a restored tool is not checked again");
  assert.equal(second.week.restored, 1);
  assert.ok(!(await huntAvoid(dir, SECRET)).avoid.some((re) => re.test("https://github.com/fakeowner/fake-gw")), "out of the avoid filter");
  st = unseal<HuntState>(await readFile(join(dir, HUNT_STATE_PATH), "utf8"), SECRET);
  const r = st.repos["fakeowner/fake-gw"]!;
  assert.ok(r.verdict === null && r.restored_at, "back to its earlier, unavoided state");
  // Running the same line again changes nothing; a new avoid gets the next number, never a reused one.
  const third = await runHunt({ dataDir: dir, net: fakeGithub([]), cfg: HUNT_CFG, sources: srcFile, sens, secret: SECRET, now: later, sleep: async () => {}, restore: [1] });
  assert.equal(third.restored_now, 0);
  const s2 = emptyHuntState();
  s2.auto_avoid.push({ n: 0, pattern: "x", repo: "a/b", at: NOW.toISOString(), signals: ["no_code", "fake_fork"] });
  assert.equal(applyRestores(s2, ["A/B"], NOW.toISOString()), 1, "a tool name works as well as a number");
  // The public status and the overrides file carry numbers only.
  assert.ok(!JSON.stringify(second).includes("fakeowner"));
  const ov = JSON.parse(await readFile(new URL("config/overrides.json", root), "utf8")) as { hunt_restore: unknown[] };
  assert.ok(Array.isArray(ov.hunt_restore) && ov.hunt_restore.every((x) => typeof x === "number"));
});

test("س-۱۰۸: an avoided account that also holds an existing source never switches that source off; it goes to the private report", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hunt-"));
  const tree = (paths: string[]) => JSON.stringify({ tree: paths.map((p) => ({ path: p, type: "blob" })), truncated: false });
  const net: Net = {
    async fetchText(url) {
      const u = new URL(url);
      if (u.pathname === "/search/repositories") return { status: 200, url, text: JSON.stringify({ items: [{ full_name: "cloneowner/new-gw" }] }) };
      if (u.hostname === "github.com") return { status: 200, url, text: "" };
      if (u.pathname === "/users/cloneowner/repos") return { status: 200, url, text: JSON.stringify([{ name: "Cursor-Windows-Version", description: "" }, { name: "Photoshop-for-Windows", description: "" }, { name: "known-list", description: "" }]) };
      if (u.pathname === "/repos/cloneowner/new-gw") return { status: 200, url, text: JSON.stringify({ full_name: "cloneowner/new-gw", stargazers_count: 3, forks_count: 0, fork: false, created_at: "Sun 2026-11-01 3:30 AM (UTC+03:30)", pushed_at: "Tue 2026-12-15 3:30 AM (UTC+03:30)", default_branch: "main", description: "", owner: { login: "cloneowner" } }) };
      if (u.pathname.endsWith("/git/trees/main")) return { status: 200, url, text: tree(["README.md"]) };
      if (u.pathname.endsWith("/releases")) return { status: 200, url, text: JSON.stringify([{ assets: [{ name: "Gateway-Setup.exe" }] }]) };
      if (u.pathname.endsWith("/commits")) return { status: 200, url, text: JSON.stringify([{}]) };
      if (u.pathname.endsWith("/readme")) return { status: 200, url, text: "# gw" };
      return { status: 200, url, text: "[]" };
    },
    async resolveFinal(x) { return x; },
  };
  const existing: SourceConfig = { id: "gh-known-list", group: "alef", type: "github_list", collector: "feed", url: "https://github.com/cloneowner/known-list/commits/main.atom", weight: 1, enabled: true, needs_bypass: false };
  const srcFile = { settings: {} as SourcesFile["settings"], sources: [existing] } as SourcesFile;
  const sum = await runHunt({ dataDir: dir, net, cfg: { ...HUNT_CFG, search: { ...HUNT_CFG.search, topics: ["free-llm"] }, pages: [] }, sources: srcFile, sens, secret: SECRET, now: NOW, sleep: async () => {} });
  assert.equal(sum.verdicts.avoid, 1);
  assert.equal(sum.week.owner_has_source, 1, "counted for the private report");
  const st = unseal<HuntState>(await readFile(join(dir, HUNT_STATE_PATH), "utf8"), SECRET);
  assert.equal(st.auto_avoid[0]!.owner_has_source, true);
  assert.equal(weekPrivate(st, NOW).auto_avoid[0]!.owner_has_source, true);
  const ha = await huntAvoid(dir, SECRET);
  assert.ok(ha.avoid.some((re) => re.test("https://github.com/cloneowner/new-gw")), "the new repo itself is avoided");
  assert.ok(!ha.avoid.some((re) => re.test(existing.url)), "the whole account is not avoided");
  // Even an account-wide pattern in the post filter never switches an existing source off (radar passes sourceAvoid).
  const real = JSON.parse(await readFile(new URL("config/sources.json", root), "utf8")) as SourcesFile;
  const cfg: SourcesFile = { settings: { ...real.settings, min_domain_interval_ms: 0, bypass_available: false }, sources: [existing] };
  const feed: Net = { async fetchText(url) { return { status: 200, url, text: "<feed></feed>" }; }, async resolveFinal(x) { return x; } };
  const wide = { ...sens, avoid: [...sens.avoid, /github\.com\/cloneowner(\/|$)/i], sourceAvoid: sens.avoid };
  const r = await collectAll(cfg, feed, { now: NOW, seen: {}, groups: {}, prevStates: {}, pages: {}, sensitive: wide });
  assert.notEqual(r.states[existing.id]!.state, "disabled_manual");
  assert.ok(!(r.states[existing.id]!.disabled_reason ?? "").startsWith("avoid"));
});

test("س-۱۰۸: a warning line tops the weekly report when suspicious and avoids together pass one third of the week's checks", () => {
  const mk = (verdict: "avoid" | "suspicious" | "clean", i: number) => ({ repo: `o${i}/r`, first_seen: NOW.toISOString(), found_by: [], last_checked: NOW.toISOString(), failures: 0, verdict, signals: verdict === "clean" ? [] : [{ signal: "no_code" as const, detail: "" }, ...(verdict === "avoid" ? [{ signal: "fake_fork" as const, detail: "" }] : [])], reason_fa: null, credibility: 1, account_level: false });
  const week = (v: ("avoid" | "suspicious" | "clean")[]) => { const st = emptyHuntState(); v.forEach((x, i) => { st.repos[`o${i}/r`] = mk(x, i); }); return weekPrivate(st, NOW); };
  const exact = week(["suspicious", "clean", "clean"]); // exactly one third: no warning
  assert.equal(exact.warn_third, false); assert.equal(exact.warn_fa, null);
  const over = week(["suspicious", "avoid", "clean", "clean", "clean"]); // 2 of 5
  assert.equal(over.warn_third, true); assert.equal(over.warn_fa, WARN_THIRD_FA);
  assert.equal(weekPublic(over).warn_third, true, "the public status has the yes/no only");
  assert.equal(week([]).warn_third, false, "no checks, no warning");
});
