// Data branch layout for phase 2 (branch "data"):
//   raw/YYYY-MM-DD.jsonl   new raw items of that UTC day, deleted after raw_retention_days (SPEC §15)
//   state/seen.json        dedupe index, hash → first-seen date, kept seen_retention_days (D-051)
//   state/groups.json      level-2 groups, provider|official key → items and sources (D-050)
import { appendFile, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RawItem } from "./types.js";

export const SEEN_PATH = join("state", "seen.json");
export const GROUPS_PATH = join("state", "groups.json");
export const RAW_DIR = "raw";

export async function readJson<T>(dataDir: string, rel: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(join(dataDir, rel), "utf8")) as T; }
  catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback; throw err; }
}

/** Atomic, one key per line and sorted, so git diffs stay small. */
export async function writeJsonSorted(dataDir: string, rel: string, obj: Record<string, unknown>): Promise<void> {
  const target = join(dataDir, rel);
  await mkdir(dirname(target), { recursive: true });
  const keys = Object.keys(obj).sort();
  const body = keys.length === 0 ? "{}\n" : "{\n" + keys.map((k) => `${JSON.stringify(k)}: ${JSON.stringify(obj[k])}`).join(",\n") + "\n}\n";
  await writeFile(`${target}.tmp`, body, "utf8");
  await rename(`${target}.tmp`, target);
}

export async function appendRaw(dataDir: string, items: RawItem[]): Promise<void> {
  if (items.length === 0) return;
  const byDay = new Map<string, RawItem[]>();
  for (const it of items) {
    const d = it.collected_at.slice(0, 10);
    byDay.set(d, [...(byDay.get(d) ?? []), it]);
  }
  await mkdir(join(dataDir, RAW_DIR), { recursive: true });
  for (const [d, list] of byDay) await appendFile(join(dataDir, RAW_DIR, `${d}.jsonl`), list.map((i) => JSON.stringify(i)).join("\n") + "\n", "utf8");
}

export async function pruneRaw(dataDir: string, now: Date, days: number): Promise<number> {
  const cut = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  let removed = 0;
  let files: string[] = [];
  try { files = await readdir(join(dataDir, RAW_DIR)); } catch { return 0; }
  for (const f of files) {
    const m = f.match(/^(\d{4}-\d{2}-\d{2})\.jsonl$/);
    if (m?.[1] && m[1] < cut) { await rm(join(dataDir, RAW_DIR, f)); removed++; }
  }
  return removed;
}

// Group و snapshots (D-065): one cleaned text file per official page; older versions live in git history.
export const PAGES_DIR = join("state", "pages");
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,80}$/;

export async function readPages(dataDir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  let names: string[] = [];
  try { names = await readdir(join(dataDir, PAGES_DIR)); } catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return out; throw err; }
  for (const n of names) {
    if (!n.endsWith(".txt")) continue;
    const id = n.slice(0, -4);
    if (SAFE_ID.test(id)) out[id] = await readFile(join(dataDir, PAGES_DIR, n), "utf8");
  }
  return out;
}

export async function writePages(dataDir: string, pages: Record<string, string>): Promise<void> {
  const dir = join(dataDir, PAGES_DIR);
  await mkdir(dir, { recursive: true });
  for (const [id, text] of Object.entries(pages)) {
    if (!SAFE_ID.test(id)) continue;
    const target = join(dir, `${id}.txt`);
    await writeFile(`${target}.tmp`, text.endsWith("\n") ? text : text + "\n", "utf8");
    await rename(`${target}.tmp`, target);
  }
}

