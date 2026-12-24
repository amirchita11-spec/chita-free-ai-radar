// س-۱۲۷ (manager 2026-12-24, answers 87 and 89): phase 7, the static site. Built from cards that pass the gate; while
// publication is closed it is only rendered privately (never on GitHub Pages). One page: the offer-type filter on top,
// the field filter under it, three switches that hide only offers whose obstacle is proven (card, foreign phone, VPN),
// then the cards. All text Persian; the main colour lives in theme.css alone; data.json is the open data feed.
import type { Candidate, OfferType } from "../ai/types.js";
import { OFFER_TYPE_FA, TYPE_FIELDS, isTrialPlan, AUTO_CHARGE_WARN_FA } from "../ai/offertype.js";
import { hasRealTest, officialLabel, officialSrc, testedLabel } from "../ai/depth.js";

const CAT_FA: Record<string, string> = { always_free: "همیشه رایگان", monthly_credit: "اعتبار ماهانه", temporary_or_conditional: "موقت", unknown: "مدت نامعلوم" };
const DOMAIN_FA: Record<string, string> = { text: "متن", coding: "کدنویسی", image: "تصویر", video: "ویدیو", audio: "صدا" };
const INFO_FA: Record<string, string> = { usage_limit: "سقف استفاده", free_models: "مدل‌های رایگان", free_model_marker: "نشانه‌ی مدل رایگان", daily_cap: "سقف روزانه", needs_topup: "شارژ اولیه", app_does: "برنامه چه کار می‌کند", model_name: "مدل", amount: "مقدار", unit: "واحد", watermark: "واترمارک", commercial_use: "استفاده‌ی تجاری", plan_kind: "نوع پلن", duration: "مدت", auto_charge: "برداشت خودکار پول", relay_of: "واسطه‌ی", os_required: "سیستم‌عامل", claim_route: "راه گرفتن اعتبار" };
const TYPE_ORDER: OfferType[] = ["key", "gateway", "app_or_site", "media", "plan", "cloud_hosting"];

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const faNum = (s: string) => s.replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]!);
export function faDay(iso: string): string {
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00+03:30` : iso);
  return Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat("fa-IR-u-ca-persian", { timeZone: "Asia/Tehran", day: "numeric", month: "long", year: "numeric" }).format(d) : "";
}
export function faStamp(d: Date): string {
  return new Intl.DateTimeFormat("fa-IR-u-ca-persian", { timeZone: "Asia/Tehran", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);
}
const httpsOnly = (u: string | null | undefined) => (u && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : null);

/** Proven obstacles (an official page or our own test): only these are shown and filtered. */
export function provenObstacles(c: Candidate): { card: boolean; phone: boolean; vpn: boolean } {
  const req = c.requirements;
  const iran = /ایران|iran/i;
  return {
    card: req?.intl_card === "yes" && officialSrc(c, "intl_card"),
    phone: req?.foreign_phone === "yes" && officialSrc(c, "foreign_phone"),
    vpn: (!!c.info?.blocked_regions && iran.test(c.info.blocked_regions.v)) || !!c.info?.vpn_works || (req?.region_only === "yes" && officialSrc(c, "region_only") && iran.test(JSON.stringify(c.evidence ?? {}))),
  };
}

export function checkLabel(c: Candidate): string {
  if (hasRealTest(c)) { const at = c.tested_by_us!.filter((t) => t.field !== "untestable").map((t) => t.at).sort().pop()!; return testedLabel(at); }
  const at = c.official_read_at ?? (c.terms_read ? c.deep_at : undefined);
  return at ? officialLabel(at) : "";
}

export function cardHtml(c: Candidate): string {
  const t = c.offer_type ?? null;
  const ob = provenObstacles(c);
  const rows: [string, string][] = [];
  if (t === "key" || t === "gateway") {
    const k = c.key_info;
    if (k?.where) rows.push(["کلید از کجا", k.where]);
    if (k?.base_url) rows.push(["نشانی اتصال", k.base_url]);
    if (k?.model) rows.push(["اسم دقیق مدل", k.model]);
    if (k?.openai_compatible === "yes") rows.push(["سازگار با قالب اوپن‌ای‌آی", "بله"]);
  }
  for (const f of [...(t ? TYPE_FIELDS[t] : []), "os_required", "claim_route"]) { const x = c.info?.[f as keyof NonNullable<Candidate["info"]>]; if (x && f !== "app_link" && !rows.some((r) => r[0] === INFO_FA[f])) rows.push([INFO_FA[f] ?? f, x.v]); }
  if (ob.card) rows.push(["کارت بین‌المللی", "لازم است"]);
  if (ob.phone) rows.push(["شماره‌ی خارجی", "لازم است"]);
  if (c.info?.blocked_regions) rows.push(["منطقه‌های مسدود", c.info.blocked_regions.v]);
  if (c.info?.vpn_works) rows.push(["فیلترشکن کدام کشور کار می‌کند", c.info.vpn_works.v]);
  const tags = [t ? OFFER_TYPE_FA[t] : "", CAT_FA[c.category] ?? "", c.expires_at ? `تا ${faDay(c.expires_at)}` : "", checkLabel(c)].filter(Boolean);
  const app = httpsOnly(c.info?.app_link?.v);
  const off = httpsOnly(c.official_url);
  const warn = t === "warning";
  return `<article class="card${warn ? " card--warn" : ""}" data-type="${esc(t ?? "none")}" data-domains="${esc((c.domains ?? []).join(" "))}" data-card="${ob.card ? 1 : 0}" data-phone="${ob.phone ? 1 : 0}" data-vpn="${ob.vpn ? 1 : 0}">
  <div class="tags">${tags.map((x, i) => `<span class="tag${i === 0 ? " tag--type" : ""}">${esc(x)}</span>`).join("")}</div>
  <h2>${esc(c.title_fa)}</h2>
  ${c.what_you_get_fa ? `<p class="get">${esc(c.what_you_get_fa)}</p>` : ""}
  ${warn && c.warning_text_fa ? `<p class="alert">${esc(c.warning_text_fa)}</p>` : ""}
  ${rows.length ? `<dl>${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd${/^https?:\/\//.test(v) ? ' dir="ltr"' : ""}>${esc(v)}</dd></div>`).join("")}</dl>` : ""}
  ${(c.guide_fa ?? []).length ? `<h3>راهنما</h3><ol>${c.guide_fa!.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : ""}
  ${c.guide_tip_fa ? `<p class="tip">نکته‌ی اختیاری: ${esc(c.guide_tip_fa)}</p>` : ""}
  ${isTrialPlan(c) ? `<p class="alert">${esc(AUTO_CHARGE_WARN_FA)}</p>` : ""}
  <div class="actions">${off ? `<a class="btn" href="${esc(off)}" rel="noopener nofollow">صفحه‌ی رسمی</a>` : ""}${app ? `<a class="btn btn--ghost" href="${esc(app)}" rel="noopener nofollow">دانلود برنامه</a>` : ""}</div>
