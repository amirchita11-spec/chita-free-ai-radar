// Step 4: SPEC §10 rule 12 (tool and repo filter, D-089) and rule 13 (stars count zero, D-090).
// Every repo or tool the group ح hunt finds is checked here before anything else. Two or more signs → full avoid
// (group ج) automatically, never a card; one sign → "suspicious" with a one-sentence Persian reason for the
// manager, never a card; none → candidate for the resource-box watch (group ب), only on the manager's decision.
// Rule 14: only metadata, the file list, the release asset NAMES and the README text are read; no code, no archive
// and no release file is ever downloaded or run.
import type { Net } from "../lib/net.js";

export type Signal = "no_code" | "fake_fork" | "official_has_it" | "stars_mismatch" | "windows_clones" | "readme_dates";
export const SIGNALS: Signal[] = ["no_code", "fake_fork", "official_has_it", "stars_mismatch", "windows_clones", "readme_dates"];
export type Verdict = "avoid" | "suspicious" | "clean";

/** What the filter knows about one repo (all from public metadata; never code). */
export interface RepoFacts {
  repo: string; // owner/name
  stars: number;
  forks: number;
  is_fork: boolean;
  parent: string | null; // GitHub fork parent
  created_at: string;
  pushed_at: string | null;
  homepage: string | null;
  description: string;
  files: string[] | null; // file paths from the tree listing (null: not readable or truncated)
  release_assets: string[]; // asset names only
  commits: number; // commits on the default branch, counted up to 5
  contributors: number; // human contributors, counted up to 10
  readme: string;
  owner_repos: { name: string; description: string }[]; // the account's other public repos
  claimed_parent: string | null; // repo named as "fork of / based on" in the description or README
  parent_readme: string | null;
}

export interface SignalHit { signal: Signal; detail: string }
export interface Classification {
  verdict: Verdict;
  signals: SignalHit[];
  reason_fa: string | null; // one plain sentence for every suspicious item (manager's condition 3)
  credibility: number; // rule 13: stars weight zero
  account_level: boolean; // avoid the whole account (signal 5)
  can_card: false; // nothing from the hunt ever becomes a card (SPEC §6 ح)
}

const CODE_EXT = /\.(py|js|mjs|cjs|ts|tsx|jsx|go|rs|java|kt|kts|c|cc|cpp|h|hpp|cs|rb|php|swift|sh|bash|ps1|lua|dart|vue|svelte|scala|zig|ex|exs|clj|hs|ml|r|pl|nim|v|sol)$/i;
const BINARY_EXT = /\.(exe|msi|zip|7z|rar|dmg|pkg|apk|appimage|deb|rpm|bin|jar|scr|bat|cmd)$/i;
const FORK_CLAIM = /\b(fork(?:ed)?\s+(?:of|from)|based\s+on|modified\s+version\s+of|enhanced\s+version\s+of)\b|分支|派生|魔改|基于/i;
const ADDED = /\b(added|adds|new\s+feature|now\s+supports?|support\s+for|includes?)\b|新增|增加|添加|加入|支持/i;
// A repo named as a Windows build of some tool ("X-Windows", "X-for-windows", "X-win-version", "X-setup", "X-exe"),
// or a crack/keygen; or a description that says it is the Windows version/port of something.
const WINDOWS_NAME = /(?:^|[-_.])(?:for[-_.]?)?windows(?:[-_.]?(?:version|edition|port|build|release|x64|app))?$|(?:^|[-_.])win(?:64|32|x64)?[-_.](?:version|edition|port|build|release)$|[-_.](?:exe|setup|installer|portable)$|crack|keygen|activator/i;
const WINDOWS_DESC = /\bwindows\s+(?:version|port|build|edition)\s+of\b|\bfor\s+windows\s+(?:pc|free\s+download)|free\s+download\s+for\s+windows/i;
const STOP = new Set(["with", "from", "that", "this", "your", "have", "will", "more", "than", "into", "also", "support", "supports", "added", "adds", "feature", "features", "version", "new", "now", "includes", "include", "free", "using", "and", "the", "for"]);
const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const DAY = 86_400_000;

/** Account names like "QuietMarbleLantern" or "user48213": generated rather than chosen. */
export function meaninglessName(owner: string): boolean {
  return /^(?:[A-Z][a-z]{2,}){3,}\d*$/.test(owner) || /^[a-z]+[-_]?\d{4,}$/i.test(owner) || /^[a-z0-9]{14,}$/.test(owner) && !/[aeiou]{1}.*[aeiou].*[aeiou]/.test(owner);
}

