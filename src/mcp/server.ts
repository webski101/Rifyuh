import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { decodeChallenge } from "../core/challenge";
import { preflight, recordedChallenge } from "../core/preflight";
import { rifyuhPay } from "../core/x402pay";
import { verifyReceipt, type Receipt } from "../core/receipt";

export const MCP_NAME = "rifyuh";
export const MCP_VERSION = "0.1.0";

const text = (x: unknown) => ({ content: [{ type: "text" as const, text: typeof x === "string" ? x : JSON.stringify(x, null, 2) }] });

/**
 * Rifyuh MCP server. Read-only by design: it explains and simulates payments but never signs
 * with a real key and never sends a payment, so it is safe to expose publicly.
 */
export function createRifyuhMcpServer(): McpServer {
  const server = new McpServer({ name: MCP_NAME, version: MCP_VERSION });

  server.registerTool(
    "preflight_payment",
    {
      title: "Preflight an x402 payment",
      description:
        "Given an x402 HTTP 402 challenge (base64 PAYMENT-REQUIRED header or JSON) — or none, to use CoinMarketCap's recorded menu — list every accepted payment asset, score each with CoinMarketCap data (DEX wicks, hourly quotes peg, liquidity, holders, security scan), apply hard safety rules and spending caps, and return a deterministic decision: which stablecoin to pay in, and why the others were rejected.",
      inputSchema: {
        challenge: z.string().optional().describe("base64 PAYMENT-REQUIRED header value or the JSON 402 body. Omit to use CMC's recorded menu."),
        url: z.string().url().optional().describe("Alternatively, an x402 URL to fetch the live 402 from."),
        max_usd_per_call: z.number().positive().optional().describe("Override the per-call spending cap (USD)."),
        dex_wick_band_bps: z.number().positive().optional().describe("Override the ± DEX wick band (bps) used as a hard reject."),
        use_recorded_cmc: z.boolean().optional().describe("Skip live CMC calls and use bundled recordings."),
      },
    },
    async ({ challenge, url, max_usd_per_call, dex_wick_band_bps, use_recorded_cmc }) => {
      let ch;
      if (url) {
        const res = await fetch(url, { headers: { accept: "application/json" } });
        ch = decodeChallenge(res.headers.get("payment-required") ?? (await res.text()));
      } else if (challenge) ch = decodeChallenge(challenge);
      else ch = recordedChallenge() ?? undefined;
      const policy: Record<string, number> = {};
      if (max_usd_per_call) policy.maxUsdPerCall = max_usd_per_call;
      if (dex_wick_band_bps) policy.dexWickBandBps = dex_wick_band_bps;
      const r = await preflight({ challenge: ch, policy, cmc: { live: !use_recorded_cmc } });
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                decision: r.decision,
                ranking: r.ranking.map((i) => {
                  const o = r.options[i];
                  return {
                    index: o.index,
                    chain: o.chainName,
                    asset: o.symbol,
                    method: o.method,
                    score: o.score,
                    verdict: o.verdict,
                    rejections: o.reasons.filter((x) => x.kind === "hard_reject").map((x) => x.message),
                    components: o.components,
                  };
                }),
                policy: r.policy,
                dataSources: r.dataSources,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerTool(
    "simulate_payment",
    {
      title: "Simulate the chosen x402 payment",
      description:
        "Fetch a live 402 from an x402 URL (default: CoinMarketCap quotes), run preflight, build the EIP-3009 authorization for the chosen option, sign a preview with a throwaway test key, and run read-only on-chain simulation (domain, balance, nonce, eth_call). Never sends a payment.",
      inputSchema: {
        url: z.string().url().optional().describe("x402 URL, default CMC /x402/v3/cryptocurrency/quotes/latest?symbol=BTC"),
      },
    },
    async ({ url }) => {
      const target = url ?? "https://pro-api.coinmarketcap.com/x402/v3/cryptocurrency/quotes/latest";
      const params = target.includes("coinmarketcap.com/x402") ? { symbol: "BTC" } : undefined;
      const r = await rifyuhPay({ url: target, params, execute: false });
      return text({ decision: r.preflight.decision, receipt: r.receipt, notes: r.notes });
    },
  );

  server.registerTool(
    "verify_receipt",
    {
      title: "Verify a Rifyuh receipt",
      description: "Check a Rifyuh receipt's tamper-evident hash and that its EIP-3009 signature recovers to the stated payer.",
      inputSchema: { receipt_json: z.string().describe("The receipt JSON (or {receipt: ...}).") },
    },
    async ({ receipt_json }) => {
      const raw = JSON.parse(receipt_json);
      const r: Receipt = raw.receipt ?? raw;
      const hashOk = verifyReceipt(r);
      let sig: boolean | null = null;
      let recovered: string | null = null;
      if (r.typedData && r.signature?.value) {
        const { recoverSigner } = await import("../core/eip3009");
        recovered = await recoverSigner(r.typedData, r.signature.value as `0x${string}`);
        sig = recovered.toLowerCase() === r.payment.payer.toLowerCase();
      }
      return text({ hashOk, signatureRecoversToPayer: sig, recovered, settlement: r.settlement });
    },
  );

  return server;
}
