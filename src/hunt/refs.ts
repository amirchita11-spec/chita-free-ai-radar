// Step 4 (manager's condition 1): GitHub repo names found by the group ح places are never stored readable on the
// public branches. In posts of the new ح lead sources every GitHub repo reference is replaced by a fixed label and
// the names go only to the encrypted hunt inbox; the daily hunt checks them with the rule-12 filter.
export const REPO_LABEL_FA = "[مخزن گیت‌هاب؛ در بررسی]";

// Paths under github.com that are not repositories.
const NOT_OWNER = new Set(["topics", "trending", "orgs", "features", "sponsors", "settings", "login", "signup", "marketplace", "apps", "about", "pricing",
  "explore", "collections", "events", "search", "notifications", "pulls", "issues", "codespaces", "enterprise", "team", "customer-stories", "security",
  "readme", "site", "repos", "contact", "join", "new", "organizations", "users", "resources", "solutions", "github-copilot", "copilot", "models", "nonprofit", "premium-support"]);
const REF = /(?:https?:\/\/(?:www\.)?|(?<![\w.\/-])(?:www\.)?)(?:github\.com|raw\.githubusercontent\.com)\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100})[^\s"'<>)\]]*/gi;

export function normRepo(owner: string, name: string): string | null {
  const n = name.replace(/\.git$/i, "").replace(/[.,;:!?]+$/, "");
  if (!n || NOT_OWNER.has(owner.toLowerCase()) || n === "." || n === "..") return null;
  return `${owner}/${n}`;
}

/** The repo references in a text (owner/name, deduped, case kept from the first sighting). */
export function repoRefs(text: string): string[] {
  const out = new Map<string, string>();
  for (const m of text.matchAll(REF)) {
    const r = normRepo(m[1]!, m[2]!);
    if (r && !out.has(r.toLowerCase())) out.set(r.toLowerCase(), r);
  }
  return [...out.values()];
}

/** Removes every repo reference (link or bare github.com path) and the bare "owner/name" words of the refs found. */
/** tag: a keyed (secret) short code per repo, so two different repos stay different lines without showing a name. */
export function stripRepoRefs(text: string, known: string[] = [], tag?: (repo: string) => string): { text: string; refs: string[] } {
  const own = repoRefs(text);
  const refs = [...new Map([...own, ...known].map((r) => [r.toLowerCase(), r])).values()];
  const label = (r: string | null) => (r && tag ? REPO_LABEL_FA.replace("]", ` ${tag(r)}]`) : REPO_LABEL_FA);
  let out = text.replace(REF, (m, o: string, n: string) => { const r = normRepo(o, n); return r ? label(r) : m; });
  for (const r of refs) out = out.replace(new RegExp(`(?<![\\w/-])${r.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "gi"), label(r));
  return { text: out, refs: own };
}

/** Repo names in an HTML listing page (GitHub trending, GitHub topics, Trendshift). */
export function repoNamesFromHtml(html: string, kind: "github_trending" | "github_topic" | "trendshift"): string[] {
  const out = new Map<string, string>();
  const add = (o: string, n: string) => { const r = normRepo(o, n); if (r && !out.has(r.toLowerCase())) out.set(r.toLowerCase(), r); };
  if (kind === "github_trending") {
    for (const m of html.matchAll(/<h2[^>]*>\s*<a[^>]*href="\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)"/g)) add(m[1]!, m[2]!);
  } else if (kind === "github_topic") {
    for (const m of html.matchAll(/<h3[^>]*>[\s\S]{0,600}?href="\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)"/g)) add(m[1]!, m[2]!);
    for (const m of html.matchAll(/data-hydro-click="[^"]*"[^>]*href="\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)"/g)) add(m[1]!, m[2]!);
  } else {
    for (const m of html.matchAll(/full_name\\?"\s*:\s*\\?"([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+?)\\?"/g)) add(m[1]!, m[2]!);
    if (out.size === 0) for (const m of html.matchAll(/>\s*([A-Za-z0-9-]{2,39})\s*\/\s*([A-Za-z0-9_.-]{2,100})\s*</g)) if (!/^\d+$/.test(m[1]!) && !/^(CI|UI|UX|AI|ML|I|O)$/i.test(m[1]!)) add(m[1]!, m[2]!);
  }
  return [...out.values()];
}

/** Repo names from a GitHub search API answer. */
export function repoNamesFromSearch(json: string): string[] {
  const j = JSON.parse(json) as { items?: { full_name?: string }[] };
  return (j.items ?? []).map((i) => i.full_name ?? "").filter((x) => /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(x));
}