/** Dates written on changelog-like README lines (updated, release, version, 更新 ...). */
export function readmeDates(readme: string): number[] {
  const out: number[] = [];
  for (const line of readme.split(/\r?\n/)) {
    if (!/(updat|releas|version|changelog|\bv\d+\.\d+|更新|发布|版本|最新)/i.test(line)) continue;
    for (const m of line.matchAll(/\b(20\d\d)[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) out.push(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
    for (const m of line.matchAll(/(20\d\d)年(\d{1,2})月(\d{1,2})日/g)) out.push(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
    for (const m of line.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(20\d\d)\b/gi)) out.push(Date.UTC(+m[3]!, MONTHS[m[1]!.toLowerCase().slice(0, 3)]!, +m[2]!));
  }
  return out.filter((t) => Number.isFinite(t));
}

const words = (t: string) => [...new Set((t.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) ?? []).filter((w) => !STOP.has(w)))];
const fa = (n: number) => n.toLocaleString("fa-IR");

/** Rule 13: credibility without stars (real contributors, readable code, activity, an official page). */
export const STAR_WEIGHT = 0;
export function credibility(f: RepoFacts, now: Date): number {
  const code = (f.files ?? []).filter((p) => CODE_EXT.test(p)).length;
  const active = !!f.pushed_at && now.getTime() - Date.parse(f.pushed_at) <= 90 * DAY && f.commits >= 3;
  let home = false;
  try { home = !!f.homepage && !/(^|\.)github\.com$/i.test(new URL(f.homepage).hostname); } catch { home = false; }
  return (f.contributors >= 2 ? 1 : 0) + (code >= 3 ? 1 : 0) + (active ? 1 : 0) + (home ? 1 : 0) + STAR_WEIGHT * Math.log10(1 + f.stars);
}

/** Rule 12: the six signs. Pure; the facts are gathered by gatherFacts. */
export function detectSignals(f: RepoFacts, now: Date): SignalHit[] {
  const hits: SignalHit[] = [];
  const files = f.files ?? [];
  const codeFiles = files.filter((p) => CODE_EXT.test(p)).length;
  const binaries = [...f.release_assets, ...files].filter((p) => BINARY_EXT.test(p));
  const known = f.files !== null;
  // 1. No code; only a readme and ready-made executables in the releases.
  if (known && codeFiles === 0 && binaries.length > 0) hits.push({ signal: "no_code", detail: `0 code files, ${binaries.length} executable or archive files` });
  // 2. Claims to be a fork but has none of the original project's history (one or two changes).
  const claims = !!f.claimed_parent || FORK_CLAIM.test(`${f.description}\n${f.readme.slice(0, 4000)}`);
  if (claims && f.commits <= 2) hits.push({ signal: "fake_fork", detail: `claims a fork, ${f.commits} commits of its own` });
  // 3. What it says it added, the original project already has officially.
  if (f.parent_readme) {
    const added = words(f.readme.split(/\r?\n/).filter((l) => ADDED.test(l)).join(" ")).slice(0, 30);
    const parent = f.parent_readme.toLowerCase();
    const inParent = added.filter((w) => parent.includes(w));
    if (added.length >= 2 && inParent.length / added.length >= 0.6) hits.push({ signal: "official_has_it", detail: `${inParent.length} of ${added.length} claimed additions already in the original` });
  }
  // 4. Stars and forks out of proportion to the content.
  const small = known && (codeFiles === 0 || files.length <= 6);
  // A readme-only repo younger than 30 days with ten or more stars: stars that fast come only from promotion.
  const young = Date.parse(f.created_at) > now.getTime() - 30 * DAY;
  if ((small && (f.stars >= 100 || f.forks >= 30)) || (known && codeFiles === 0 && files.length <= 3 && young && f.stars >= 10) || (f.forks >= 50 && f.forks > 2 * f.stars) || (f.stars >= 200 && f.commits <= 2)) {
    hits.push({ signal: "stars_mismatch", detail: `${f.stars} stars, ${f.forks} forks, ${files.length} files, ${f.commits} commits` });
  }
  // 5. The account holds several "Windows versions" of other well-known tools (or a generated name with one).
  const owner = f.repo.split("/")[0] ?? "";
  const self = f.repo.split("/")[1] ?? "";
  const clones = f.owner_repos.filter((r) => r.name !== self && (WINDOWS_NAME.test(r.name) || WINDOWS_DESC.test(r.description))).length;
  if (clones >= 2 || (clones >= 1 && meaninglessName(owner))) hits.push({ signal: "windows_clones", detail: `${clones} other repos look like Windows builds of other tools${meaninglessName(owner) ? ", generated-looking account name" : ""}` });
  // 6. Dates in the readme do not fit the repo's creation date.
  const created = Date.parse(f.created_at);
  const dates = readmeDates(f.readme);
  const before = dates.filter((t) => t < created - 30 * DAY).length;
  const future = dates.filter((t) => t > now.getTime() + 2 * DAY).length;
  if (before + future > 0) hits.push({ signal: "readme_dates", detail: `${before} release dates before the repo existed, ${future} in the future` });
  return hits;
}

/** The manager's condition 3: one plain Persian sentence per suspicious item. */
export function reasonFa(h: SignalHit, f: RepoFacts): string {
  const files = (f.files ?? []).length;
  switch (h.signal) {
    case "no_code": return `مشکوک چون هیچ فایل کدی ندارد و فقط فایل اجرایی یا فشرده‌ی آماده می‌دهد؛ نشانه‌ی دیگری پیدا نشد.`;
    case "fake_fork": return `مشکوک چون می‌گوید انشعاب یک پروژه‌ی دیگر است ولی خودش فقط ${fa(f.commits)} تغییر دارد؛ نشانه‌ی دیگری پیدا نشد.`;
    case "official_has_it": return `مشکوک چون چیزهایی که می‌گوید اضافه کرده، در پروژه‌ی اصلی به‌شکل رسمی هست؛ نشانه‌ی دیگری پیدا نشد.`;
    case "stars_mismatch": return `مشکوک چون ${fa(f.stars)} ستاره و ${fa(f.forks)} انشعاب دارد ولی محتوایش کم است (${fa(files)} فایل و ${fa(f.commits)} تغییر)؛ نشانه‌ی دیگری پیدا نشد.`;
    case "windows_clones": return `مشکوک چون همین حساب چند «نسخه‌ی ویندوزی» از ابزارهای معروف دیگر هم دارد؛ نشانه‌ی دیگری پیدا نشد.`;
    case "readme_dates": return `مشکوک چون تاریخ‌های معرفی‌نامه با تاریخ ساخت مخزن جور نیست؛ نشانه‌ی دیگری پیدا نشد.`;
  }
}

/** Manager's order 2026-12-20: one plain Persian sentence for every automatic avoid (private weekly report only). */
const SIGN_FA: Record<Signal, string> = {
  no_code: "کد ندارد و فقط فایل اجرایی آماده می‌دهد",
  fake_fork: "ادعای انشعاب دارد ولی تاریخچه‌ی پروژه‌ی اصلی را ندارد",
  official_has_it: "چیزی که می‌گوید اضافه کرده در پروژه‌ی اصلی رسمی هست",
  stars_mismatch: "ستاره و انشعابش با محتوایش جور نیست",
  windows_clones: "حسابش چند نسخه‌ی ویندوزی از ابزارهای معروف دیگر دارد",
  readme_dates: "تاریخ‌های معرفی‌نامه با تاریخ ساخت مخزن جور نیست",
};
export function avoidReasonFa(signals: Signal[]): string {
  const parts = signals.map((s) => SIGN_FA[s]);
  const joined = parts.length > 1 ? `${parts.slice(0, -1).join("، ")} و ${parts[parts.length - 1]}` : parts[0] ?? "";
  return `پرهیز خودکار چون ${joined}.`;
}

export function classify(f: RepoFacts, now: Date): Classification {
  const signals = detectSignals(f, now);
  const verdict: Verdict = signals.length >= 2 ? "avoid" : signals.length === 1 ? "suspicious" : "clean";
  return {
    verdict, signals,
    reason_fa: verdict === "suspicious" ? reasonFa(signals[0]!, f) : verdict === "avoid" ? avoidReasonFa(signals.map((x) => x.signal)) : null,
    credibility: credibility(f, now),
    account_level: verdict === "avoid" && signals.some((s) => s.signal === "windows_clones"),
    can_card: false,
  };
}

/** Avoid pattern for the avoid filter (repo, or the whole account when signal 5 is among the signs). */
export function avoidPattern(repo: string, accountLevel: boolean): string {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const [owner, name] = repo.split("/");
  return accountLevel ? `github\\.com/${esc(owner!)}(/|$)` : `github\\.com/${esc(owner!)}/${esc(name!)}(/|$|\\.git)`;
}

/** Rule 14 for the hunt: the only GitHub API paths the filter may request. */
const ALLOWED_API = [
  /^\/repos\/[^/]+\/[^/]+$/, /^\/repos\/[^/]+\/[^/]+\/git\/trees\/[^/]+$/, /^\/repos\/[^/]+\/[^/]+\/releases$/,
  /^\/repos\/[^/]+\/[^/]+\/commits$/, /^\/repos\/[^/]+\/[^/]+\/contributors$/, /^\/repos\/[^/]+\/[^/]+\/readme$/,
  /^\/users\/[^/]+\/repos$/, /^\/search\/repositories$/,
];
export function huntUrlAllowed(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.hostname !== "api.github.com") return false;
  return ALLOWED_API.some((re) => re.test(u.pathname));
}

function apiHeaders(raw = false): Record<string, string> {
  const h: Record<string, string> = { accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json" };
  const tok = process.env.GITHUB_TOKEN;
  if (tok) h.authorization = `Bearer ${tok}`; // never logged
  return h;
}

async function api<T>(net: Net, url: string, fallback: T, raw = false): Promise<T> {
  if (!huntUrlAllowed(url)) throw new Error("hunt: request outside the allowed metadata paths (rule 14)");
  try {
    const r = await net.fetchText(url, { headers: apiHeaders(raw), maxBytes: 3_000_000 });
    return raw ? (r.text as unknown as T) : (JSON.parse(r.text) as T);
  } catch (err) {
    if (fallback === undefined) throw err;
    return fallback;
  }
}

const REPO_IN_TEXT = /github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9_.-]{1,100})/g;

