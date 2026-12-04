import { ASSETS } from "@/core/assets";
import { getAssetSnapshot } from "@/core/cmc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 7d hourly series per asset for the peg chart (DEX candle low/high + CMC hourly quotes). */
export async function GET(req: Request) {
  const live = new URL(req.url).searchParams.get("live") !== "0";
  const snaps = await Promise.all(ASSETS.map((a) => getAssetSnapshot(a, { live })));
  return Response.json(
    {
      assets: snaps.map((s) => {
        const a = ASSETS.find((x) => x.id === s.assetId)!;
        return {
          assetId: s.assetId,
          label: `${a.symbol} · ${a.chain === "eip155:8453" ? "Base" : "BSC"}`,
          candles: s.candles.map((c) => ({ t: c.ts, low: c.low, high: c.high })),
          quotes: s.hourly.map((h) => ({ t: h.ts, p: h.price })),
          live: s.source.live,
          recorded: s.source.recorded,
          via: s.source.via,
        };
      }),
    },
    { headers: { "cache-control": "no-store" } },
  );
}
