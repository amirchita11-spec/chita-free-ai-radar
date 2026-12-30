// Step 3 (SPEC §10 rules 3, 4, 7, 8, 11; S-098): fixed card texts and the code (keyword) layer for the new rules.
// The AI layer for these rules is a proposal waiting for the manager (screening is not changed without approval).

/** Rule 3: fixed line under every card that came from a multi-account post. */
export const SINGLE_ACCOUNT_LINE_FA = "این مقدار برای یک حسابه؛ استفاده با چند حساب خلاف قانون اکثر سرویس‌هاست و مسئولیتش با خودته.";
/** Rule 7: regional plan, warning section, label «منطقه‌ای». */
export const REGIONAL_LABEL_FA = "منطقه‌ای";
export const REGIONAL_WARNING_FA = "این پلن فقط برای کشورهای خاصه. استفاده با فیلترشکن با مسئولیت خودته؛ اگه نشانی واقعیت لو بره، سرویس ممکنه حساب رو ببنده.";
/** Rule 11: leaked key (only when sure; no link, no name of who spread it) and donated key. */
export const LEAKED_KEY_TEMPLATE_FA = "یک کلید سرویس {service} داره دست‌به‌دست می‌شه؛ مال یه نفر دیگه‌ست و هر لحظه بسته می‌شه؛ استفاده نکن.";
export const DONATED_LABEL_FA = "اهدایی";
export const DONATED_WARNING_FA = "صاحب کلید می‌تونه درخواست‌هات رو ببینه؛ اطلاعات شخصی نفرست.";
/** Rule 4 label. */
export const RELAY_LABEL_FA = "غیررسمی";
/** Rule 8: the fixed AgentRouter card (red label, warning section, main address only). */
export const AGENTROUTER_URL = "https://agentrouter.org/";
export const AGENTROUTER_TEXT_FA = "ایستگاه واسطه‌ی غیررسمی؛ گرداننده معلوم نیست؛ همه‌ی پیام‌ها و کدت از سرورش رد می‌شه؛ ورود فقط با گیت‌هاب. اعتبار واقعی طبق صفحه‌ی خودش: حضور روزانه و دعوت؛ عددهای بزرگ‌تر معمولاً طعمه‌ی لینک معرفی‌ان. استفاده با مسئولیت خودت؛ کد خصوصی و اطلاعات شخصی نفرست.";

