// س-۱۱۴ (spec 3.2): the card as a reader sees it — the shape phase 7 (site) renders and filters on, and the text used
// in reports. Every field the code does not know says «بررسی نشده»; «آزموده شده» only after our own manual test.
import type { Candidate } from "../ai/types.js";
import { apiAccessFor, ACCESS_FA, BADGE_FA, CHECK_FA, KIND_FA, REQ_FA, REQ_KEYS, TERMS_READ_FA, TESTED_FA, UNCHECKED_REQ } from "../ai/details.js";
import type { CardView } from "./cards.js";
import { hasRealTest, INCOMPLETE_FA, MANUAL_TEST_FA, OFFICIAL_CHECKED_FA, officialLabel, TESTED_BY_US_FA, testedLabel, UNTESTABLE_FA } from "../ai/depth.js";
import type { InfoKey } from "../ai/types.js";
import { AUTO_CHARGE_WARN_FA, isTrialPlan, OFFER_TYPE_FA, offerType, TYPE_FIELDS } from "../ai/offertype.js";
import { officialSrc } from "../ai/depth.js";
const INFO_FA: Record<InfoKey, string> = { claim_route: "راه گرفتن اعتبار", os_required: "سیستم‌عامل لازم", blocked_regions: "منطقه‌های مسدود", vpn_works: "فیلترشکن کدام کشور کار می‌کند", data_training: "استفاده از ورودی‌ها برای آموزش مدل", credit_test: "دریافت اعتبار",
  usage_limit: "سقف استفاده", free_models: "مدل‌های رایگان", free_model_marker: "نشانه‌ی مدل رایگان", daily_cap: "سقف روزانه", needs_topup: "شارژ اولیه برای باز شدن مدل‌های رایگان", app_link: "لینک دانلود برنامه", app_does: "برنامه چه کار می‌کند", model_name: "مدل", amount: "مقدار اعتبار یا زمان", unit: "واحد", watermark: "واترمارک", commercial_use: "استفاده‌ی تجاری", plan_kind: "نوع پلن", duration: "مدت", auto_charge: "برداشت خودکار پول", relay_of: "واسطه‌ی کدام سرویس" };
// س-۱۲۷ (manager 2026-12-24 20:19): region and VPN lines only when an official page or our test says so (a proven obstacle)
const INFO_ALWAYS: InfoKey[] = ["claim_route"];
const INFO_IF_KNOWN: InfoKey[] = ["blocked_regions", "vpn_works", "data_training", "credit_test"];

const LABEL_FA = { free: "رایگان", trial: "آزمایشی" } as const;
const CAT_FA: Record<string, string> = { always_free: "همیشه رایگان", monthly_credit: "اعتبار ماهانه", temporary_or_conditional: "موقت یا مشروط", unknown: "نامعلوم" };
const BADGE_DOT = { green: "🟢", yellow: "🟡", red: "🔴" } as const;

