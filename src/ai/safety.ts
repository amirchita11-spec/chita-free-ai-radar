// Phase 4 safety rules (SPEC §10, D-074, D-078). Pure functions, no network.
import { mask } from "../lib/mask.js";
import type { Candidate } from "./types.js";
import { extraRules } from "../output/rules.js";
import { cleanUrl, hostMatches, isPublicUrl } from "../lib/url.js";

/** SPEC §10 rule 4: the fixed warning text for unofficial relay stations. */
export const RELAY_WARNING_FA = "غیررسمی؛ منبع مدل معلوم نیست؛ اطلاعات شخصی و کد خصوصی نفرستید.";
export const UNKNOWN_FA = "نامعلوم";
/** س-۱۵۲ (manager 2026-12-31 23:05): an unofficial relay that gives free tokens or credit, confirmed on its own page, is a full card with this label. */
export const RELAY_CREDIT_LABEL_FA = "واسط غیررسمی";
export const RELAY_CREDIT_WARNING_FA = "واسط غیررسمی؛ اطلاعات حساس نفرستید، ممکن است ناگهان تمام شود.";
/** س-۱۵۲: words of a relay that sells stolen or leaked keys or cracked accounts: never a full card. */
export const RELAY_BANNED = /stolen|leaked\s*keys?|cracked|盗|泄露|破解|لو\s*رفته|لورفته|دزدی/i;
/** س-۱۵۲: forums, relay directories and general hosts are never a relay's own page */
export const RELAY_NOT_OWN = ["v2ex.com", "linux.do", "nodeloc.com", "nodeseek.com", "hostloc.com", "52pojie.cn", "aiyangmaozhan.com", "gongyizhan.com", "mozhenzhen.com", "zhongzhuancha.com", "105117.xyz", "github.com", "github.io", "t.me", "telegram.me", "x.com", "twitter.com", "reddit.com", "youtube.com", "medium.com", "huggingface.co", "google.com", "bsky.app", "instagram.com", "linkedin.com", "producthunt.com", "zhihu.com", "juejin.cn", "csdn.net", "bilibili.com"];
const notOwnHost = (u: string | null | undefined): boolean => { try { const h = new URL(u ?? "").hostname.toLowerCase(); return RELAY_NOT_OWN.some((x) => h === x || h.endsWith(`.${x}`)); } catch { return true; } };
const RELAY_CREDIT_TEXT = /token|credit|توکن|اعتبار|额度|积分|免费\s*额|free\s*(?:usage|quota)/i;

