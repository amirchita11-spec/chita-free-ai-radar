// Data model — SPEC.md §5, with D-019 (English keys), D-021/D-039 (domains list).

export type Category = "always_free" | "temporary_or_conditional" | "monthly_credit";
export type Domain = "text" | "image" | "video" | "audio" | "coding";
export type PhoneRequirement = "not_needed" | "iran_ok" | "virtual_needed" | "unknown";
export type Tri = "yes" | "no" | "unknown";
export type OfferStatus = "verified" | "unverified" | "expired";
export type WarningLevel = "none" | "unofficial";

export interface Offer {
  id: string;
  title_fa: string;
  provider: string;
  official_url: string;
  category: Category;
  domains: Domain[];
  what_you_get_fa: string;
  expires_at: string | null; // ISO 8601, null = no known expiry
  needs_vpn: Tri;
  phone: PhoneRequirement;
  phone_country: string | null; // ISO 3166 alpha-2 when phone = virtual_needed
  card_needed: Tri;
  steps_fa: string[];
  status: OfferStatus;
  warning_level: WarningLevel;
  sources: string[];
  first_seen: string;
  last_verified: string | null;
}

export type SourceType =
  | "github_list"
  | "feed"
  | "web_page"
  | "telegram_channel"
  | "x_account"
  | "official_page";

export interface Source {
  id: string;
  type: SourceType;
  url: string;
  weight: number;
  enabled: boolean;
  needs_bypass: boolean;
  last_ok: string | null;
  fail_count: number;
  verified_ratio: number | null;
}

export type Workflow = "radar" | "scout" | "keepalive";

export interface RunRecord {
  workflow: Workflow;
  started_at: string;
  finished_at: string;
  trigger: string; // schedule | workflow_dispatch | local
  run_id: string | null;
  result: "success" | "failure";
}

export interface Status {
  schema_version: 1;
  updated_at: string;
  last_run: Partial<Record<Workflow, RunRecord>>;
  consecutive_failures: number;
  history: RunRecord[]; // newest first, capped
  sources: Record<string, unknown>; // filled from phase 2
}