// Rule 7 border / rule 1: forged documents (fake student card, fake address or phone for a regional or student plan).
const FORGED: RegExp[] = [
  /\b(?:fake|forged|generated|generate)\s+(?:a\s+)?(?:student\s+(?:id|card)|\.edu\s+(?:email|mail)|id\s+card|address|phone\s+number|documents?)\b/i,
  /\bstudent\s+(?:id|card)\s+generator\b/i,
  // س-۱۴۵: whole words only («ترافیک» holds «فیک»)
  /(?<![\u0600-\u06FF])(?:ساختگی|جعلی|فیک)(?![\u0600-\u06FF])[^.\n]{0,25}(?:کارت\s*دانشجویی|مدرک|آدرس|نشانی)|(?:کارت\s*دانشجویی|مدرک|آدرس|نشانی)[^.\n]{0,15}(?<![\u0600-\u06FF])(?:ساختگی|جعلی|فیک)(?![\u0600-\u06FF])/,
  /(?:生成|伪造|假)[^。\n]{0,6}(?:学生证|证件|地址|edu邮箱)/,
  /(?:фейков|поддельн|сгенерир)\w*\s+(?:студенческ\w*|документ\w*|адрес\w*)/i,
];
// Rule 7: a free plan only for some countries.
const REGIONAL: RegExp[] = [
  /\b(?:only\s+(?:available\s+)?(?:in|for)\s+(?:users\s+in\s+)?(?:the\s+)?(?:US|USA|India|Indonesia|Brazil|EU|UK|select(?:ed)?\s+countries|certain\s+countries))\b/i,
  /\b(?:region[- ]locked|geo[- ]restricted|available\s+in\s+\d+\s+countries)\b/i,
  /\b(?:India|Indonesia|US|Brazil)[- ]only\b/i,
  /فقط\s+(?:برای\s+)?(?:کاربران\s+)?(?:آمریکا|هند|اندونزی|برزیل|کشورهای\s+خاص)/,
  /仅限(?:美国|印度|印尼|巴西|部分地区)|限(?:美区|印度区)/,
  /только\s+(?:для|в)\s+(?:США|Индии|Индонезии|Бразилии|некоторых\s+стран)/i,
];
// Rule 11: donated key = the owner announces it, with a limit and a time.
// س-۱۴۷ (manager 2026-12-30 17:53, item 1-b): the code layer never agreed with the AI layer. Causes found on the 41 cards:
// (1) keys written in Base64 were never masked, so the code saw no key (fixed in mask.ts); (2) the leak words used \b,
// which never matches next to Chinese, Russian or Persian letters; (3) the donation words knew almost none of the
// forum phrasing (送/分享/公益/公开/用完即止/蹬完为止, дарю/делюсь). Fixed here; card behaviour is NOT changed: every
// key post is held for manual review (cards.ts) until the manager decides after the review.
const DONATION: RegExp[] = [
  /\b(?:i'?m|we'?re|i\s+am)\s+(?:sharing|giving\s+away|donating)\s+(?:my|our|a)\s+(?:api\s+)?keys?\b/i,
  /\b(?:public|shared|donated|community|free)\s+(?:api\s+)?keys?\b[^.\n]{0,60}\b(?:limit|quota|until|expires?|per\s+day|rpm|concurren\w*)\b/i,
  /(?:公益|捐赠|分享|送|放|公开|白送|福利)[^。\n]{0,12}(?:key|Key|KEY|密钥|令牌|子key|额度|token)/i,
  /(?:用完即止|蹬完为止|用完就下|随时拉闸|起床后会关闭|过期时间|后天到期|低峰期福利|[0-9一二三四五六七八九十]+\s*并发|并发\s*[0-9一二三四五六七八九十]|送(?:一个|点|个|给)|分享(?:一个|一些|个))/,
  /(?:дарю|раздаю|делюсь|бесплатн\w*)[^.\n]{0,30}(?:ключ|key|токен)/i,
  /(?:کلید|api\s*key)[^.\n]{0,20}(?:اهدایی|رایگان\s+برای\s+همه)/i,
];
const LEAK = /(?:^|[^A-Za-z])(?:leak(?:ed)?|found\s+(?:in|on)\s+github|still\s+works?)(?![A-Za-z])|خودت\s+امتحان|هنوز\s+کار|泄露|还能用|утек|утёк|ещё\s+работает|еще\s+работает/i;
const MASKED_KEY = /…\[masked\]/;

export type KeyKind = "leaked" | "donated" | "suspicious" | null;
export interface ExtraRules { forged_docs: boolean; regional: boolean; key: KeyKind }

/** Code layer over the post text (already masked: a real key shows as "…[masked]"). */
export function extraRules(text: string): ExtraRules {
  const forged = FORGED.some((re) => re.test(text));
  const regional = !forged && REGIONAL.some((re) => re.test(text));
  let key: KeyKind = null;
  const hasKey = MASKED_KEY.test(text);
  const donation = DONATION.some((re) => re.test(text));
  if (hasKey && LEAK.test(text)) key = "leaked";
  else if (hasKey && donation) key = "donated";
  else if (hasKey) key = "suspicious";
  else if (donation) key = "suspicious"; // a donation claim without the key in the text (key on a linked page): no card
  return { forged_docs: forged, regional, key };
}

/** Rule 8: credit read from AgentRouter's own page at each check (never from posts); null when the page shows none. */
export function agentRouterCredit(pageText: string): string | null {
  const m = pageText.match(/(?:\$\s?\d[\d,.]*|\d[\d,.]*\s?(?:USD|dollars?|credits?|美元|额度))/i);
  return m ? m[0].trim() : null;
}
