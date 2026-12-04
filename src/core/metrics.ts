import type { AssetSnapshot } from "./cmc";

export interface PegMetrics {
  spot: number | null;
  spotDevBps: number | null;
  /** 7d DEX hourly candles */
  dexLow7d: number | null;
  dexHigh7d: number | null;
  dexWorstWickBps: number | null;
  dexWorstWickAt: string | null;
  /** 24h DEX range from /v1/dex/token */
  dexLow24h: number | null;
  dexHigh24h: number | null;
  /** 7d CMC hourly aggregate quotes */
  quoteMin7d: number | null;
  quoteMax7d: number | null;
  quoteWorstDevBps: number | null;
  quoteWorstAt: string | null;
  liquidityUsd: number | null;
  holders: number | null;
  securityHits: string[];
  securityLevel: string | null;
  securityUnavailable: boolean;
}

const bps = (p: number) => Math.abs(p - 1) * 10_000;
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

export function computeMetrics(s: AssetSnapshot): PegMetrics {
  let dexLow: number | null = null, dexHigh: number | null = null, worst = 0, worstAt: string | null = null;
  for (const c of s.candles) {
    dexLow = dexLow === null ? c.low : Math.min(dexLow, c.low);
    dexHigh = dexHigh === null ? c.high : Math.max(dexHigh, c.high);
    for (const v of [c.low, c.high]) {
      if (bps(v) > worst) {
        worst = bps(v);
        worstAt = iso(c.ts);
      }
    }
  }
  let qMin: number | null = null, qMax: number | null = null, qWorst = 0, qAt: string | null = null;
  for (const h of s.hourly) {
    qMin = qMin === null ? h.price : Math.min(qMin, h.price);
    qMax = qMax === null ? h.price : Math.max(qMax, h.price);
    if (bps(h.price) > qWorst) {
      qWorst = bps(h.price);
      qAt = iso(h.ts);
    }
  }
  return {
    spot: s.price,
    spotDevBps: s.price === null ? null : bps(s.price),
    dexLow7d: dexLow,
    dexHigh7d: dexHigh,
    dexWorstWickBps: s.candles.length ? worst : null,
    dexWorstWickAt: worstAt,
    dexLow24h: s.low24h,
    dexHigh24h: s.high24h,
    quoteMin7d: qMin,
    quoteMax7d: qMax,
    quoteWorstDevBps: s.hourly.length ? qWorst : null,
    quoteWorstAt: qAt,
    liquidityUsd: s.liquidityUsd,
    holders: s.holders,
    securityHits: s.security?.hits ?? [],
    securityLevel: s.security?.level ?? null,
    securityUnavailable: !!s.security?.unavailable,
  };
}