/** Gathers the facts for one repo: metadata only (rule 14). Throws when the repo itself cannot be read. */
export async function gatherFacts(net: Net, repo: string): Promise<RepoFacts> {
  const base = `https://api.github.com/repos/${repo}`;
  const m = await api<Record<string, unknown> | undefined>(net, base, undefined);
  if (!m || typeof m !== "object" || !m.full_name) throw new Error("hunt: repo metadata missing");
  const branch = String(m.default_branch ?? "HEAD");
  // The tree, releases, commits and the account's repos decide signs: when one cannot be read the check fails and is
  // retried the next day, never classified on half the facts. An empty repo answers 409 for the tree: no files.
  const tree = await api<{ tree?: { path: string; type: string }[]; truncated?: boolean } | null>(net, `${base}/git/trees/${encodeURIComponent(branch)}?recursive=1`, undefined as never).catch((e: unknown) => {
    if (e && typeof e === "object" && "status" in e && (e as { status: number }).status === 409) return { tree: [], truncated: false };
    throw e;
  });
  const rel = await api<{ assets?: { name: string }[] }[]>(net, `${base}/releases?per_page=5`, undefined as never);
  const commits = await api<unknown[]>(net, `${base}/commits?per_page=5`, undefined as never).catch((e: unknown) => {
    if (e && typeof e === "object" && "status" in e && (e as { status: number }).status === 409) return [];
    throw e;
  });
  const contrib = await api<{ login?: string; type?: string }[]>(net, `${base}/contributors?per_page=10`, []);
  const readme = await api<string>(net, `${base}/readme`, "", true);
  const owner = String((m.owner as { login?: string } | undefined)?.login ?? repo.split("/")[0]);
  const ownerRepos = await api<{ name: string; description: string | null }[]>(net, `https://api.github.com/users/${owner}/repos?per_page=100&sort=updated`, undefined as never);
  const parent = (m.parent as { full_name?: string } | undefined)?.full_name ?? null;
  let claimed: string | null = null;
  const desc = String(m.description ?? "");
  for (const line of `${desc}\n${readme.slice(0, 4000)}`.split(/\r?\n/)) {
    if (!FORK_CLAIM.test(line)) continue;
    for (const x of line.matchAll(REPO_IN_TEXT)) { const r = `${x[1]}/${x[2]!.replace(/\.git$|[).,]+$/g, "")}`; if (r.toLowerCase() !== repo.toLowerCase()) { claimed = r; break; } }
    if (claimed) break;
  }
  const original = parent ?? claimed;
  const parentReadme = original ? await api<string>(net, `https://api.github.com/repos/${original}/readme`, "", true) : null;
  return {
    repo: String(m.full_name), stars: Number(m.stargazers_count ?? 0), forks: Number(m.forks_count ?? 0), is_fork: !!m.fork, parent,
    created_at: String(m.created_at ?? new Date(0).toISOString()), pushed_at: (m.pushed_at as string | null) ?? null, homepage: (m.homepage as string | null) || null,
    description: desc, files: tree && Array.isArray(tree.tree) && !tree.truncated ? tree.tree.filter((t) => t.type === "blob").map((t) => t.path) : null,
    release_assets: (Array.isArray(rel) ? rel : []).flatMap((r) => (r.assets ?? []).map((a) => a.name)),
    commits: Array.isArray(commits) ? commits.length : 0,
    contributors: (Array.isArray(contrib) ? contrib : []).filter((c) => c.type !== "Bot" && !/\[bot\]$/.test(c.login ?? "")).length,
    readme: readme.slice(0, 60_000), owner_repos: (Array.isArray(ownerRepos) ? ownerRepos : []).map((r) => ({ name: r.name, description: r.description ?? "" })),
    claimed_parent: claimed, parent_readme: parentReadme ? parentReadme.slice(0, 60_000) : null,
  };
}
