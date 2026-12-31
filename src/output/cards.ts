// Step 3 (S-098): how a candidate becomes the text of a site card and a Telegram draft, with the new rules applied.
// Phase 7 (site) and phase 8 (Telegram) render from these; every output passes the guard: no name or address
// from the sensitive groups, no key, no referral parameter.
import type { Candidate } from "../ai/types.js";
import { RELAY_CREDIT_LABEL_FA, RELAY_CREDIT_WARNING_FA, RELAY_WARNING_FA } from "../ai/safety.js";
import type { Sensitive } from "../lib/sensitive.js";
import { guardReason } from "./review.js";
import { AGENTROUTER_TEXT_FA, AGENTROUTER_URL, DONATED_LABEL_FA, DONATED_WARNING_FA, extraRules, type ExtraRules, type KeyKind, LEAKED_KEY_TEMPLATE_FA, REGIONAL_LABEL_FA, REGIONAL_WARNING_FA, RELAY_LABEL_FA, SINGLE_ACCOUNT_LINE_FA } from "./rules.js";
import type { AiItem } from "../ai/types.js";
import { dedupeLines, intlCardWording } from "../ai/details.js";

/** س-۱۴۷: true until the manager approves the key rule after the manual review. */
export const HOLD_KEY_CARDS = true;

export interface CardView { section: "main" | "warning"; labels: string[]; title: string; body: string[]; link: string | null }
export type RuleOutcome = { card: CardView } | { card: null; reason: string };

/** Applies rules 3, 4, 7 and 11 to an extracted candidate (code layer; the post text is already masked). */
export function applyCardRules(c: Candidate, item: Pick<AiItem, "text" | "title" | "url">, fromSensitive: boolean): RuleOutcome {
  const x = combineRules(extraRules(`${item.title}\n${item.text}`), c.ai_rules);
  if (x.forged_docs) return { card: null, reason: "forged documents (rule 7 border → rule 1): removed" };
  if (x.key === "suspicious") return { card: null, reason: "shared key, not sure whether leaked or donated (rule 11): no card" };
  // س-۱۴۷ (manager 2026-12-30 17:53, item 1): until the manual review of the shared-key posts is decided, no key post
  // becomes a card, even when both layers agree; every one goes to the sealed manual key list (radar.ts).
  if (x.key && HOLD_KEY_CARDS) return { card: null, reason: `shared key (${x.key}), held for manual review (س-۱۴۷): no card` };
  if (x.key === "leaked") {
    return { card: { section: "warning", labels: ["هشدار"], title: `کلید پخش‌شده‌ی ${c.provider}`, body: [LEAKED_KEY_TEMPLATE_FA.replace("{service}", c.provider)], link: null } };
  }
  if (x.key === "donated") {
    // the owner's own announcement, never the key; a post from a sensitive source is never linked
    return { card: { section: "warning", labels: [DONATED_LABEL_FA], title: c.title_fa, body: [c.what_you_get_fa, DONATED_WARNING_FA], link: fromSensitive ? null : item.url } };
  }
  // س-۱۰۹, rule 8: any candidate for AgentRouter becomes the fixed card (main address only, credit never from posts).
  if (isAgentRouter(c.official_url) || /\bagentrouter\.org\b/i.test(`${item.title}\n${item.text}`)) return { card: agentRouterCard(null) };
  const labels: string[] = [];
  const body = [c.what_you_get_fa, ...c.conditions_fa];
  let section = c.section;
  if (c.warning_level === "unofficial" && c.relay_credit) { labels.push(RELAY_CREDIT_LABEL_FA); body.push(RELAY_CREDIT_WARNING_FA); section = "main"; } // س-۱۵۲
  else if (c.warning_level === "unofficial") { labels.push(RELAY_LABEL_FA); body.push(RELAY_WARNING_FA); section = "warning"; }
  if (x.regional) { labels.push(REGIONAL_LABEL_FA); body.push(REGIONAL_WARNING_FA); section = "warning"; }
  if (c.multi_account_converted) body.push(SINGLE_ACCOUNT_LINE_FA);
  // س-۱۱۴: no line that only repeats another; a card rule is always «کارت بین‌المللی».
  return { card: { section, labels, title: c.title_fa, body: dedupeLines(body.map(intlCardWording)), link: c.official_url } };
}

/** S-099: code layer and AI layer together. Rule 7: either layer says regional → regional. Rule 11 ("only when
 * sure"): a key card needs both layers to agree; any disagreement or "unsure" → suspicious (no card). */
export function combineRules(code: ExtraRules, ai: Candidate["ai_rules"]): ExtraRules {
  if (!ai) return code;
  const regional = !code.forged_docs && (code.regional || ai.regional);
  const a = ai.shared_key === "none" ? null : ai.shared_key === "unsure" ? "suspicious" : ai.shared_key;
  let key: KeyKind = code.key;
  if (code.key !== a) key = code.key === null && a === null ? null : "suspicious";
  return { forged_docs: code.forged_docs, regional, key };
}

export function isAgentRouter(url: string | null | undefined): boolean {
  if (!url) return false;
  try { return /(^|\.)agentrouter\.org$/i.test(new URL(url).hostname); } catch { return false; }
}

/** Rule 8: the fixed AgentRouter card; the credit is the one read from its own page, never from posts. */
export function agentRouterCard(creditFromPage: string | null): CardView {
  return { section: "warning", labels: [RELAY_LABEL_FA], title: "ایجنت‌روتر", body: [AGENTROUTER_TEXT_FA, ...(creditFromPage ? [`اعتبار طبق صفحه‌ی خودش در آخرین بازبینی: ${creditFromPage}`] : [])], link: AGENTROUTER_URL };
}

export function cardText(v: CardView): string {
  return [v.labels.length ? `[${v.labels.join("، ")}]` : "", v.title, ...v.body, v.link ?? ""].filter(Boolean).join("\n");
}

/** Telegram draft (phase 8 sends it): only main-section cards; the warning section never goes to Telegram (D-022). */
export function telegramDraft(v: CardView, pageUrl: string): string | null {
  if (v.section !== "main" || v.labels.includes(RELAY_CREDIT_LABEL_FA)) return null; // س-۱۵۲: relay cards never go to Telegram (D-022 unchanged)
  return [v.title, ...v.body, pageUrl].join("\n");
}

export class OutputLeak extends Error { constructor() { super("output holds a sensitive name, an avoid-list address, a key or a referral parameter"); this.name = "OutputLeak"; } }

/** Guard check (throws). Publishing code uses guardOrReview (src/output/review.ts) so that a rejected text goes to
 * the manager's private review list instead of being dropped or changed (S-099). */
export function guardOutput(text: string, s: Sensitive): string {
  if (guardReason(text, s)) throw new OutputLeak();
  return text;
}
