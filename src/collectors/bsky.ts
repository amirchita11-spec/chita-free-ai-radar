// س-۱۳۴ (step 3a, answer 92): official Bluesky accounts read from the public AppView (getAuthorFeed), no sign-in.
// Only the account's own posts (reposts dropped); the post's own links (facets and the link card) go along.
import type { Draft } from "../lib/types.js";
import { oneLine } from "./text.js";

interface Facet { features?: { $type?: string; uri?: string }[] }
interface PostView {
  uri?: string;
  author?: { did?: string; handle?: string };
  record?: { text?: string; createdAt?: string; facets?: Facet[]; embed?: { external?: { uri?: string } } };
  embed?: { external?: { uri?: string }; $type?: string };
  indexedAt?: string;
}
interface FeedEntry { post?: PostView; reason?: { $type?: string } }

/** The public address that reads one account's own posts (replies left out). */
export function bskyFeedUrl(actor: string, limit = 30): string {
  return `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&limit=${limit}&filter=posts_no_replies`;
}

const iso = (d: string | undefined): string | null => { if (!d) return null; const t = Date.parse(d); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

export function bskyFeedToDrafts(json: string): Draft[] {
  const j = JSON.parse(json) as { feed?: FeedEntry[] };
  if (!j || !Array.isArray(j.feed)) throw new Error("not a Bluesky author feed");
  const out: Draft[] = [];
  for (const e of j.feed) {
    if (e.reason?.$type?.includes("reasonRepost")) continue; // someone else's post
    const p = e.post;
    if (!p?.uri || !p.author?.handle) continue;
    const rkey = p.uri.split("/").pop() ?? "";
    if (!rkey) continue;
    const text = p.record?.text ?? "";
    const links = new Set<string>();
    for (const f of p.record?.facets ?? []) for (const ft of f.features ?? []) if (ft.$type?.endsWith("#link") && ft.uri) links.add(ft.uri);
    for (const u of [p.record?.embed?.external?.uri, p.embed?.external?.uri]) if (u) links.add(u);
    for (const m of text.match(/https?:\/\/[^\s"'<>)\]]+/g) ?? []) links.add(m);
    const url = `https://bsky.app/profile/${p.author.handle}/post/${rkey}`;
    out.push({ url, title: oneLine(text, 160), text: oneLine(text, 1500), published_at: iso(p.record?.createdAt) ?? iso(p.indexedAt), links: [...links].filter((l) => /^https?:\/\//.test(l)) });
  }
  return out;
}
