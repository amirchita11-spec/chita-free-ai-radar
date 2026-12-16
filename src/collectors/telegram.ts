// Group د: public Telegram channel preview pages (t.me/s/<channel>), no login.
import type { Draft } from "../lib/types.js";
import { decodeEntities, hrefs, htmlToText, oneLine } from "./text.js";

export function parseTelegramPreview(html: string): Draft[] {
  const out: Draft[] = [];
  const parts = html.split(/<div class="tgme_widget_message_wrap/).slice(1);
  for (const part of parts) {
    const post = part.match(/data-post="([^"]+)"/)?.[1];
    if (!post) continue;
    const body = part.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
    const text = htmlToText(body);
    const links = hrefs(body).filter((h) => /^https?:\/\//i.test(h));
    if (!text && links.length === 0) continue;
    const when = part.match(/<time[^>]*datetime="([^"]+)"/)?.[1] ?? null;
    out.push({
      url: `https://t.me/${decodeEntities(post)}`,
      title: oneLine(text.split("\n")[0] ?? "", 120) || post,
      text: oneLine(text, 1500),
      published_at: when,
      links,
    });
  }
  return out;
}