export function faDate(iso: string): string {
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00+03:30` : iso);
  const fa = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { timeZone: "Asia/Tehran", day: "numeric", month: "long", year: "numeric" }).format(d);
  const en = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tehran", day: "numeric", month: "long", year: "numeric" }).format(d);
  return `${fa} (${en})`;
}

/** Plain text of one card in the 3.2 layout (no secrets, no avoid-list content: the caller runs the guard on it). */
export function renderCard32(c0: Candidate, v: CardView): string {
  const ot0 = c0.offer_type ?? offerType(c0);
  const c: Candidate = ot0 ? { ...c0, offer_type: ot0 } : c0;
  const req = c.requirements ?? UNCHECKED_REQ;
  const badge = c.badge ?? "yellow";
  const tags = [LABEL_FA[c.screen_label], ...v.labels, ...(c.terms_read ? [TERMS_READ_FA] : []), ...(c.missing_required?.length || c.consistency_issues?.length ? ["ناتمام"] : []), ...(c.gate_missing?.length ? [INCOMPLETE_FA] : []), ...(c.provisional ? ["موقت"] : []), CAT_FA[c.category] ?? "نامعلوم", ...(hasRealTest(c) ? [TESTED_BY_US_FA] : c.official_read_at ? [OFFICIAL_CHECKED_FA] : []), ...(c.untestable ? [UNTESTABLE_FA] : [])];
  const L: string[] = [v.title, `نشان کاربر ایرانی: ${BADGE_DOT[badge]} ${BADGE_FA[badge]}`, `برچسب: ${tags.join("، ")}`, `بخش: ${v.section === "warning" ? "هشدار" : "اصلی"}`,
    `نوع آفر: ${c.offer_type ? OFFER_TYPE_FA[c.offer_type] : "بی‌نوع (فقط زیر «همه»)"}`, `روش استفاده: ${(c.kind === "api_key" ? apiAccessFor("api_key", c.access) : c.access ?? []).length ? (c.kind === "api_key" ? apiAccessFor("api_key", c.access) : c.access!).map((a) => ACCESS_FA[a]).join("، ") : "بررسی نشده"}`, ...(c.category_note ? [`توضیح مدت: ${c.category_note}`] : []), ...(c.kind_note ? [`توضیح نوع: ${c.kind_note}`] : []), "", ...v.body, ""];
  if (c.kind === "api_key") {
    const k = c.key_info;
    L.push("برای کلید:", `• کلید از کجا: ${k?.where ?? "بررسی نشده"}`, `• نشانی اتصال: ${k?.base_url ?? "بررسی نشده"}${(c.evidence as Record<string, string> | undefined)?.key_src_base_url === "manual" ? ` (${manualAt(c, "base_url")})` : ""}`, `• اسم دقیق مدل: ${k?.model ?? `بررسی نشده${(c.evidence as Record<string, string> | undefined)?.key_model_display ? ` (اسم نمایشی «${(c.evidence as Record<string, string>).key_model_display}» شناسه‌ی درخواست نیست)` : ""}`}${(c.evidence as Record<string, string> | undefined)?.key_src_model === "manual" ? ` (${manualAt(c, "model")})` : ""}`, `• سازگار با قالب اوپن‌ای‌آی: ${CHECK_FA[k?.openai_compatible ?? "unchecked"]}`, "");
  }
  const ev = (c.evidence ?? {}) as Record<string, string>;
  // س-۱۱۸: a document asked only on request says so
  // س-۱۲۷: card, phone and region lines appear only when an official page or our test proves the obstacle («بله»);
  // student lines stay for student plans or when known
  const shown = REQ_KEYS.filter((x) => (x === "intl_card" || x === "foreign_phone" || x === "region_only") ? req[x] === "yes" && officialSrc(c, x) : (c.kind === "student" || req[x] !== "unchecked"));
  L.push("شرایط دریافت:", ...shown.map((x) => `• ${REQ_FA[x]}: ${CHECK_FA[req[x]]}${x === "docs_upload" && req[x] === "yes" && ev.req_docs_upload_on_request ? " (فقط در صورت درخواست)" : ""}${ev[`req_src_${x}`] === "manual" ? ` (${manualAt(c, x)})` : ""}`));
  // س-۱۲۱ fixes 4–5 and س-۱۲۷: the claim route, the type's own fields, and region/VPN/training lines only when known
  const typeKeys = (c.offer_type ? TYPE_FIELDS[c.offer_type] : []) as InfoKey[];
  const osKey: InfoKey[] = c.offer_type === "app_or_site" || c.info?.os_required ? ["os_required"] : [];
  for (const k of [...new Set([...INFO_ALWAYS, ...osKey, ...typeKeys, ...INFO_IF_KNOWN.filter((x) => c.info?.[x])])]) {
    const x = c.info?.[k];
    L.push(`• ${INFO_FA[k]}: ${x ? x.v : "بررسی نشده"}${x?.src === "manual" ? ` (${testedLabel(x.at ?? c.first_seen)})` : ""}`);
  }
  if (c.untestable) L.push(`${UNTESTABLE_FA}: ${c.untestable}`);
  if (c.kind === "student") L.push(`• فقط دانشگاه‌های عضو برنامه: ${CHECK_FA[c.extra_req?.partner_schools ?? "unchecked"]}`);
  // س-۱۱۷ fix 5: a student plan says how student status is checked
  if (c.kind === "student") L.push(`• راه تأیید دانشجو: ${req.edu_email === "yes" && req.docs_upload === "yes" ? "ایمیل دانشگاهی و آپلود مدرک" : req.edu_email === "yes" ? "ایمیل دانشگاهی" : req.docs_upload === "yes" ? "آپلود مدرک یا تأیید دانشگاه" : "بررسی نشده"}`);
  if (c.missing_required?.length) L.push(`ناتمام: ${c.missing_required.map((x) => REQ_FA[x as keyof typeof REQ_FA] ?? x).join("، ")} در متن رسمی پیدا نشد؛ فقط فهرست خصوصی بررسی.`);
  // س-۱۲۷ (answer 86): a trial plan always carries the automatic-charge warning
  if (isTrialPlan(c)) L.push(`هشدار: ${AUTO_CHARGE_WARN_FA}`);
  for (const w of c.review_warnings ?? []) L.push(`هشدار: ${w}`);
  for (const x of c.consistency_issues ?? []) L.push(`ناتمام: ${x}`);
  if (c.gate_missing?.length) L.push(`${INCOMPLETE_FA}: ${c.gate_missing.join("، ")} کم است؛ فقط فهرست خصوصی «${INCOMPLETE_FA}».`);
  if (c.provisional) L.push("موقت: این کارت را سرویس پشتیبان سوم ساخت؛ اجرای بعدی با جمنای دوباره ساخته می‌شود.");
  L.push("");
  if (c.guide_fa?.length) L.push("راهنما (از صفحه‌ی رسمی):", ...c.guide_fa.map((s, i) => `${(i + 1).toLocaleString("fa-IR")}. ${s}`), ...(c.guide_notes ?? []).map((n) => `نکته (${manualAt(c, "guide_note")}): ${n}`), ...(c.guide_tip_fa ? [`نکته‌ی اختیاری: ${c.guide_tip_fa}`] : []), "");
  else L.push("راهنما: بررسی نشده (صفحه‌ی رسمی هنوز خوانده نشده یا قدم‌ها را نگفته)", "");
  L.push(`پیدا شده: ${faDate(c.first_seen)}`, `انقضا: ${c.expires_at ? faDate(c.expires_at) : "اعلام نشده"}`, `وضعیت: تأییدنشده`, cardCheckLine(c));
  L.push("منبع رسمی:", v.link ?? "ندارد");
  if (c.terms_url) L.push("صفحه‌ی شرایط که خوانده شد:", c.terms_url);
  if (c.guide_url) L.push("صفحه‌ی راهنما که خوانده شد:", c.guide_url);
  return L.join("\n");
}

/** «آزموده‌شده توسط ما، ۲ دی ۱۴۰۵» for the latest manual result of one field */
function manualAt(c: Candidate, field: string): string {
  const t = [...(c.tested_by_us ?? [])].filter((x) => x.field === field).sort((a, b) => b.at.localeCompare(a.at))[0];
  return t ? testedLabel(t.at) : TESTED_BY_US_FA;
}

/** س-۱۲۲ (manager 2026-12-24): «آزموده‌شده توسط ما، تاریخ» only when a manual test is really stored; otherwise
 * «بررسی‌شده از منبع رسمی، تاریخ» from the last read of an official page; otherwise nothing is claimed. */
export function cardCheckLine(c: Candidate): string {
  if (hasRealTest(c)) return `${TESTED_FA}: ${[...new Set(c.tested_by_us!.filter((t) => t.field !== "untestable").map((t) => testedLabel(t.at)))].join("، ")}`;
  if (c.official_read_at) return officialLabel(c.official_read_at);
  return `${TESTED_FA}: هنوز نه`;
}
