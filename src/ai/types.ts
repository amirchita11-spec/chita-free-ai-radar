// Phase 4 data shapes.
import type { Category, Domain, PhoneRequirement, Tri, WarningLevel } from "../lib/types.js";

/** D-077: queue order and the seven-day rule depend on what kind of source an item came from. */
export type SourceKind = "official" | "machine" | "list" | "channel" | "web_search";

export interface AiItem {
  id: string;
  source_id: string;
  source_group: string;
  source_kind: SourceKind;
  url: string;
  title: string;
  text: string;
  links: string[];
  flags: string[];
  provider: string | null;
  published_at: string | null;
  collected_at: string;
  /** S-100: the main link (host + path) found by the collector; used only to find copies of one offer. */
  official_key?: string | null;
  /** Q73: times this item was kept in the queue because the first AI service was busy (503/429) and the fallback's answer was rejected */
  ai_retry?: number;
  /** Q73: the screening answer kept for the retry, so the retry does not screen again */
  retry_screen?: unknown;
  /** س-۱۲۰ fix 2: times the item went back to the queue because its card came from the third service («موقت») */
  provisional_rebuild?: number;
}

/** A candidate offer (SPEC §5 fields) — status is always "unverified" in phase 4 (D-076). */
export interface Candidate {
  id: string;
  item_id: string;
  title_fa: string;
  provider: string;
  official_url: string | null;
  /** س-۱۲۸: tries of the «find the official page» step, whether its link step ran, and how a page was found. */
  find_official_tries?: number;
  find_links_done?: boolean;
  official_found?: { how: "link" | "search"; at: string; from?: string };
  category: Category | "unknown";
  domains: Domain[];
  what_you_get_fa: string;
  expires_at: string | null;
  /** SPEC §5 (v3.1): the company's own conditions, each with a verbatim quote; empty when the post states none. */
  conditions_fa: string[];
  /** SPEC §5 (v3.1): the exact inactivity rule when the post states one, else "نامعلوم" (S-091). */
  activity_rule_fa: string;
  needs_vpn: Tri;
  phone: PhoneRequirement;
  phone_country: string | null;
  card_needed: Tri;
  steps_fa: string[];
  status: "unverified";
  warning_level: WarningLevel;
  warning_text_fa: string | null;
  /** S-091: relay stations go only to the warning section, never the main tabs or Telegram. */
  section: "main" | "warning";
  /** س-۱۵۲: unofficial relay with free tokens or credit confirmed on its own page: full card with the relay label */
  relay_credit?: boolean;
  screen_label: "free" | "trial";
  multi_account_converted: boolean;
  /** S-099: the AI layer's view for rules 7 and 11 (combined with the code layer when the card is made). */
  ai_rules?: { regional: boolean; shared_key: "leaked" | "donated" | "unsure" | "none"; key_why?: string };
  evidence: Record<string, string>;
  /** س-۱۱۰: how many unbacked quantity numbers were replaced by «مقدار را در منبع ببینید». */
  numbers_removed?: number;
  /** س-۱۱۴ (manager 2026-12-21, spec 3.2): what kind of offer, how it is used, key details, requirements, badge. */
  kind?: OfferKind;
  access?: Access[];
  key_info?: KeyInfo | null;
  /** س-۱۲۷: offer type (code); absent = untyped, shown only under «همه» */
  offer_type?: OfferType | null;
  requirements?: Requirements;
  /** computed in code from requirements and needs_vpn: green only email, yellow VPN or unchecked, red card/docs/foreign phone */
  badge?: Badge;
  /** 3–5 steps only from the official page text (terms read); empty when not read */
  guide_fa?: string[];
  /** the official terms or FAQ page that was read, or null */
  terms_url?: string | null;
  /** label «شرایط خوانده شده» */
  terms_read?: boolean;
  /** label «آزموده شده»: only after our own manual test (never set by code) */
  tested?: boolean;
  /** س-۱۱۴: rewritten once because of more than two «مقدار را در منبع ببینید»; collapsed when still more after that */
  rewritten?: boolean;
  /** Q70: the post's own date (published, else collected), for a date written without a year */
  posted_at?: string;
  /** Q70: the year-less date landed more than 10 months after the post: expiry unknown, review list only */
  expiry_unknown?: boolean;
  /** Q74: the quick-start or guide page the steps came from (key cards) */
  guide_url?: string;
  /** Q71: an invite-code link was swapped for the clean home page of the same official site */
  referral_replaced?: boolean;
  details_collapsed?: boolean;
  /** س-۱۱۷ fix 5: student/regional requirements still «بررسی نشده» after the official text: «ناتمام», private review only */
  missing_required?: string[];
  /** س-۱۱۸: student plans — only participating/partner universities (quote in evidence.req_partner_schools) */
  extra_req?: { partner_schools?: Check };
  /** س-۱۱۸: the guide's 3–5 steps came from an official page quote */
  guide_official?: boolean;
  /** س-۱۱۸ code consistency reviewer: issues make the card «ناتمام» (private only); warnings are lines on the card */
  consistency_issues?: string[];
  review_warnings?: string[];
  /** س-۱۱۸ completeness gate: what the card still misses for the (future) public list; private list «تکمیل» */
  gate_missing?: string[];
  /** س-۱۲۰ fix 2: made by the third (fallback) service: «موقت», made again with Gemini in the next run */
  provisional?: boolean;
  /** س-۱۲۰ fix 1/3: kind, category or access differed between two builds without new official evidence (kept old) */
  drift?: string[];
  /** س-۱۲۰ fix 4: fields a targeted in-domain search was really run for (an engine answered) */
  searched?: string[];
  /** س-۱۲۰ fix 4: the international-card line is still unknown after the deep read and the search → private «آزمون دستی» */
  manual_test?: boolean;
  /** س-۱۲۰ fix 4: our own manual test results («آزموده‌شده توسط ما» with the date) */
  tested_by_us?: { at: string; field: string; v: string; note?: string }[];
  /** س-۱۲۱ fixes 4–5: how the credit is really claimed, the system needed, blocked regions, which VPN country works,
   * whether inputs are used for training, the credit test; each from an official quote (terms) or our manual test */
  info?: Partial<Record<InfoKey, { v: string; src: "terms" | "manual"; quote?: string; url?: string; at?: string }>>;
  /** س-۱۲۱: notes under the guide from our manual test (required form fields, optional steps) */
  guide_notes?: string[];
  /** س-۱۲۵: an optional tip under a locked guide (not a step, not a test) */
  guide_tip_fa?: string;
  /** س-۱۲۵: the guide was locked by the manager's manual correction; no rebuild replaces it */
  guide_locked?: boolean;
  /** س-۱۲۱: cannot be tested by us (current students only, or a region we cannot reach): out of the manual-test list */
  untestable?: string;
  /** س-۱۲۱ fixes 1 and 3: why the code changed the kind or the category (no external API address; limited stock) */
  kind_note?: string;
  category_note?: string;
  /** س-۱۲۰ (Q78): when the stored card was last deep-read */
  deep_at?: string;
  /** س-۱۲۷: completion-queue tries (after 2 without passing the gate, the card is set aside) */
  complete_tries?: number;
  /** س-۱۲۲: when an official page of this offer was last read (fills «بررسی‌شده از منبع رسمی، تاریخ») */
  official_read_at?: string;
  sources: string[];
  first_seen: string;
  last_verified: null;
  ai: { screen: string; extract: string };
}

