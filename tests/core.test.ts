import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { decodeChallenge, normalizeMethod, parseChallenge, type Challenge } from "../src/core/challenge";
import { ASSETS } from "../src/core/assets";
import { getAssetSnapshot } from "../src/core/cmc";
import { cmcDataModeLabel, preflight } from "../src/core/preflight";
import { formatScore } from "../src/core/score";
import { SpendLedger } from "../src/core/ledger";
import { buildEip3009, recoverSigner, signEip3009 } from "../src/core/eip3009";
import { canonicalJson, hashReceipt, verifyReceipt, type Receipt } from "../src/core/receipt";
import { encodePaymentSignature } from "../src/core/x402pay";

const menu = JSON.parse(fs.readFileSync(path.resolve("data/recorded/cmc-x402-402-quotes.json"), "utf8")) as Challenge;

describe("402 menu parsing", () => {
  it("parses all 7 CMC options and normalises permit2-exact to permit2", () => {
    const opts = parseChallenge(menu);
    expect(opts).toHaveLength(7);
    expect(normalizeMethod("permit2-exact")).toBe("permit2");
    expect(opts.filter((o) => o.method === "permit2")).toHaveLength(4);
    expect(opts.filter((o) => o.method === "eip3009")).toHaveLength(3);
  });
  it("decodes a base64 PAYMENT-REQUIRED header", () => {
    const b64 = Buffer.from(JSON.stringify(menu)).toString("base64");
    expect(decodeChallenge(b64).accepts).toHaveLength(7);
  });
  it("prices amounts with correct decimals (Base USDC 6, BSC tokens 18)", () => {
    const opts = parseChallenge(menu);
    for (const o of opts) expect(o.nominalUsd).toBeCloseTo(0.01, 9);
  });
  it("flags an unpinned receiver as a hard failure", () => {
    const evil = structuredClone(menu);
    evil.accepts[2].payTo = "0x000000000000000000000000000000000000dEaD";
    const opts = parseChallenge(evil);
    expect(opts[2].checks.find((c) => c.id === "payto")?.ok).toBe(false);
  });
});

describe("preflight decision on recorded CMC data", () => {
  it("chooses Base USDC via EIP-3009 and rejects U and USD1 for peg wicks", async () => {
    const snaps = await Promise.all(ASSETS.map((a) => getAssetSnapshot(a, { live: false })));
    const r = await preflight({ challenge: menu, snapshots: snaps });
    expect(r.decision.status).toBe("pay");
    expect(r.decision.optionIndex).toBe(2);
    expect(r.decision.chain).toBe("eip155:8453");
    const u = r.options.find((o) => o.assetId === "BSC_U" && o.method === "eip3009")!;
    expect(u.verdict).toBe("rejected");
    expect(u.reasons.some((x) => x.rule === "dex_wick_band")).toBe(true);
    const usd1 = r.options.find((o) => o.assetId === "BSC_USD1" && o.method === "eip3009")!;
    expect(usd1.verdict).toBe("rejected");
  });
  it("refuses when the per-call cap is below the price", async () => {
    const snaps = await Promise.all(ASSETS.map((a) => getAssetSnapshot(a, { live: false })));
    const r = await preflight({ challenge: menu, snapshots: snaps, policy: { maxUsdPerCall: 0.001 } });
    expect(r.decision.status).toBe("refuse");
  });
  it("is deterministic", async () => {
    const snaps = await Promise.all(ASSETS.map((a) => getAssetSnapshot(a, { live: false })));
    const a = await preflight({ challenge: menu, snapshots: snaps });
    const b = await preflight({ challenge: menu, snapshots: snaps });
    expect(a.options.map((o) => o.score)).toEqual(b.options.map((o) => o.score));
  });
});

