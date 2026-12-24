// س-۱۲۷ (manager 2026-12-24 19:47, answer 86): the offer type, decided in code (no AI). Seven types; a card the rules
// cannot place stays untyped (null) and appears only under «همه» until the completion queue picks it.
import type { Candidate, OfferType } from "./types.js";

export const OFFER_TYPE_FA: Record<OfferType, string> = {
  key: "کلید رایگان", gateway: "دروازه‌ی چندمدلی", app_or_site: "آفر داخل برنامه یا سایت", media: "اعتبار تصویر، ویدیو و صدا",
  plan: "پلن رایگان، آزمایشی، دانشجویی یا آموزشی", cloud_hosting: "اعتبار ابری و میزبانی", warning: "هشدار (واسطه‌ی غیررسمی)",
};
const MEDIA = new Set(["image", "video", "audio"]);
// model makers; two or more different makers named on one key card = gateway (the server's owner does not count)
const MAKERS: [string, RegExp][] = [
  ["openai", /\b(?:openai|gpt-?\d|o\d-|chatgpt)/i], ["anthropic", /\b(?:anthropic|claude)\b/i], ["google", /\b(?:gemini|gemma|google)\b/i],
  ["meta", /\b(?:llama|meta)\b/i], ["mistral", /\b(?:mistral|mixtral|codestral|devstral)\b/i], ["deepseek", /\bdeepseek\b/i],
  ["qwen", /\b(?:qwen|alibaba)\b/i], ["xai", /\b(?:grok|xai)\b/i], ["moonshot", /\b(?:kimi|moonshot)\b/i], ["zhipu", /\b(?:glm|zhipu)\b/i],
  ["minimax", /\bminimax\b/i], ["nvidia", /\b(?:nemotron|nvidia)\b/i], ["microsoft", /\b(?:phi-?\d|microsoft)\b/i], ["cohere", /\b(?:cohere|command-r)\b/i],
];
const MULTI = /openrouter|multi[- ]?model|multiple (?:models|providers)|\d{2,}\+?\s*(?:llms?|ai)?\s*models|all (?:major |top )?models|unified api|any model|چند(?:ین)?\s*(?:مدل|سازنده)|ده‌ها مدل|صدها مدل|مدل‌های مختلف|همه‌ی مدل‌ها/i;
const CLOUD = /cloud|ابری|ابر\b|vps|server|سرور|hosting|میزبانی|deploy|gpu|compute|container|کانتینر|sandbox|database|پایگاه داده|storage|فضای ذخیره/i;
const SITE_MODEL = /مدل|model|chat|چت|weights|متن‌باز|open[- ]?source|studio|playground/i;
const PLAN = /trial|آزمایشی|plan\b|پلن|student|دانشجو|education|آموزشی|course|دوره|subscription|اشتراک|membership|عضویت|plus\b|pro\b/i;
const APP = /\bapp\b|اپ|برنامه|افزونه|extension|\bide\b|editor|ویرایشگر|\bcli\b|desktop|دسکتاپ|ایجنت|agent|plugin|پلاگین|سایت|website|web\b/i;
const KEY = /api[ _-]?key|کلید|\bapi\b|endpoint|نشانی اتصال/i;

export function makersOf(text: string): string[] { return MAKERS.filter(([, re]) => re.test(text)).map(([m]) => m); }
const textOf = (c: Candidate) => `${c.title_fa}\n${c.what_you_get_fa}\n${c.provider}\n${(c.conditions_fa ?? []).join(" ")}\n${c.key_info?.model ?? ""}\n${c.evidence?.what_official ?? ""}`;

export function offerType(c: Candidate): OfferType | null {
  if (c.section === "warning") return "warning";
  const d = c.domains ?? [];
  if (d.length && d.every((x) => MEDIA.has(x))) return "media";
  const t = textOf(c);
  const gw = MULTI.test(t) || makersOf(t).length >= 2;
  if (c.kind === "api_key") return gw ? "gateway" : "key";
  if (c.kind === "cloud_credit") return CLOUD.test(t) || !APP.test(t) ? "cloud_hosting" : "app_or_site";
  if (c.kind === "student" || c.kind === "course") return "plan";
  if (c.kind === "tool_app") return PLAN.test(c.title_fa) && /اشتراک|subscription|plus\b|pro\b|trial|آزمایشی/i.test(c.title_fa) ? "plan" : "app_or_site";
  // cards without the 3.2 kind (or unknown): words only
  if (KEY.test(t)) return gw ? "gateway" : "key";
  if (CLOUD.test(t)) return "cloud_hosting";
  if (/اشتراک|subscription|trial|آزمایشی|student|دانشجو|course|دوره/i.test(t)) return "plan";
  if (APP.test(t) || SITE_MODEL.test(t)) return "app_or_site";
  return null;
}
/** A trial plan: the automatic-charge warning is mandatory on its card (answer 86). */
export function isTrialPlan(c: Candidate): boolean {
  return (c.offer_type ?? offerType(c)) === "plan" && (c.screen_label === "trial" || /trial|آزمایشی/i.test(`${c.title_fa}\n${c.what_you_get_fa}\n${c.info?.plan_kind?.v ?? ""}`));
}
export const AUTO_CHARGE_WARN_FA = "بعد از دوره‌ی آزمایشی ممکن است خودکار پول برداشته شود؛ اگر نمی‌خواهی ادامه دهی، قبل از پایان دوره لغو کن.";
/** Which info fields each type's card shows (besides the shared ones). */
export const TYPE_FIELDS: Record<OfferType, string[]> = {
  key: ["usage_limit"],
  gateway: ["free_models", "free_model_marker", "daily_cap", "needs_topup"],
  app_or_site: ["app_does", "app_link", "model_name", "amount"],
  media: ["amount", "unit", "model_name", "watermark", "commercial_use"],
  plan: ["plan_kind", "duration", "auto_charge"],
  cloud_hosting: ["amount", "duration"],
  warning: ["relay_of"],
};
