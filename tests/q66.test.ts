// Q66 (2026-12-21): every hidden spelling of a local or private address is refused by rule 7.
import { test } from "node:test";
import assert from "node:assert/strict";
import { expandIPv6, isPrivateIp, isPublicUrl } from "../src/lib/url.js";

const LOCAL_URLS = [
  // IPv4 inside IPv6 (mapped, hex-mapped, compatible, translated, NAT64, 6to4)
  "http://[::ffff:127.0.0.1]/", "http://[::ffff:7f00:1]/", "http://[0:0:0:0:0:ffff:7f00:1]/", "http://[::127.0.0.1]/", "http://[::7f00:1]/",
  "http://[::ffff:0:127.0.0.1]/", "http://[64:ff9b::127.0.0.1]/", "http://[64:ff9b::a00:1]/", "http://[64:ff9b:1::1]/", "http://[2002:7f00:1::]/", "http://[2002:a00:1::1]/",
  "http://[::ffff:10.0.0.1]/", "http://[::ffff:a00:1]/", "http://[::ffff:192.168.1.1]/", "http://[::ffff:c0a8:101]/", "http://[::ffff:172.16.0.1]/",
  "http://[::ffff:169.254.169.254]/", "http://[::ffff:a9fe:a9fe]/", "http://[::ffff:0.0.0.0]/", "http://[::ffff:100.64.0.1]/",
  // decimal, hex, octal, shortened
  "http://2130706433/", "http://0x7f000001/", "http://0x7F.0.0.1/", "http://0177.0.0.1/", "http://0177.1/", "http://127.1/", "http://127.0.1/",
  "http://167772161/", "http://0xa000001/", "http://012.0.0.1/", "http://10.1/",
  "http://3232235777/", "http://0xc0a80101/", "http://0300.0250.1.1/", "http://192.168.257/",
  "http://2886729729/", "http://0xac100001/", "http://2852039166/", "http://0xa9fea9fe/",
  // zero and loopback
  "http://0.0.0.0/", "http://0/", "http://0x0/", "http://[::1]/", "http://[::]/", "http://[0:0:0:0:0:0:0:1]/", "http://[0000::0001]/",
  // IPv6 private, link-local, site-local, multicast, documentation, Teredo, zone id
  "http://[fc00::1]/", "http://[fd12:3456::1]/", "http://[fe80::1]/", "http://[febf::1]/", "http://[fec0::1]/", "http://[ff02::1]/", "http://[2001:db8::1]/", "http://[2001:0:4136:e378::1]/", "http://[100::1]/",
  // names
  "http://localhost/", "http://LOCALHOST./", "http://printer.local/", "http://solver.internal/", "http://box.lan/",
];
const PUBLIC_URLS = ["https://example.com/", "https://example.com./", "http://8.8.8.8/", "http://134744072/", "http://0x8080808/"];
// Review 2026-12-21: any IPv6 literal host is refused, public or not.
const IPV6_LITERALS = ["http://[::127.0.0.1]/", "http://[64:ff9b::7f00:1]/", "http://[2002:7f00:1::]/", "http://[::ffff:8.8.8.8]/", "http://[2606:4700:4700::1111]/", "http://[2002:808:808::1]/", "http://[64:ff9b::808:808]/", "https://[2001:4860:4860::8888]:443/"];

test("Q66: hidden local and private spellings are refused (rule 7)", () => {
  for (const u of LOCAL_URLS) assert.equal(isPublicUrl(u), false, u);
});

test("review: every IPv6 literal host is refused, including the three reported addresses", () => {
  for (const u of IPV6_LITERALS) assert.equal(isPublicUrl(u), false, u);
});

test("Q66: public addresses in the same spellings stay public", () => {
  for (const u of PUBLIC_URLS) assert.equal(isPublicUrl(u), true, u);
});

test("Q66: DNS answers in any IPv6 spelling are checked by their embedded IPv4 address", () => {
  for (const a of ["::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::127.0.0.1", "64:ff9b::7f00:1", "::", "::1", "fe80::1%eth0"]) assert.equal(isPrivateIp(a), true, a);
  for (const a of ["::ffff:8.8.8.8", "2606:4700:4700::1111", "93.184.216.34"]) assert.equal(isPrivateIp(a), false, a); // DNS answers stay judged by address
  assert.deepEqual(expandIPv6("::ffff:127.0.0.1"), [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
  assert.deepEqual(expandIPv6("1:2:3:4:5:6:7:8"), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(expandIPv6("1::2::3"), null);
});

test("review: browser subrequests pass the shape check and the DNS check, one lookup per host", async () => {
  const { createRouteGuard, SOLVER_IMAGE } = await import("../src/bypass/index.js");
  const looked: string[] = [];
  const guard = createRouteGuard(async (url) => {
    const h = new URL(url).hostname; looked.push(h);
    if (h === "rebind.example.com") throw new Error("resolves to 127.0.0.1");
  });
  assert.equal(await guard("https://cdn.example.com/a.js"), true);
  assert.equal(await guard("https://cdn.example.com/b.css"), true);
  assert.equal(await guard("https://rebind.example.com/x"), false);
  for (const u of ["http://127.0.0.1/", "http://[::127.0.0.1]/", "data:text/plain,x", "http://localhost./"]) assert.equal(await guard(u), false, u);
  assert.deepEqual(looked, ["cdn.example.com", "rebind.example.com"]);
  // the solver image is pinned to a release and digest, never latest
  assert.match(SOLVER_IMAGE, /:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
});