describe("spending caps and replay guard", () => {
  it("enforces per-call and rolling daily caps", () => {
    const l = new SpendLedger(null);
    const caps = { maxUsdPerCall: 0.05, maxUsdPerDay: 0.03 };
    expect(l.check(0.01, caps).ok).toBe(true);
    expect(l.check(0.06, caps).ok).toBe(false);
    for (let i = 0; i < 3; i++)
      l.record({ at: new Date().toISOString(), chain: "eip155:8453", asset: "0x", amountUsd: 0.01, nonce: `0x${i}`, payer: "0x", resource: "", status: "settled" });
    expect(l.check(0.01, caps).ok).toBe(false);
  });
  it("detects reused nonces", () => {
    const l = new SpendLedger(null);
    l.record({ at: new Date().toISOString(), chain: "eip155:8453", asset: "0x", amountUsd: 0.01, nonce: "0xabc", payer: "0x", resource: "", status: "signed" });
    expect(l.nonceUsed("0xABC")).toBe(true);
    expect(l.nonceUsed("0xdef")).toBe(false);
  });
});

describe("EIP-3009 signing", () => {
  it("signs and recovers the payer for the Base USDC option", async () => {
    const opts = parseChallenge(menu);
    const base = opts[2];
    const acct = privateKeyToAccount("0x7a3f9c1e5b2d8a4f6c0e9b7d5a3f1c8e2d4b6a8f0c2e4a6b8d0f2a4c6e8b0d2a");
    const td = buildEip3009(base, acct.address);
    expect(td.domain).toMatchObject({ name: "USD Coin", version: "2", chainId: 8453 });
    expect(td.message.value).toBe("10000");
    const { signature } = await signEip3009(td, "0x7a3f9c1e5b2d8a4f6c0e9b7d5a3f1c8e2d4b6a8f0c2e4a6b8d0f2a4c6e8b0d2a");
    expect((await recoverSigner(td, signature)).toLowerCase()).toBe(acct.address.toLowerCase());
    const header = encodePaymentSignature(menu, base, td, signature);
    const decoded = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    expect(decoded.payload.authorization.nonce).toBe(td.message.nonce);
    expect(decoded.accepted.asset.toLowerCase()).toBe(base.asset);
  });
  it("refuses to build EIP-3009 for a Permit2 option", () => {
    const opts = parseChallenge(menu);
    expect(() => buildEip3009(opts[0], "0x0000000000000000000000000000000000000001")).toThrow();
  });
});

describe("receipts", () => {
  it("canonical JSON is key-order independent and hash detects tampering", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonicalJson({ a: [2, { c: 2, d: 1 }], b: 1 }));
    const r = { kind: "rifyuh-receipt", version: 1, mode: "dry-run", payment: { nonce: "0x1" } } as unknown as Omit<Receipt, "receiptHash">;
    const full = { ...r, receiptHash: hashReceipt(r) } as Receipt;
    expect(verifyReceipt(full)).toBe(true);
    const tampered = { ...full, payment: { nonce: "0x2" } } as unknown as Receipt;
    expect(verifyReceipt(tampered)).toBe(false);
  });
});

describe("score display", () => {
  it("prints scores to one decimal so 83 and 82.8 line up", () => {
    expect(formatScore(83)).toBe("83.0");
    expect(formatScore(82.8)).toBe("82.8");
    expect(formatScore(82.75)).toBe("82.8");
    expect(formatScore(82.74)).toBe("82.7");
  });
  it("labels live Pro vs recorded so CLI and dashboard can be compared", () => {
    expect(cmcDataModeLabel({ keyConfigured: true, pro: 25, keyless: 0, recorded: 0 })).toBe("live, CoinMarketCap Pro API");
    expect(cmcDataModeLabel({ keyConfigured: false, pro: 0, keyless: 0, recorded: 25 })).toBe("recorded CMC snapshots");
    expect(cmcDataModeLabel({ keyConfigured: true, pro: 10, keyless: 0, recorded: 15 })).toBe("mixed: 10 live + 15 recorded");
  });
  it("uses the one-decimal label in the recorded decision text", async () => {
    const snaps = await Promise.all(ASSETS.map((a) => getAssetSnapshot(a, { live: false })));
    const r = await preflight({ challenge: menu, snapshots: snaps });
    const base = r.options.find((o) => o.symbol === "USDC" && o.chainName === "Base")!;
    expect(formatScore(base.score)).toBe("83.0");
    expect(r.decision.why[0]).toContain("scores 83.0/100");
    expect(cmcDataModeLabel(r.cmcAccess)).toBe("recorded CMC snapshots");
  });
});
