// Step 4: SPEC §6 ح (hunting free gateway tools, D-088) with the rule-12 filter (D-089) and rule 13 (D-090).
// Runs once a day in the scout workflow. Every repo found (GitHub search, GitHub topics pages as fallback, GitHub
// trending, Trendshift, and the encrypted inbox filled by the ح lead sources) is checked with the filter; nothing
// becomes a card. Manager's conditions (2026-12-19): names and addresses of what the filter finds are stored only
// encrypted (state/review/tool-hunt.enc); the public status gets counts only; the private weekly part lists every
// automatic avoid with its signs and every suspicious item with a one-sentence reason.
import { readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Net } from "../lib/net.js";
import type { Sensitive } from "../lib/sensitive.js";
import type { SourcesFile } from "../lib/types.js";
import { hasVaultKey, seal, unseal } from "../lib/vault.js";
import { avoidPattern, avoidReasonFa, classify, gatherFacts, SIGNALS, type Signal, type Verdict } from "./filter.js";
import { repoNamesFromHtml, repoNamesFromSearch } from "./refs.js";

export const HUNT_STATE_PATH = "state/review/tool-hunt.enc";
export const HUNT_INBOX_PATH = "state/review/hunt-inbox.enc";
const DAY = 86_400_000;

export interface HuntConfig {
  search: { topics: string[]; lookback_days: number; per_page: number; min_interval_ms: number; max_per_minute: number };
  topic_page: string; // fallback, "{topic}" replaced
  pages: { id: string; url: string; kind: "github_trending" | "trendshift" }[];
  max_checks_per_run: number;
  max_check_failures: number;
  keep_days: number;
}

export interface HuntRepo {
  repo: string; first_seen: string; found_by: string[]; last_checked: string | null; failures: number;
  verdict: Verdict | null; signals: { signal: Signal; detail: string }[]; reason_fa: string | null; credibility: number | null; account_level: boolean;
  /** س-۱۰۸: set when the manager restored an automatic avoid; never checked or avoided again. */
  restored_at?: string | null;
}
/** س-۱۰۸: every automatic avoid has a number (builder's own handle); owner_has_source = the account also holds an existing source. */
export interface AutoAvoid { n: number; pattern: string; repo: string; at: string; signals: Signal[]; owner_has_source?: boolean }
export interface HuntState {
  v: 1; repos: Record<string, HuntRepo>; pending: string[]; auto_avoid: AutoAvoid[];
  next_n?: number; restored?: { n: number; repo: string; at: string; signals: Signal[] }[];
}
export interface InboxRef { repo: string; source_id: string; at: string }

export interface HuntPlace { id: string; ok: boolean; found: number; error?: string }
/** Public summary (status file): counts only, never a name, an address or a hash of one. */
export interface HuntSummary {
  at: string; secret: boolean; secret_ready: boolean; state_readable: boolean; places: HuntPlace[]; searches: number; inbox_refs: number;
  candidates_new: number; known_skipped: number; checked: number; check_failed: number; pending_left: number;
  verdicts: Record<Verdict, number>; signals: Record<Signal, number>; auto_avoid_total: number; can_card: 0;
  week: { auto_avoid: { n: number; signals: Signal[] }[]; suspicious: number; clean: number; checked: number; restored: number; owner_has_source: number; warn_third: boolean };
  restored_now: number;
}
/** Private weekly part (only inside the encrypted file and the builder's private report). */
export interface HuntWeekPrivate {
  auto_avoid: { n: number; repo: string; reason_fa: string; signals: { signal: Signal; detail: string }[]; account_level: boolean; owner_has_source: boolean }[];
  suspicious: { repo: string; reason_fa: string; detail: string }[];
  clean: { repo: string; credibility: number }[];
  restored: { n: number; repo: string; at: string }[];
  checked: number;
  /** س-۱۰۸ (manager's item 4): suspicious + avoid above one third of the week's checks. */
  warn_third: boolean;
  warn_fa: string | null;
}

export const emptyHuntState = (): HuntState => ({ v: 1, repos: {}, pending: [], auto_avoid: [], next_n: 1, restored: [] });
export const WARN_THIRD_FA = "هشدار: این هفته بیش از یک‌سوم بررسی‌ها مشکوک یا پرهیز شد؛ صافی بند ۱۲ را بازبینی کنیم.";

/** Older files: avoids without a number get one, in order. */
export function numberAvoids(st: HuntState): void {
  st.restored ??= [];
  let next = Math.max(st.next_n ?? 1, ...st.auto_avoid.map((a) => (a.n ?? 0) + 1), ...st.restored.map((r) => r.n + 1));
  for (const a of st.auto_avoid) if (!a.n) a.n = next++;
  st.next_n = next;
}