export type OfferKind = "api_key" | "tool_app" | "cloud_credit" | "student" | "course" | "unknown";
export type Access = "api" | "web" | "mobile" | "extension";
export type InfoKey = "claim_route" | "os_required" | "blocked_regions" | "vpn_works" | "data_training" | "credit_test"
  // س-۱۲۷ (manager 2026-12-24, answer 86): the fields of each offer type, each only with an official quote
  | "usage_limit" | "free_models" | "free_model_marker" | "daily_cap" | "needs_topup" | "app_link" | "app_does" | "model_name"
  | "amount" | "unit" | "watermark" | "commercial_use" | "plan_kind" | "duration" | "auto_charge" | "relay_of";
/** س-۱۲۷ (answer 86): the main filter of the site. Key = models of one maker; gateway = models of several makers on one key. */
export type OfferType = "key" | "gateway" | "app_or_site" | "media" | "plan" | "cloud_hosting" | "warning";
export type Check = "yes" | "no" | "unchecked";
export interface KeyInfo { where: string | null; base_url: string | null; model: string | null; openai_compatible: Check }
export interface Requirements { intl_card: Check; foreign_phone: Check; edu_email: Check; docs_upload: Check; region_only: Check }
export type Badge = "green" | "yellow" | "red";

export interface Reject { item_id: string; source_id: string; at: string; reason: string }
