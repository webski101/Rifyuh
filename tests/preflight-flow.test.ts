import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Challenge } from "../src/core/challenge";
import { rifyuhPay } from "../src/core/x402pay";
import { verifyReceipt } from "../src/core/receipt";
import { SpendLedger } from "../src/core/ledger";

const menu = JSON.parse(fs.readFileSync(path.resolve("data/recorded/cmc-x402-402-quotes.json"), "utf8")) as Challenge;

function fakeFetch(calls: string[]): typeof fetch {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    calls.push(h.get("payment-signature") ? "paid" : "unpaid");
    if (h.get("payment-signature")) {
      const settle = Buffer.from(JSON.stringify({ success: true, transaction: "0x" + "ab".repeat(32), network: "eip155:8453" })).toString("base64");
      return new Response(JSON.stringify({ data: { BTC: { price: 1 } } }), { status: 200, headers: { "payment-response": settle } });
    }
    return new Response("{}", { status: 402, headers: { "payment-required": Buffer.from(JSON.stringify(menu)).toString("base64") } });
  }) as typeof fetch;
}

describe("payment flow", () => {
  it("dry run never resends a payment and yields a verifiable receipt", async () => {
    const calls: string[] = [];
    const r = await rifyuhPay({ url: "https://example.test/x402", fetchImpl: fakeFetch(calls), cmc: { live: false }, simulate: false });
    expect(calls).toEqual(["unpaid"]);
    expect(r.receipt.mode).toBe("dry-run");
    expect(r.receipt.payment.chain).toBe("eip155:8453");
    expect(r.receipt.signature.matchesPayer).toBe(true);
    expect(verifyReceipt(r.receipt)).toBe(true);
  });

  it("daily cap blocks execute before anything is sent", async () => {
    const calls: string[] = [];
    const ledger = new SpendLedger(null);
    ledger.record({ at: new Date().toISOString(), chain: "eip155:8453", asset: "0x", amountUsd: 1, nonce: "0x01", payer: "0x", resource: "", status: "settled" });
    const r = await rifyuhPay({
      url: "https://example.test/x402",
      fetchImpl: fakeFetch(calls),
      cmc: { live: false },
      simulate: false,
      execute: true,
      privateKey: "0x7a3f9c1e5b2d8a4f6c0e9b7d5a3f1c8e2d4b6a8f0c2e4a6b8d0f2a4c6e8b0d2a",
      ledger,
    });
    expect(calls).toEqual(["unpaid"]);
    expect(r.notes.join(" ")).toMatch(/cap/i);
  });
});