/** س-۱۰۸ (manager's item 3): one line in config/overrides.json (hunt_restore) takes an automatic avoid back to its
 * earlier state: out of the avoid filter, back to an unavoided candidate, never checked or avoided again. */
export function applyRestores(st: HuntState, restore: (number | string)[], iso: string): number {
  numberAvoids(st);
  let done = 0;
  for (const want of restore) {
    const i = st.auto_avoid.findIndex((a) => (typeof want === "number" ? a.n === want : a.repo.toLowerCase() === String(want).toLowerCase()));
    if (i < 0) continue;
    const a = st.auto_avoid.splice(i, 1)[0]!;
    st.restored!.push({ n: a.n, repo: a.repo, at: iso, signals: a.signals });
    const r = st.repos[a.repo.toLowerCase()];
    if (r) Object.assign(r, { verdict: null, account_level: false, reason_fa: null, restored_at: iso });
    done++;
  }
  return done;
}
const zeroSignals = () => Object.fromEntries(SIGNALS.map((s) => [s, 0])) as Record<Signal, number>;
const errText = (err: unknown) => (err instanceof Error ? `${err.name}${"status" in err ? ` ${(err as { status: number }).status}` : ""}` : "error");

async function readText(path: string): Promise<string | null> {
  try { return await readFile(path, "utf8"); } catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return null; throw err; }
}

export async function loadHuntState(dataDir: string, secret: string): Promise<HuntState | null> {
  const t = await readText(join(dataDir, HUNT_STATE_PATH));
  if (t === null || !t.trim()) return emptyHuntState();
  try { return unseal<HuntState>(t, secret); } catch { return null; } // wrong key: never overwrite
}

export async function saveHuntState(dataDir: string, st: HuntState, secret: string): Promise<void> {
  const f = join(dataDir, HUNT_STATE_PATH);
  await mkdir(dirname(f), { recursive: true });
  await writeFile(f, seal(st, secret) + "\n", "utf8");
}

/** Radar side: appends the repo refs of the ح lead sources, encrypted. Without the secret nothing is stored. */
export async function appendHuntInbox(dataDir: string, refs: InboxRef[], secret: string | undefined): Promise<boolean> {
  if (!refs.length || !hasVaultKey(secret)) return false;
  const { appendFile } = await import("node:fs/promises");
  const f = join(dataDir, HUNT_INBOX_PATH);
  await mkdir(dirname(f), { recursive: true });
  await appendFile(f, seal(refs, secret) + "\n", "utf8");
  return true;
}

async function readInbox(dataDir: string, secret: string): Promise<InboxRef[]> {
  const t = await readText(join(dataDir, HUNT_INBOX_PATH));
  if (!t) return [];
  const out: InboxRef[] = [];
  for (const line of t.split("\n").filter((l) => l.trim())) { try { out.push(...unseal<InboxRef[]>(line, secret)); } catch { /* other key: skipped */ } }
  return out;
}

/** Radar side: the automatic avoids join the avoid filter (patterns and names), read from the encrypted file. */
export async function huntAvoid(dataDir: string, secret: string | undefined): Promise<{ avoid: RegExp[]; names: string[] }> {
  if (!secret?.trim()) return { avoid: [], names: [] };
  const st = await loadHuntState(dataDir, secret);
  if (!st) return { avoid: [], names: [] };
  return {
    avoid: st.auto_avoid.map((a) => new RegExp(a.pattern, "i")),
    names: st.auto_avoid.flatMap((a) => [a.repo, ...(st.repos[a.repo.toLowerCase()]?.account_level ? [a.repo.split("/")[0]!] : [])]).filter((n) => n.length >= 4),
  };
}

export function weekPrivate(st: HuntState, now: Date): HuntWeekPrivate {
  numberAvoids(st);
  const cut = now.getTime() - 7 * DAY;
  const recent = Object.values(st.repos).filter((r) => r.last_checked && Date.parse(r.last_checked) >= cut && (r.verdict || r.restored_at));
  const byRepo = new Map(st.auto_avoid.map((a) => [a.repo.toLowerCase(), a]));
  const avoids = recent.filter((r) => r.verdict === "avoid").map((r) => {
    const a = byRepo.get(r.repo.toLowerCase());
    return { n: a?.n ?? 0, repo: r.repo, reason_fa: r.reason_fa ?? avoidReasonFa(r.signals.map((x) => x.signal)), signals: r.signals, account_level: r.account_level, owner_has_source: !!a?.owner_has_source };
  });
  const suspicious = recent.filter((r) => r.verdict === "suspicious").map((r) => ({ repo: r.repo, reason_fa: r.reason_fa ?? "", detail: r.signals[0]?.detail ?? "" }));
  const clean = recent.filter((r) => r.verdict === "clean").map((r) => ({ repo: r.repo, credibility: r.credibility ?? 0 }));
  const restored = (st.restored ?? []).filter((x) => Date.parse(x.at) >= cut).map(({ n, repo, at }) => ({ n, repo, at }));
  const checked = recent.length;
  // A restored item counts as checked; it was avoided when checked, so it still counts toward the share.
  const flagged = avoids.length + suspicious.length + recent.filter((r) => r.restored_at).length;
  const warn = checked > 0 && flagged * 3 > checked;
  return { auto_avoid: avoids, suspicious, clean, restored, checked, warn_third: warn, warn_fa: warn ? WARN_THIRD_FA : null };
}

