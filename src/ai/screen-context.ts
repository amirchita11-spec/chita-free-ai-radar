// س-۱۴۳ (manager 2026-12-29 16:55): the first screen saw only the top of long official pages (menus, language lists)
// or a near-empty text, and called real offers «بی‌ربط». Three code fixes, card rule unchanged (a complete card still
// needs the company's official page):
//  1. a long text is sent to the screen as its head plus the lines around offer words (all original text, in order);
//  2. a short item with an official link: the screen also sees that page's text (one page fetch, no search, capped);
//  3. a short item with an official link whose page could not be read, and that the screen calls «بی‌ربط», goes to the
//     private «ناتمام» list instead of reject.
import { htmlToText } from "../collectors/text.js";
import { siteDomain } from "./search.js";
import type { AiItem } from "./types.js";

/** offer words in the languages the radar reads */
export const SCREEN_OFFER_WORDS = /\bfree\b|free[- ]?(?:tier|plan|trial|forever|credits?)|\$\s?0\b|\bcredits?\b|\btrial\b|no credit card|no (?:sign[- ]?up|account|watermark)|\bunlimited\b|per (?:day|month)|\/(?:day|month)\b|\bdaily\b|\bmonthly\b|\bquota\b|\bapi[- ]?key\b|\btokens?\b|رایگان|مجانی|اعتبار|کردیت|سهمیه|توکن|免费|赠送|额度|бесплатн/gi;
export const SCREEN_MAX = 1800;
/** hosts that are never an offer's own page */
const NOT_OFFICIAL = new Set(["t.me", "telegram.me", "x.com", "twitter.com", "instagram.com", "youtube.com", "youtu.be", "github.com", "reddit.com", "linkedin.com", "medium.com", "bit.ly", "t.co", "google.com", "facebook.com", "tiktok.com", "fxtwitter.com", "music.youtube.com", "drive.google.com", "docs.google.com", "forms.gle", "goo.gl", "linktr.ee"]);

/** Fix 1: head plus focused windows (in order, merged); a short text is returned as it is. */
export function focusExcerpt(text: string, max = SCREEN_MAX, head = 400, pad = 220): string {
  if (text.length <= max) return text;
  const spans: [number, number][] = [[0, head]];
  for (const m of text.matchAll(SCREEN_OFFER_WORDS)) {
    const a = Math.max(0, (m.index ?? 0) - pad), b = Math.min(text.length, (m.index ?? 0) + m[0].length + pad);
    const last = spans[spans.length - 1]!;
    if (a <= last[1]) last[1] = Math.max(last[1], b); else spans.push([a, b]);
  }
  let out = "", used = 0;
  for (const [a, b] of spans) {
    const piece = text.slice(a, b); const room = max - used - (out ? 3 : 0);
    if (room <= 40) break;
    out += (out ? " … " : "") + piece.slice(0, room); used = out.length;
  }
  return out;
}

/** the item's own words, without the page text a collector or this step added */
export function ownText(i: Pick<AiItem, "title" | "text">): string {
  const t = i.text.split("\n[official page]")[0] ?? i.text;
  return `${i.title.replace(/^Official page:\s*\S+\s*/i, "")}\n${t}`.trim();
}
/** first link that can be the offer's own page */
export function officialLink(i: Pick<AiItem, "url" | "links" | "official_key">): string | null {
  const cands = [...(i.links ?? []), i.url, ...(i.official_key ? [`https://${i.official_key}`] : [])];
  for (const u of cands) {
    let h = ""; try { h = new URL(u ?? "").hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, ""); } catch { continue; }
    if (h && siteDomain(u!) && !NOT_OFFICIAL.has(h)) return u!;
  }
  return null;
}
export const SHORT_CHARS = 300;
/** Fix 2 / 3: short own text and an official link */
export function shortWithOfficial(i: AiItem): boolean {
  return ownText(i).length < SHORT_CHARS && !!officialLink(i);
}
/** Fix 3: short, official link, and its page could not be read for the screen → «ناتمام» instead of reject */
export function keepUnfinished(i: AiItem): boolean {
  return shortWithOfficial(i) && i.flags.includes("screen_page") && !i.flags.includes("screen_page_ok");
}

export type PageFetch = (u: string) => Promise<{ html: string; url: string } | null>;
/** Fix 2: adds the official page's focused text to short items (at most `max` fetches); returns how many were read. */
export async function addPageContext(items: AiItem[], fetch: PageFetch, max: number): Promise<number> {
  let n = 0;
  for (const i of items) {
    if (n >= max) break;
    if (i.flags.includes("screen_page") || !shortWithOfficial(i)) continue;
    const u = officialLink(i)!;
    n++;
    const got = await fetch(u).catch(() => null);
    const txt = got ? htmlToText(got.html).replace(/\s+/g, " ").trim() : "";
    i.flags = [...i.flags, "screen_page"];
    if (txt.length < 80) continue;
    i.text = `${i.text}\n[official page] ${got!.url}\n${focusExcerpt(txt, 1400, 300)}`;
    i.flags = [...i.flags, "screen_page_ok"];
  }
  return n;
}