</article>`;
}

/** The public data feed: the fields a reader needs, Gregorian ISO dates (spec). */
export function feedOf(cards: Candidate[], at: Date): string {
  return JSON.stringify({ updated_at: at.toISOString(), count: cards.length, offers: cards.map((c) => ({
    id: c.item_id, type: c.offer_type ?? null, title_fa: c.title_fa, provider: c.provider, what_you_get_fa: c.what_you_get_fa, duration: c.category, expires_at: c.expires_at,
    official_url: httpsOnly(c.official_url), domains: c.domains ?? [], obstacles: provenObstacles(c), guide_fa: c.guide_fa ?? [], key: c.offer_type === "key" || c.offer_type === "gateway" ? { base_url: c.key_info?.base_url ?? null, model: c.key_info?.model ?? null } : null,
    checked: hasRealTest(c) ? "tested_by_us" : c.official_read_at ? "official_source" : null, checked_at: c.official_read_at ?? null,
  })) }, null, 2) + "\n";
}

export const THEME_CSS = `/* Change --main and the whole site follows (phase 7 acceptance). */
:root {
  --main: #0f766e;
  --main-soft: #e6f4f2;
  --warn: #b45309;
  --warn-soft: #fff4e5;
  --ink: #1f2933;
  --muted: #52606d;
  --line: #e4e7eb;
  --bg: #f7f8fa;
  --card: #ffffff;
  --radius: 14px;
}
`;

export function pageHtml(cards: Candidate[], at: Date): string {
  const main = cards.filter((c) => c.offer_type !== "warning");
  const types = TYPE_ORDER.filter((t) => cards.some((c) => c.offer_type === t));
  const domains = Object.keys(DOMAIN_FA).filter((d) => cards.some((c) => ((c.domains ?? []) as string[]).includes(d)));
  const sorted = [...cards].sort((a, b) => (b.first_seen ?? "").localeCompare(a.first_seen ?? ""));
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>رادار رایگانی‌های هوش مصنوعی</title>
<link rel="stylesheet" href="theme.css">
<style>
*{box-sizing:border-box}body{margin:0;font-family:Vazirmatn,Tahoma,"Segoe UI",sans-serif;background:var(--bg);color:var(--ink);line-height:1.8}
header{background:var(--main);color:#fff;padding:20px 16px}header h1{margin:0;font-size:1.35rem}header p{margin:4px 0 0;opacity:.9;font-size:.9rem}
main{max-width:760px;margin:0 auto;padding:12px}
.bar{display:flex;gap:8px;overflow-x:auto;padding:6px 2px;scrollbar-width:none}.bar::-webkit-scrollbar{display:none}
.chip{flex:0 0 auto;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:999px;padding:6px 14px;font:inherit;font-size:.9rem;cursor:pointer}
.chip[aria-pressed=true]{background:var(--main);border-color:var(--main);color:#fff}.chip--warn[aria-pressed=true]{background:var(--warn);border-color:var(--warn)}
.switches{display:flex;flex-wrap:wrap;gap:6px 16px;margin:6px 2px 12px;font-size:.88rem;color:var(--muted)}.switches label{display:flex;gap:6px;align-items:center}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:14px 16px;margin:10px 0}.card--warn{border-color:var(--warn);background:var(--warn-soft)}
.tags{display:flex;flex-wrap:wrap;gap:6px}.tag{font-size:.75rem;background:var(--bg);border-radius:999px;padding:2px 10px;color:var(--muted)}.tag--type{background:var(--main-soft);color:var(--main);font-weight:600}
.card--warn .tag--type{background:#fff;color:var(--warn)}
h2{font-size:1.05rem;margin:8px 0 4px}h3{font-size:.9rem;margin:10px 0 2px}.get{margin:0 0 6px}
dl{margin:6px 0;display:grid;gap:2px}dl div{display:flex;gap:8px;flex-wrap:wrap;font-size:.88rem}dt{color:var(--muted);min-width:9em}dd{margin:0;overflow-wrap:anywhere}
ol{margin:2px 0;padding-inline-start:1.3em;font-size:.92rem}.tip{font-size:.85rem;color:var(--muted);margin:4px 0}.alert{font-size:.88rem;color:var(--warn);margin:6px 0}
.actions{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}.btn{background:var(--main);color:#fff;text-decoration:none;border-radius:10px;padding:7px 14px;font-size:.88rem}.btn--ghost{background:transparent;color:var(--main);border:1px solid var(--main)}
.empty{color:var(--muted);text-align:center;padding:30px 0}footer{max-width:760px;margin:0 auto;padding:16px 12px 40px;font-size:.82rem;color:var(--muted)}footer a{color:var(--main)}
</style>
</head>
<body>
<header><h1>رادار رایگانی‌های هوش مصنوعی</h1><p>به‌روزرسانی: ${esc(faStamp(at))} به وقت تهران · ${esc(faNum(String(main.length)))} آفر زنده</p></header>
<main>
<nav class="bar" aria-label="نوع آفر">
  <button class="chip" data-f="type" data-v="all" aria-pressed="true">همه</button>
  ${types.map((t) => `<button class="chip" data-f="type" data-v="${t}" aria-pressed="false">${esc(OFFER_TYPE_FA[t])}</button>`).join("\n  ")}
  <button class="chip chip--warn" data-f="type" data-v="warning" aria-pressed="false">هشدار</button>
</nav>
<nav class="bar" aria-label="زمینه">
  <button class="chip" data-f="domain" data-v="all" aria-pressed="true">همه‌ی زمینه‌ها</button>
  ${domains.map((d) => `<button class="chip" data-f="domain" data-v="${d}" aria-pressed="false">${esc(DOMAIN_FA[d])}</button>`).join("\n  ")}
</nav>
<div class="switches">
  <label><input type="checkbox" data-hide="vpn"> آفرهای فیلترشکن‌دار را نشان نده</label>
  <label><input type="checkbox" data-hide="phone"> آفرهای شماره‌ی خارجی‌دار را نشان نده</label>
  <label><input type="checkbox" data-hide="card"> آفرهای کارت‌دار را نشان نده</label>
</div>
<section id="list">
${sorted.map(cardHtml).join("\n")}
<p class="empty" hidden>آفری با این فیلترها نیست.</p>
</section>
</main>
<footer>فقط مانعی که صفحه‌ی رسمی یا آزمون ما ثابت کرده نشان داده و فیلتر می‌شود. · <a href="data.json">خوراک داده</a> · <a href="not-covered.html">چه چیزی پوشش داده نمی‌شود</a></footer>
<script>
(function(){var st={type:"all",domain:"all",hide:{}};var cards=[].slice.call(document.querySelectorAll(".card"));var empty=document.querySelector(".empty");
function apply(){var n=0;cards.forEach(function(c){var t=c.dataset.type;var ok=st.type==="all"?t!=="warning":t===st.type;if(ok&&st.domain!=="all")ok=(" "+c.dataset.domains+" ").indexOf(" "+st.domain+" ")>=0;["card","phone","vpn"].forEach(function(k){if(ok&&st.hide[k]&&c.dataset[k]==="1")ok=false});c.hidden=!ok;if(ok)n++});empty.hidden=n>0}
[].slice.call(document.querySelectorAll(".chip")).forEach(function(b){b.addEventListener("click",function(){var f=b.dataset.f;st[f]=b.dataset.v;[].slice.call(document.querySelectorAll('.chip[data-f="'+f+'"]')).forEach(function(x){x.setAttribute("aria-pressed",x===b?"true":"false")});apply()})});
[].slice.call(document.querySelectorAll("[data-hide]")).forEach(function(i){i.addEventListener("change",function(){st.hide[i.dataset.hide]=i.checked;apply()})});apply()})();
</script>
</body>
</html>
`;
}

/** The files of the site, from the cards that may be public (gate passed; the caller also runs the leak guard). */
export function buildSite(cards: Candidate[], at: Date, notCoveredMd = ""): Record<string, string> {
  const nc = notCoveredMd.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => /^#+\s/.test(l) ? `<h2>${esc(l.replace(/^#+\s*/, ""))}</h2>` : `<p>${esc(l.replace(/^[-*]\s*/, "• "))}</p>`).join("\n");
  const ncPage = `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>چه چیزی پوشش داده نمی‌شود</title><link rel="stylesheet" href="theme.css"><style>body{margin:0;font-family:Vazirmatn,Tahoma,sans-serif;background:var(--bg);color:var(--ink);line-height:1.9}main{max-width:760px;margin:0 auto;padding:16px}a{color:var(--main)}</style></head><body><main>${nc}<p><a href="index.html">بازگشت</a></p></main></body></html>\n`;
  return { "index.html": pageHtml(cards, at), "theme.css": THEME_CSS, "data.json": feedOf(cards.filter((c) => c.offer_type !== "warning"), at), "not-covered.html": ncPage };
}
