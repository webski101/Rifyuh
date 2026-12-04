import { rifyuhPay } from "@/core/x402pay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public dry-run: live CMC 402 → preflight → preview signature (throwaway test key) → on-chain simulation. Never pays. */
export async function GET() {
  try {
    const r = await rifyuhPay({
      url: "https://pro-api.coinmarketcap.com/x402/v3/cryptocurrency/quotes/latest",
      params: { symbol: "BTC" },
      execute: false,
    });
    return Response.json({ decision: r.preflight.decision, receipt: r.receipt, notes: r.notes }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 502 });
  }
}
