import { test } from "node:test";
import assert from "node:assert/strict";
import type { Candidate } from "../src/ai/types.js";
import type { ReviewOffer } from "../src/ai/offers.js";
import { companyLinks, emptyFindStats, findOfficial, needsOfficial, pageShowsOffer, pickForFinding, OFFICIAL_MISSING } from "../src/ai/findofficial.js";
import { UNCHECKED_REQ } from "../src/ai/details.js";

const base = (p: Partial<Candidate>): Candidate => ({ item_id: "x", title_fa: "Acme free credits", provider: "Acme", official_url: "https://dealsite.com/acme-offer", what_you_get_fa: "۱۰ دلار", conditions_fa: [], section: "main", warning_level: "none",
  multi_account_converted: false, screen_label: "free", category: "temporary_or_conditional", kind: "tool_app", access: ["web"], requirements: UNCHECKED_REQ, badge: "yellow", first_seen: "2026-12-24", expires_at: null, sources: [], evidence: {}, gate_missing: [OFFICIAL_MISSING], ...p } as unknown as Candidate);
const off = (c: Candidate, p: Partial<ReviewOffer> = {}): ReviewOffer => ({ key: c.item_id as never, card: c, copies: 0, sources: [], first_seen: "2026-12-24", last_seen: "2026-12-24", ...p });
const now = new Date("2026-12-25T00:00:00Z");

const pages: Record<string, string> = {
  "https://dealsite.com/acme-offer": `<a href="https://acme.ai/?utm_source=deal">Get it</a><a href="https://other.com/x">x</a><a href="https://dealsite.com/y">y</a>`,
  "https://acme.ai/": `<h1>Acme</h1><p>Acme gives free credits</p>`,
  "https://acme-fake.io/": `<p>nothing here</p>`,
};
const reader = { fetch: async (u: string) => (pages[u] !== undefined ? { html: pages[u]!, url: u } : null) };

test("س-۱۲۸: outbound links to the company's own site, tracking removed, the page's own host and other sites ignored", () => {
  assert.deepEqual(companyLinks(pages["https://dealsite.com/acme-offer"]!, "https://dealsite.com/acme-offer", "Acme"), ["https://acme.ai/"]);
});

test("س-۱۲۸: found by link with no search; official only when domain fits and the offer is on the page", async () => {
  const st = emptyFindStats();
  let searched = 0;
  const s = { searchOpen: async () => { searched++; return { hits: [] }; } };
  const c = await findOfficial(base({}), reader, s, true, st, now);
  assert.equal(c.official_url, "https://acme.ai/");
  assert.equal(c.official_found?.how, "link");
  assert.equal(searched, 0);
  assert.equal(st.by_link, 1);
  assert.equal(pageShowsOffer("nothing here", base({})), false);
});

test("س-۱۲۸: a search only when no link was found; a hit on a site that does not fit or lacks the offer is refused", async () => {
  const st = emptyFindStats();
  const s = { searchOpen: async () => ({ hits: [{ url: "https://wiki.org/acme", title: "", snippet: "" }, { url: "https://acme-fake.io/", title: "", snippet: "" }, { url: "https://acme.ai/", title: "", snippet: "" }] }) };
  const c = await findOfficial(base({ official_url: null }), reader, s, true, st, now);
  assert.equal(c.official_url, "https://acme.ai/");
  assert.equal(c.official_found?.how, "search");
  assert.equal(st.searches, 1);
  const st2 = emptyFindStats();
  const none = await findOfficial(base({ official_url: null }), reader, { searchOpen: async () => ({ hits: [{ url: "https://acme-fake.io/", title: "", snippet: "" }] }) }, true, st2, now);
  assert.equal(none.official_url, null);
  assert.equal(none.find_official_tries, 1);
});

test("س-۱۲۸: no search left: the card keeps its try and the link step is not repeated", async () => {
  const st = emptyFindStats();
  const c = await findOfficial(base({ official_url: "https://dealsite.com/none" }), reader, null, false, st, now);
  assert.equal(c.find_official_tries ?? 0, 0);
  assert.equal(c.find_links_done, true);
});

test("س-۱۲۸: priority — only-this-missing first, then key/app/gateway, then the rest; warnings never", () => {
  const a = off(base({ item_id: "rest", kind: "cloud_credit", title_fa: "۳۰۰ دلار اعتبار ابری", gate_missing: [OFFICIAL_MISSING, "سه قدم راهنمای رسمی"] }));
  const b = off(base({ item_id: "key", kind: "api_key", gate_missing: [OFFICIAL_MISSING, "سه قدم راهنمای رسمی"] }));
  const c = off(base({ item_id: "one" }));
  const w = off(base({ item_id: "warn", section: "warning" }));
  assert.equal(needsOfficial(w), false);
  assert.deepEqual(pickForFinding([a, b, c, w]).map((o) => o.card.item_id), ["one", "key", "rest"]);
});