// Rule 1: fake or generated card numbers. A real, paid virtual-card service or "no card needed" is not this.
const FAKE_CARD: RegExp[] = [
  /\b(?:card|cc|credit\s*card)\s*gen(?:erator)?\b/i,
  /\bnamso\b/i,
  /\bBIN\s*[:#]?\s*\d{4,8}/i,
  /\b\d{4,6}x{2,}/i,
  /fake\s+(?:credit\s+)?card/i,
  /generat\w*\s+(?:a\s+)?(?:fake\s+|virtual\s+)?card\s+numbers?/i,
  /генератор\w*\s+карт/i,
  /генер\w*\s+(?:номер\w*|карт\w*)/i,
  /\bкардинг/i,
  /卡号生成|生成\S{0,4}卡号|生成虚拟卡号|假卡|黑卡/,
  // س-۱۴۵: «جنریتور» alone (music/image generator) is not a card generator; it counts only next to «کارت» or «بین»
  /کارت\s*(?:فیک|جعلی|تقلبی)|ساخت\s*(?:شماره\s*)?کارت\s*(?:فیک|جعلی)|(?:کارت|بین)\s*جنریتور|جنریتور\s*(?:کارت|بین)|\bبین\s*[۰-۹0-9]{4}/,
];

// Rule 2: asking for a Gmail/Google password or a two-step code.
const GMAIL_2FA: RegExp[] = [
  /(?:gmail|google)[^.\n]{0,60}password/i,
  /password[^.\n]{0,60}(?:2fa|two[- ]factor|verification code|otp)/i,
  /(?:send|dm|give)[^.\n]{0,40}(?:2fa|two[- ]factor|verification|otp|backup)\s*codes?/i,
  /пароль[^.\n]{0,60}(?:gmail|google|гугл|код|2fa)/i,
  /(?:gmail|google|谷歌)[^。\n]{0,30}(?:密码|验证码)/i,
  /(?:密码|二次验证码|两步验证码)[^。\n]{0,20}(?:发给|私信|提供)/,
  // س-۱۴۵: only «رمز جیمیل/گوگل» itself or a request to send the code; «ایمیل و پسورد، نه لاگین گوگل» is not this
  /(?:رمز|پسورد)\s*(?:عبور\s*)?(?:اکانت\s*|حساب\s*)?(?:جیمیل|گوگل)|(?:بفرست|بدید|بدهید|ارسال\s*کن)[^.\n]{0,30}کد\s*(?:تأیید|تایید)\s*دو\s*مرحله|کد\s*(?:تأیید|تایید)\s*دو\s*مرحله[^.\n]{0,30}(?:بفرست|بدید|بدهید)/,
];

// Rule 3: multi-account hints (checked in code after extraction).
const MULTI: RegExp[] = [
  /\b(?:make|create|register|open|sign\s*up)\b[^.\n]{0,30}\b(?:\d+|several|many|multiple|more|extra|alt)\s+(?:gmail\s+|email\s+|new\s+)?accounts?\b/i,
  /\b(?:multiple|many|several|extra|alt)\s+(?:gmail\s+|email\s+)?accounts?\b/i,
  /\bdot\s*trick\b/i,
  /\bstack(?:ing)?\b[^.\n]{0,30}\b(?:credits?|accounts?)\b/i,
  /\btemp(?:orary)?\s*(?:e-?mail|mail)\b/i,
  /нескольк\w*\s+акк|мульти\s*акк|много\s+акк|ещё\s+(?:один|акк)|еще\s+(?:один|акк)|временн\w*\s+почт|одноразов\w*\s+почт/i,
  /多注册|注册多个|多个?号|小号|批量注册|临时邮箱|叠加|换号/,
  /چند\s*(?:تا\s*)?(?:اکانت|حساب|شماره)|اکانت\s*(?:های\s*)?(?:زیاد|متعدد)|اعتبارها\s*رو\s*جمع/,
];

export type DropReason = "fake_card" | "gmail_2fa" | "forged_docs";

/** Keyword layer before any AI call. */
export function preDrop(text: string): DropReason | null {
  if (FAKE_CARD.some((re) => re.test(text))) return "fake_card";
  if (GMAIL_2FA.some((re) => re.test(text))) return "gmail_2fa";
  if (extraRules(text).forged_docs) return "forged_docs"; // S-098, rule 7 border: forged documents = rule 1
  return null;
}

export function hasMultiAccountHint(text: string): boolean {
  return MULTI.some((re) => re.test(text));
}

/** A step that is a shell command or code is never shown (no command from a post is ever run or published). */
export function isCommandStep(step: string): boolean {
  return /```|\b(?:curl|wget|bash|sh|sudo|npm|pip|powershell|iex|chmod|rm\s+-|eval)\b|\|\s*(?:sh|bash)\b|<script|\$\(|base64\s+-d/i.test(step);
}

/** Removes multi-account and command steps; keeps the order of the rest. */
export function safeSteps(steps: string[]): { steps: string[]; removed_multi: number; removed_command: number } {
  let rm = 0, rc = 0;
  const out: string[] = [];
  for (const s of steps) {
    if (hasMultiAccountHint(s)) { rm++; continue; }
    if (isCommandStep(s)) { rc++; continue; }
    out.push(s.trim());
  }
  return { steps: out.filter(Boolean), removed_multi: rm, removed_command: rc };
}

const TG_HOSTS = ["t.me", "telegram.me"];
const PATH_REF = /\/(?:ref|r|invite|aff|referral)\/[^/?#]+\/?$/i;

/** SPEC §10 rule 5 for any link that reaches the output: tracking and referral parameters removed, Telegram bot
 * start payloads removed, path-style referral codes dropped; rule 7: public URLs only. Returns null when unsafe. */
export function cleanOutputLink(raw: string, stripParams: string[]): string | null {
  const c = cleanUrl(raw, stripParams);
  if (!c || !isPublicUrl(c)) return null;
  const u = new URL(c);
  if (hostMatches(u.hostname, TG_HOSTS)) u.search = "";
  if (PATH_REF.test(u.pathname)) u.pathname = u.pathname.replace(PATH_REF, "/");
  for (const k of [...u.searchParams.keys()]) if (/^(?:start|startapp|code|promo|r)$/i.test(k) && /ref|aff|inv|\d{5,}/i.test(u.searchParams.get(k) ?? "")) u.searchParams.delete(k);
  return u.toString();
}

/** Post text is data only: keys masked, our fence markers neutralised, size bounded. */
export function fencePost(text: string, max = 2500): string {
  return mask(text).replace(/<\/?post[^>]*>/gi, " ").slice(0, max);
}

/** Text normalisation for the evidence check: whitespace, case, Persian/Arabic digits, zero-width marks. */
export function norm(s: string): string {
  return s
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[\u200c\u200d\u200e\u200f\ufeff]/g, "")
    .replace(/[‐-―−]/g, "-")
    .replace(/[“”«»"'*`~]/g, "")
    .replace(/(\d)[\s\u202f\u00a0,](?=\d{3}\b)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** True when the quote really appears in the source (rule: every claim has verbatim evidence). */
export function quoteInSource(quote: string | null | undefined, source: string): boolean {
  if (!quote) return false;
  const q = norm(quote);
  return q.length >= 3 && norm(source).includes(q);
}

/** Every number in the value must appear in its evidence quote. */
export function numbersBacked(value: string, quote: string): boolean {
  const nums = (norm(value).match(/\d[\d,.]*/g) ?? []).map((n) => n.replace(/[,.]+$/, "").replace(/,/g, ""));
  const q = norm(quote).replace(/,/g, "");
  return nums.every((n) => q.includes(n));
}

/** S-094: numbers in the value that its quote does not contain (for the evaluation report). */
export function unbackedNumbers(value: string, quote: string): string[] {
  const nums = (norm(value).match(/\d[\d,.]*/g) ?? []).map((n) => n.replace(/[,.]+$/, "").replace(/,/g, ""));
  const q = norm(quote).replace(/,/g, "");
  return [...new Set(nums.filter((n) => !q.includes(n)))];
}

/** س-۱۱۰ (manager, 2026-12-20): a number that is part of a model or tool name (a version, e.g. "Veltrix-2", "Gemini 2.5
 * Flash", "Llama 3.3 70B") needs no quote, only the full name written in the original post. Quantity numbers (credit,
 * tokens, days, dollars, requests) still need their verbatim quote. Returns the character spans of such names in the value. */
const NAME_WORD = /^[a-z][a-z0-9._+-]*$/i;
const NAME_VER = /^(?:v?\d{1,2}(?:\.\d+)+[a-z]*|v?\d{1,2}|\d{1,3}b)$/i;
const UNIT_WORD = /^(?:requests?|reqs?|rpd|rpm|tpm|tokens?|credits?|days?|hours?|months?|weeks?|years?|minutes?|usd|dollars?|calls?|messages?|images?|videos?|seconds?|per|free|a|an|the|for|and|or|with|on|of|to|in|at|is|are|gives?|get|daily|monthly|درخواست|توکن|اعتبار|روز|دلار|ساعت|ماه|هفته|سال|دقیقه|پیام|تصویر|بار|هزار|میلیون)$/i;
export function nameSpans(value: string, source: string): [number, number][] {
  const src = norm(source);
  const out: [number, number][] = [];
  const toks: { t: string; a: number; b: number }[] = [];
  for (const m of value.matchAll(/[^\s،,;:!?()«»"'\[\]]+/g)) {
    const t = m[0].replace(/[._+-]+$/, "");
    if (t) toks.push({ t, a: m.index!, b: m.index! + t.length });
  }
  const isNum = (t: string) => /^\d+$/.test(t);
  for (let i = 0; i < toks.length; i++) {
    const first = toks[i]!.t;
    if (!NAME_WORD.test(first) || UNIT_WORD.test(first)) continue;
    let j = i;
    while (j + 1 < toks.length) {
      const nt = toks[j + 1]!.t;
      if (UNIT_WORD.test(nt)) break;
      if (!(NAME_WORD.test(nt) || NAME_VER.test(nt))) break;
      j++;
    }
    // a bare whole number at the end is a quantity when a unit follows it, or when the name already has a version
    while (j > i && isNum(toks[j]!.t)) {
      const next = toks[j + 1]?.t ?? "";
      const longName = j - i > 1;
      if (UNIT_WORD.test(next) || longName || /^\d{3,}$/.test(toks[j]!.t)) j--; else break;
    }
    const span = value.slice(toks[i]!.a, toks[j]!.b);
    if (/\d/.test(span) && span.length >= 2 && src.includes(norm(span))) out.push([toks[i]!.a, toks[j]!.b]);
    i = j;
  }
  return out;
}

/** Number spans of the value (Latin, Persian or Arabic digits) with their normalised form, outside any name span. */
export function quantitySpans(value: string, source: string): { a: number; b: number; n: string }[] {
  const names = nameSpans(value, source);
  const out: { a: number; b: number; n: string }[] = [];
  for (const m of value.matchAll(/[0-9۰-۹٠-٩][0-9۰-۹٠-٩,.٬٫]*/g)) {
    const raw = m[0].replace(/[,.٬٫]+$/, "");
    const a = m.index!, b = a + raw.length;
    if (names.some(([x, y]) => a >= x && b <= y)) continue;
    const n = norm(raw).replace(/[,٬]/g, "").replace(/٫/g, ".");
    if (n) out.push({ a, b, n });
  }
  return out;
}

/** س-۱۱۰: quantity numbers of the value that its verbatim quote does not hold (version numbers of names in the post excluded). */
export function unbackedQuantities(value: string, quote: string, source: string): string[] {
  const q = norm(quote).replace(/,/g, "");
  return [...new Set(quantitySpans(value, source).map((x) => x.n).filter((n) => !q.includes(n)))];
}

export const SEE_SOURCE_FA = "(مقدار را در منبع ببینید)";
/** س-۱۱۰: removes only the unbacked numbers from the text and puts «مقدار را در منبع ببینید» in their place. */
export function stripUnbacked(value: string, quote: string, source: string): { text: string; removed: number } {
  const bad = new Set(unbackedQuantities(value, quote, source));
  if (!bad.size) return { text: value, removed: 0 };
  let text = value, removed = 0;
  for (const s of quantitySpans(value, source).reverse()) if (bad.has(s.n)) { text = text.slice(0, s.a) + SEE_SOURCE_FA + text.slice(s.b); removed++; }
  return { text: text.replace(/\s{2,}/g, " ").trim(), removed };
}

/** S-094: the sentence of the post that really holds the number, or null (for the evaluation report only). */
export function sentenceWithNumber(source: string, n: string): string | null {
  for (const part of source.split(/(?<=[.!?。！？؟\n•;；])\s*/)) if (norm(part).replace(/,/g, "").includes(n)) return part.trim().slice(0, 220);
  return null;
}

/** Evidence rule (SPEC §9): "free" needs something concrete — a number, a model name, a key, a duration. */
export function hasConcreteThing(quote: string): boolean {
  const q = norm(quote);
  return /\d/.test(q) || /\b(?:api\s*key|key|ключ|model|модел|[a-z]+-?\d+(?:\.\d+)?[a-z-]*)\b|密钥|模型|کلید|مدل/i.test(q);
}

/** س-۱۴۶ (3-c): words that mark a post as an unofficial relay station (API resold or passed through by a third party). */
export const RELAY_TEXT = /中转|公益站|公益\s*(?:api|接口)|new-?api|one-?api|api\s*站|号池|反代|分发站|镜像站|relay\s*station|api\s*relay|reverse\s*proxy|proxy\s*api|ایستگاه\s*واسط|واسط\s*api/i;
/** Relay label: a relay directory (relay_hub) always; a mixed forum (relay_forum) only when the AI or the post's own words say relay. */
export function isRelayItem(flags: string[], text: string, aiSays: boolean): boolean {
  if (flags.includes("relay_hub")) return true;
  return aiSays || (flags.includes("relay_forum") && RELAY_TEXT.test(text));
}

/** س-۱۵۲ (manager 2026-12-31 23:05, item 1): an unofficial relay becomes a full card (main section, relay label) only
 * when it gives free tokens or credit and the offer was read on the relay's own official page. A relay that sells
 * stolen or leaked keys stays out (forged documents and Gmail passwords are removed earlier by rules 1, 2 and 7). */
export function relayCreditOk(c: Pick<Candidate, "warning_level" | "kind" | "title_fa" | "what_you_get_fa" | "conditions_fa" | "official_read_at" | "evidence" | "official_url">, hostFits: boolean): boolean {
  if (c.warning_level !== "unofficial" || !hostFits || !c.official_read_at || notOwnHost(c.official_url)) return false;
  const t = `${c.title_fa}\n${c.what_you_get_fa}\n${(c.conditions_fa ?? []).join("\n")}\n${(c.evidence as Record<string, string> | undefined)?.what_official ?? ""}`;
  if (RELAY_BANNED.test(t)) return false;
  return c.kind === "api_key" || c.kind === "cloud_credit" || RELAY_CREDIT_TEXT.test(t);
}
/** Sets section, warning text and the flag of an unofficial relay card from relayCreditOk; other cards unchanged. */
export function applyRelayCredit<T extends Candidate>(c: T, hostFits: boolean): T {
  if (c.warning_level !== "unofficial") return c;
  const ok = relayCreditOk(c, hostFits);
  const { relay_credit: _r, ...rest } = c;
  return { ...(rest as T), section: ok ? "main" : "warning", warning_text_fa: ok ? RELAY_CREDIT_WARNING_FA : RELAY_WARNING_FA, ...(ok ? { relay_credit: true } : {}) };
}
