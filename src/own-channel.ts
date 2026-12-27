// س-۱۴۲ (manager 2026-12-28 00:01): the manager's own offers channel, read once a day in the audit run.
// It is an alarm, never evidence: its posts enter the AI queue as alarm items (source "ax-own"), and a card from it
// alone completes only after the company's own official page was read (the bridge gate). Links to X posts and
// Instagram posts inside the channel are read without any sign-in (fxtwitter API, Instagram's public captioned embed),
// 2–9 s apart; the first limit or challenge page stops that reading for the run. No X account is ever read on its own.
// The channel's name lives only in the sealed inspector list; posts keep an opaque address only.
import { createHash } from "node:crypto";
import type { AiItem } from "./ai/types.js";

export const OWN_ID = "ax-own";

export interface OwnPost { url: string; at: string; text: string; links: string[] }
export type SocialKind = "x" | "ig";
export interface SocialRef { kind: SocialKind; id: string; url: string }
export interface SocialRead { ref: SocialRef; status: number; text: string; links: string[]; challenge: boolean }

const X_RE = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:[A-Za-z0-9_]+|i\/web)\/status\/(\d+)/i;
const IG_RE = /^https?:\/\/(?:www\.)?instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i;
const URL_RE = /https?:\/\/[^\s"'<>)\]]+/g;

export function socialRefs(text: string, links: string[]): SocialRef[] {
  const all = [...links, ...(text.match(URL_RE) ?? []).map((u) => u.replace(/[.,;:!?»]+$/, ""))];
  const out = new Map<string, SocialRef>();
  for (const u of all) {
    const x = X_RE.exec(u);
    if (x) { out.set(`x:${x[1]}`, { kind: "x", id: x[1]!, url: u }); continue; }
    const g = IG_RE.exec(u);
    if (g) out.set(`ig:${g[1]}`, { kind: "ig", id: g[1]!, url: u });
  }
  return [...out.values()];
}

export const fxUrl = (id: string) => `https://api.fxtwitter.com/status/${id}`;
export const igUrl = (code: string) => `https://www.instagram.com/p/${code}/embed/captioned/`;

/** fxtwitter answer: the post text, its quoted post and the expanded links. */
export function parseFx(body: string): { text: string; links: string[] } | null {
  try {
    const tw = (JSON.parse(body) as { tweet?: Record<string, unknown> }).tweet;
    if (!tw) return null;
    const facets = ((tw.raw_text as { facets?: unknown[] } | undefined)?.facets ?? []) as { type?: string; replacement?: string; original?: string; expanded_url?: string }[];
    const links = facets.filter((f) => f && f.type === "url").map((f) => f.replacement ?? f.expanded_url ?? f.original ?? "").filter((u) => /^https?:\/\//.test(u));
    const quote = ((tw.quote as { text?: string } | undefined)?.text ?? "").slice(0, 1500);
    const text = [String(tw.text ?? ""), quote].filter(Boolean).join("\n");
    return { text, links: [...new Set([...links, ...(text.match(URL_RE) ?? [])])] };
  } catch { return null; }
}

const unescape = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");

/** Instagram's public captioned embed: the caption, or a challenge when the page asks for a sign-in instead. */
export function parseIg(html: string): { text: string; challenge: boolean } {
  const cap = /class="Caption"[^>]*>([\s\S]*?)<\/div>/.exec(html);
  if (!cap) return { text: "", challenge: /login|challenge|checkpoint/i.test(html) };
  const t = unescape(cap[1]!.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ")).replace(/[ \t]+/g, " ").trim();
  return { text: t, challenge: false };
}

export interface SocialFetch { (url: string): Promise<{ status: number; body: string }> }

/** Reads every X/Instagram link of the posts, 2–9 s apart; stops at the first 429, 403 or challenge page. */
export async function readSocial(refs: SocialRef[], fetch: SocialFetch, opts: { pause: [number, number]; max: number; sleep: (ms: number) => Promise<void> }): Promise<{ reads: SocialRead[]; stopped: string | null; x: number; ig: number }> {
  const reads: SocialRead[] = [];
  let stopped: string | null = null; let x = 0; let ig = 0;
  for (const ref of refs.slice(0, opts.max)) {
    if (reads.length) await opts.sleep(opts.pause[0] + Math.random() * (opts.pause[1] - opts.pause[0]));
    let r: { status: number; body: string };
    try { r = await fetch(ref.kind === "x" ? fxUrl(ref.id) : igUrl(ref.id)); } catch { reads.push({ ref, status: 0, text: "", links: [], challenge: false }); continue; }
    if (r.status === 429 || r.status === 403) { stopped = `${ref.kind} ${r.status}`; break; }
    if (ref.kind === "x") {
      const p = r.status === 200 ? parseFx(r.body) : null;
      reads.push({ ref, status: r.status, text: p?.text ?? "", links: p?.links ?? [], challenge: false });
      if (p) x++;
    } else {
      const p = r.status === 200 ? parseIg(r.body) : { text: "", challenge: false };
      if (p.challenge) { stopped = "ig challenge"; break; }
      reads.push({ ref, status: r.status, text: p.text, links: [...new Set(p.text.match(URL_RE) ?? [])], challenge: false });
      if (p.text) ig++;
    }
  }
  return { reads, stopped, x, ig };
}

/** Adds what the X/Instagram posts say to the channel post that linked them. */
export function enrich(posts: OwnPost[], reads: SocialRead[]): OwnPost[] {
  const byKey = new Map(reads.filter((r) => r.text).map((r) => [`${r.ref.kind}:${r.ref.id}`, r]));
  return posts.map((p) => {
    const got = socialRefs(p.text, p.links).map((s) => byKey.get(`${s.kind}:${s.id}`)).filter((r): r is SocialRead => !!r);
    if (!got.length) return p;
    return { ...p, text: [p.text, ...got.map((r) => r.text)].join("\n\n"), links: [...new Set([...p.links, ...got.flatMap((r) => r.links)])] };
  });
}

/** Alarm items for the AI queue: the normal gate decides; the official page alone completes a card. */
export function ownQueueItems(posts: OwnPost[], nowIso: string): AiItem[] {
  return posts.map((p) => {
    const lines = p.text.split("\n").map((l) => l.trim()).filter(Boolean);
    return {
      id: `own-${createHash("sha1").update(p.url).digest("hex").slice(0, 14)}`, source_id: OWN_ID, source_group: "he", source_kind: "channel",
      url: p.url, title: (lines[0] ?? "").slice(0, 160), text: p.text.slice(0, 6000), links: p.links.filter((l) => !/^https?:\/\/(?:t\.me|telegram\.me)\//i.test(l)).slice(0, 20),
      flags: ["own_channel_alarm"], provider: null, published_at: p.at, collected_at: nowIso, official_key: null,
    } satisfies AiItem;
  });
}
