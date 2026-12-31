// س-۱۴۸ (manager 2026-12-31, item 1-f): the permanent key gate for the main branch. Every tracked text file is scanned
// for an unmasked key (service key formats, a key written in Base64, a token in a config); any hit fails the job and
// prints only the file path and the first four characters. Run after `npm run build`.
//   node scripts/keyguard.mjs            → scans `git ls-files`
//   node scripts/keyguard.mjs --staged   → scans the files staged for the next commit (pre-commit hook)
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { keysInCode } from "../dist/src/lib/mask.js";
const staged = process.argv.includes("--staged");
const files = execFileSync("git", staged ? ["diff", "--cached", "--name-only", "--diff-filter=ACMR"] : ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
const skip = /\.(?:enc|png|jpe?g|gif|webp|ico|pdf|zip|lock)$|^package-lock\.json$|^dist\//;
// tests may hold made-up keys only: a value (or its Base64 decoding) that is plainly fake is allowed there, nothing else
const fake = (v) => { let d = v; try { d = Buffer.from(v, "base64").toString("latin1"); } catch { /* not base64 */ } return [v, d].some((x) => /abcdefghij|zyxwvu|qwertyuiop|fake|example|0{6,}|x{8,}|test|dummy/i.test(x)); };
let hits = 0;
for (const f of files) {
  if (skip.test(f) || !existsSync(f)) continue;
  const text = staged ? execFileSync("git", ["show", `:${f}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }) : readFileSync(f, "utf8");
  const h = keysInCode(text).filter((v) => !(f.startsWith("tests/") && fake(v)));
  if (h.length) { hits += h.length; console.log(`key gate: ${f}: ${h.length} (${h.map((v) => `${v.slice(0, 4)}…`).join(", ")})`); }
}
console.log(`key gate: files ${files.length}, hits ${hits}`);
if (hits) process.exit(1);
