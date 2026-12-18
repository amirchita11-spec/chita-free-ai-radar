// Step 3 (S-098): how a candidate becomes the text of a site card and a Telegram draft, with the new rules applied.
// Phase 7 (site) and phase 8 (Telegram) render from these; every output passes the guard: no name or address
// from the sensitive groups, no key, no referral parameter.
import type { Candidate } from "../ai/types.js";
import { RELAY_WARNING_FA } from "../ai/safety.js";
import { mask } from "../lib/mask.js";
import { leaksSensitive, type Sensitive } from "../lib/sensitive.js";
import { AGENTROUTER_TEXT_FA, AGENTROUTER_URL, DONATED_LABEL_FA, DONATED_WARNING_FA, extraRules, LEAKED_KEY_TEMPLATE_FA, REGIONAL_LABEL_FA, REGIONAL_WARNING_FA, RELAY_LABEL_FA, SINGLE_ACCOUNT_LINE_FA } from "./rules.js";
import type { AiItem } from "../ai/types.js";

export interface CardView { section: "main" | "warning"; labels: string[]; title: string; body: string[]; link: string | null }
export type RuleOutcome = { card: CardView } | { card: null; reason: string };

/** Applies rules 3, 4, 7 and 11 to an extracted candidate (code layer; the post text is already masked). */
export function applyCardRules(c: Candidate, item: Pick<AiItem, "text" | "title" | "url">, fromSensitive: boolean): RuleOutcome {
  const x = extraRules(`${item.title}\n${item.text}`);
  if (x.forged_docs) return { card: null, reason: "forged documents (rule 7 border → rule 1): removed" };
  if (x.key === "suspicious") return { card: null, reason: "shared key, not sure whether leaked or donated (rule 11): no card" };
  if (x.key === "leaked") {
    return { card: { section: "warning", labels: ["هشدار"], title: `کلید پخش‌شده‌ی ${c.provider}`, body: [LEAKED_KEY_TEMPLATE_FA.replace("{service}", c.provider)], link: null } };
  }
  if (x.key === "donated") {
    // the owner's own announcement, never the key; a post from a sensitive source is never linked
    return { card: { section: "warning", labels: [DONATED_LABEL_FA], title: c.title_fa, body: [c.what_you_get_fa, DONATED_WARNING_FA], link: fromSensitive ? null : item.url } };
  }
  const labels: string[] = [];
  const body = [c.what_you_get_fa, ...c.conditions_fa];
  let section = c.section;
  if (c.warning_level === "unofficial") { labels.push(RELAY_LABEL_FA); body.push(RELAY_WARNING_FA); section = "warning"; }
  if (x.regional) { labels.push(REGIONAL_LABEL_FA); body.push(REGIONAL_WARNING_FA); section = "warning"; }
  if (c.multi_account_converted) body.push(SINGLE_ACCOUNT_LINE_FA);
  return { card: { section, labels, title: c.title_fa, body, link: c.official_url } };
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
  if (v.section !== "main") return null;
  return [v.title, ...v.body, pageUrl].join("\n");
}

export class OutputLeak extends Error { constructor() { super("output holds a sensitive name, an avoid-list address, a key or a referral parameter"); this.name = "OutputLeak"; } }

/** Guard every site or Telegram output must pass. */
export function guardOutput(text: string, s: Sensitive): string {
  if (leaksSensitive(text, s)) throw new OutputLeak();
  if (mask(text) !== text) throw new OutputLeak();
  if (/[?&](?:ref|aff|invite|inv|referral|start)\w*=/i.test(text)) throw new OutputLeak();
  return text;
}