/** The public half of the weekly part: numbered avoids with their signs, and counts. No names (condition 2). */
export function weekPublic(w: HuntWeekPrivate): HuntSummary["week"] {
  return {
    auto_avoid: w.auto_avoid.map((a) => ({ n: a.n, signals: a.signals.map((s) => s.signal) })), suspicious: w.suspicious.length, clean: w.clean.length,
    checked: w.checked, restored: w.restored.length, owner_has_source: w.auto_avoid.filter((a) => a.owner_has_source).length, warn_third: w.warn_third,
  };
}

export interface HuntOptions {
  dataDir: string; net: Net; cfg: HuntConfig; sources: SourcesFile; sens: Sensitive; secret: string | undefined;
  now?: Date; sleep?: (ms: number) => Promise<void>;
  /** س-۱۰۸: config/overrides.json hunt_restore (avoid numbers, or a tool name the manager gave). */
  restore?: (number | string)[];
}

export async function runHunt(o: HuntOptions): Promise<HuntSummary> {
  const now = o.now ?? new Date();
  const iso = now.toISOString();
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const sum: HuntSummary = {
    at: iso, secret: !!o.secret?.trim(), secret_ready: hasVaultKey(o.secret), state_readable: false, places: [], searches: 0, inbox_refs: 0, candidates_new: 0, known_skipped: 0,
    checked: 0, check_failed: 0, pending_left: 0, verdicts: { avoid: 0, suspicious: 0, clean: 0 }, signals: zeroSignals(), auto_avoid_total: 0, can_card: 0,
    week: { auto_avoid: [], suspicious: 0, clean: 0, checked: 0, restored: 0, owner_has_source: 0, warn_third: false }, restored_now: 0,
  };
  // Without the secret (with its vault_key) nothing private can be stored, so the hunt does not run (condition 1).
  if (!hasVaultKey(o.secret)) return sum;
  const st = await loadHuntState(o.dataDir, o.secret);
  if (!st) return sum; // unreadable with this secret: left untouched for the builder
  sum.state_readable = true;
  sum.restored_now = applyRestores(st, o.restore ?? [], iso);

  const found = new Map<string, { repo: string; by: string }>();
  const take = (names: string[], by: string) => { for (const n of names) if (!found.has(n.toLowerCase())) found.set(n.toLowerCase(), { repo: n, by }); };

  // 1. GitHub search (repo token, at most max_per_minute searches a minute); topics page only when search fails.
  const since = new Date(now.getTime() - o.cfg.search.lookback_days * DAY).toISOString().slice(0, 10);
  const gap = Math.max(o.cfg.search.min_interval_ms, Math.ceil(60_000 / o.cfg.search.max_per_minute));
  const headers: Record<string, string> = { accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`; // never logged
  let fallbackBlocked = false;
  for (const [i, topic] of o.cfg.search.topics.entries()) {
    if (i > 0) await sleep(gap);
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(`topic:${topic} created:>${since}`)}&sort=stars&order=desc&per_page=${o.cfg.search.per_page}`;
    const id = `hunt-search-${topic}`;
    sum.searches++;
    try {
      const names = repoNamesFromSearch((await o.net.fetchText(url, { headers })).text);
      take(names, id); sum.places.push({ id, ok: true, found: names.length });
    } catch (err) {
      sum.places.push({ id, ok: false, found: 0, error: errText(err) });
      const pid = `hunt-topic-page-${topic}`;
      if (fallbackBlocked) { sum.places.push({ id: pid, ok: false, found: 0, error: "skipped after 429" }); continue; }
      try {
        const names = repoNamesFromHtml((await o.net.fetchText(o.cfg.topic_page.replace("{topic}", encodeURIComponent(topic)), { headers: { accept: "text/html" } })).text, "github_topic");
        take(names, pid); sum.places.push({ id: pid, ok: true, found: names.length });
      } catch (e2) {
        if ("status" in (e2 as object) && (e2 as { status: number }).status === 429) fallbackBlocked = true;
        sum.places.push({ id: pid, ok: false, found: 0, error: errText(e2) });
      }
    }
  }
  // 2. Listing pages (GitHub trending in Chinese, Trendshift).
  for (const p of o.cfg.pages) {
    try {
      const names = repoNamesFromHtml((await o.net.fetchText(p.url, { headers: { accept: "text/html" } })).text, p.kind);
      take(names, p.id); sum.places.push({ id: p.id, ok: true, found: names.length });
    } catch (err) { sum.places.push({ id: p.id, ok: false, found: 0, error: errText(err) }); }
  }
  // 3. The encrypted inbox from the ح lead sources.
  const inbox = await readInbox(o.dataDir, o.secret);
  sum.inbox_refs = inbox.length;
  for (const r of inbox) take([r.repo], `inbox:${r.source_id}`);
  if (inbox.length) sum.places.push({ id: "hunt-inbox", ok: true, found: new Set(inbox.map((r) => r.repo.toLowerCase())).size });

  // Known repos are not hunted again: the sensitive groups, the avoid list and the public source list.
  const known = new Set<string>();
  const knownOwners = new Set<string>();
  for (const s of [...o.sources.sources, ...o.sens.sources]) {
    if (s.repo) { known.add(s.repo.toLowerCase()); knownOwners.add(s.repo.split("/")[0]!.toLowerCase()); }
    const m = s.url.match(/github\.com\/([^/]+)\/([^/?#]+)|api\.github\.com\/repos\/([^/]+)\/([^/?#]+)|raw\.githubusercontent\.com\/([^/]+)\/([^/?#]+)/i);
    if (m) {
      const owner = (m[1] ?? m[3] ?? m[5])!, name = (m[2] ?? m[4] ?? m[6])!;
      known.add(`${owner}/${name.replace(/\.git$/, "")}`.toLowerCase()); knownOwners.add(owner.toLowerCase());
    }
  }
  const isKnown = (r: string) => known.has(r.toLowerCase()) || o.sens.avoid.some((re) => re.test(`https://github.com/${r}`)) || st.auto_avoid.some((a) => new RegExp(a.pattern, "i").test(`https://github.com/${r}`));

  for (const [k, f] of found) {
    const prev = st.repos[k];
    if (prev) { if (!prev.found_by.includes(f.by)) prev.found_by.push(f.by); continue; }
    if (isKnown(f.repo)) { sum.known_skipped++; continue; }
    st.repos[k] = { repo: f.repo, first_seen: iso, found_by: [f.by], last_checked: null, failures: 0, verdict: null, signals: [], reason_fa: null, credibility: null, account_level: false };
    st.pending.push(k);
    sum.candidates_new++;
  }

  // 4. Rule-12 check, at most max_checks_per_run a day; the rest waits for the next day.
  const queue = [...new Set(st.pending)];
  const todo = queue.slice(0, o.cfg.max_checks_per_run);
  const left: string[] = queue.slice(o.cfg.max_checks_per_run);
  for (const k of todo) {
    const r = st.repos[k];
    if (!r) continue;
    try {
      const facts = await gatherFacts(o.net, r.repo);
      const c = classify(facts, now);
      // س-۱۰۸: an account that also holds an existing source is never avoided as a whole; only this repo is,
      // and the private weekly report brings the account to the manager for a decision.
      const ownerHasSource = knownOwners.has(facts.repo.split("/")[0]!.toLowerCase());
      const accountLevel = c.account_level && !ownerHasSource;
      Object.assign(r, { last_checked: iso, verdict: c.verdict, signals: c.signals, reason_fa: c.reason_fa, credibility: c.credibility, account_level: accountLevel, failures: 0 });
      sum.checked++; sum.verdicts[c.verdict]++;
      for (const s of c.signals) sum.signals[s.signal]++;
      if (c.verdict === "avoid") {
        numberAvoids(st);
        st.auto_avoid.push({ n: st.next_n!, pattern: avoidPattern(facts.repo, accountLevel), repo: facts.repo, at: iso, signals: c.signals.map((s) => s.signal), ...(c.account_level && ownerHasSource ? { owner_has_source: true } : {}) });
        st.next_n! += 1;
      }
    } catch {
      r.failures++; sum.check_failed++;
      if (r.failures < o.cfg.max_check_failures) left.push(k);
    }
  }
  st.pending = left;
  sum.pending_left = left.length;
  // Old clean and unchecked entries are forgotten after keep_days; avoids stay (they feed the avoid filter).
  const cut = now.getTime() - o.cfg.keep_days * DAY;
  for (const [k, r] of Object.entries(st.repos)) if (r.verdict !== "avoid" && !r.restored_at && Date.parse(r.last_checked ?? r.first_seen) < cut && !st.pending.includes(k)) delete st.repos[k];
  sum.auto_avoid_total = st.auto_avoid.length;
  sum.week = weekPublic(weekPrivate(st, now));

  await saveHuntState(o.dataDir, st, o.secret);
  await rm(join(o.dataDir, HUNT_INBOX_PATH), { force: true });
  return sum;
}
