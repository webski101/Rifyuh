import { decodeChallenge } from "@/core/challenge";
import { preflight } from "@/core/preflight";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const u = new URL(req.url);
  const live = u.searchParams.get("live") !== "0";
  const policy: Record<string, number> = {};
  const wick = Number(u.searchParams.get("wick"));
  if (Number.isFinite(wick) && wick > 0) policy.dexWickBandBps = wick;
  const cap = Number(u.searchParams.get("cap"));
  if (Number.isFinite(cap) && cap > 0) policy.maxUsdPerCall = cap;
  let challenge;
  const c = u.searchParams.get("challenge");
  if (c) {
    try {
      challenge = decodeChallenge(c);
    } catch {
      return Response.json({ error: "could not decode challenge" }, { status: 400 });
    }
  }
  const r = await preflight({ challenge, policy, cmc: { live } });
  return Response.json(r, { headers: { "cache-control": "no-store" } });
}
