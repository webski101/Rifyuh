import { CHAINS } from "./chains";
import type { PaymentOption } from "./challenge";
import type { PegMetrics } from "./metrics";
import type { Policy } from "./policy";

export type Verdict = "eligible" | "rejected";

export interface Reason {
  rule: string;
  kind: "hard_reject" | "penalty" | "bonus" | "info";
  points?: number;
  message: string;
}

export interface ScoreComponent {
  id: string;
  label: string;
  points: number;
  max: number;
  detail: string;
}

export interface ScoredOption {
  index: number;
  chain: string;
  chainName: string;
  symbol: string;
  assetId: string | null;
  assetName: string;
  token: string;
  method: string;
  methodLabel: string | null;
  amountAtomic: string;
  decimals: number | null;
  nominalUsd: number | null;
  verdict: Verdict;
  score: number;
  components: ScoreComponent[];
  reasons: Reason[];
  metrics: PegMetrics | null;
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const r1 = (x: number) => Math.round(x * 10) / 10;
/** Always one decimal so CLI, API and dashboard print the same number (83 → "83.0"). */
export const formatScore = (x: number) => r1(x).toFixed(1);
const fmt = (x: number | null, d = 4) => (x === null ? "n/a" : x.toFixed(d));
const when = (iso: string | null) => (iso ? ` (${iso.slice(0, 16).replace("T", " ")} UTC)` : "");

/**
 * Deterministic scoring. Every option starts at 0 and accrues points from published components;
 * any hard rule makes the option ineligible regardless of score.
 *   peg stability  0..60  (DEX 7d wicks 0..30, CMC hourly quotes 0..20, spot 0..10)
 *   liquidity      0..15  (log10 of pool liquidity, $1M → 0, $1B → 15)
 *   contract       0..15  (15 minus 2.5 per yellow CMC security finding)
 *   payment rails  0..10  (10 for gasless EIP-3009, 3 for Permit2)
 */
export function scoreOption(o: PaymentOption, m: PegMetrics | null, policy: Policy): ScoredOption {
  const reasons: Reason[] = [];
  const components: ScoreComponent[] = [];

  for (const c of o.checks) {
    if (!c.ok && c.severity === "hard") reasons.push({ rule: c.id, kind: "hard_reject", message: c.message });
    else if (!c.ok && c.severity === "warn") reasons.push({ rule: c.id, kind: "info", message: c.message });
    else if (c.severity === "info") reasons.push({ rule: c.id, kind: "info", message: c.message });
  }

  // amount cap
  if (o.nominalUsd !== null && o.nominalUsd > policy.maxUsdPerCall) {
    reasons.push({
      rule: "cap_per_call",
      kind: "hard_reject",
      message: `asks $${o.nominalUsd.toFixed(4)}, above the per-call cap of $${policy.maxUsdPerCall}`,
    });
  }

  // transfer method: Permit2 is a friction penalty, not a safety failure (unless policy forbids it)
  if (o.method === "permit2") {
    if (!policy.allowPermit2) {
      reasons.push({
        rule: "permit2_needs_approval",
        kind: "hard_reject",
        message: "Permit2 route needs a prior on-chain token approval (costs gas); policy forbids Permit2",
      });
    } else {
      reasons.push({
        rule: "permit2_needs_approval",
        kind: "penalty",
        points: -3,
        message: "Permit2 route needs a prior on-chain token approval (one extra on-chain tx, costs gas)",
      });
    }
  }

  // data-driven rules
  let peg = 0;
  if (!m) {
    if (o.known) reasons.push({ rule: "no_cmc_data", kind: "hard_reject", message: "no CoinMarketCap data available for this asset" });
  } else {
    // DEX 7d wick band
    if (m.dexWorstWickBps === null) {
      reasons.push({ rule: "dex_candles_missing", kind: "info", message: "no DEX candles from CMC for this token" });
    } else {
      if (m.dexWorstWickBps > policy.dexWickBandBps) {
        reasons.push({
          rule: "dex_wick_band",
          kind: "hard_reject",
          message: `DEX traded at $${fmt(worstWick(m))}${when(m.dexWorstWickAt)}, ${Math.round(m.dexWorstWickBps)} bps off $1; outside the ±${policy.dexWickBandBps} bps band`,
        });
      }
      const pts = clamp(30 * (1 - m.dexWorstWickBps / 200), 0, 30);
      peg += pts;
      components.push({
        id: "dex_wick",
        label: "DEX 7d wick",
        points: r1(pts),
        max: 30,
        detail: `worst hourly wick $${fmt(worstWick(m))}${when(m.dexWorstWickAt)} = ${Math.round(m.dexWorstWickBps)} bps off $1`,
      });
    }
    // CMC hourly quotes
    if (m.quoteWorstDevBps === null) {
      reasons.push({ rule: "quotes_missing", kind: "info", message: "no CMC hourly quotes for this asset" });
    } else {
      if (m.quoteWorstDevBps > policy.quoteDeviationMaxBps) {
        reasons.push({
          rule: "quote_deviation",
          kind: "hard_reject",
          message: `CMC hourly price reached ${Math.round(m.quoteWorstDevBps)} bps off $1${when(m.quoteWorstAt)}; limit ${policy.quoteDeviationMaxBps} bps`,
        });
      }
      const pts = clamp(20 * (1 - m.quoteWorstDevBps / 100), 0, 20);
      peg += pts;
      components.push({
        id: "quote_dev",
        label: "CMC hourly quotes 7d",
        points: r1(pts),
        max: 20,
        detail: `range $${fmt(m.quoteMin7d)}–$${fmt(m.quoteMax7d)}, worst ${Math.round(m.quoteWorstDevBps)} bps off $1`,
      });
    }
    if (m.spotDevBps !== null) {
      const pts = clamp(10 * (1 - m.spotDevBps / 50), 0, 10);
      peg += pts;
      components.push({ id: "spot", label: "Spot peg", points: r1(pts), max: 10, detail: `now $${fmt(m.spot, 5)} (${Math.round(m.spotDevBps)} bps off $1)` });
      if (m.spotDevBps > policy.dexWickBandBps) {
        reasons.push({
          rule: "spot_band",
          kind: "hard_reject",
          message: `trading at $${fmt(m.spot)} right now, ${Math.round(m.spotDevBps)} bps off $1; outside the ±${policy.dexWickBandBps} bps band`,
        });
      }
    }
    // liquidity
    if (m.liquidityUsd !== null) {
      if (m.liquidityUsd < policy.minLiquidityUsd) {
        reasons.push({
          rule: "low_liquidity",
          kind: "hard_reject",
          message: `pool liquidity $${(m.liquidityUsd / 1e6).toFixed(1)}M below minimum $${(policy.minLiquidityUsd / 1e6).toFixed(1)}M`,
        });
      }
      const pts = clamp((5 * (Math.log10(Math.max(m.liquidityUsd, 1)) - 6)) , 0, 15);
      components.push({
        id: "liquidity",
        label: "Liquidity",
        points: r1(pts),
        max: 15,
        detail: `$${(m.liquidityUsd / 1e6).toFixed(1)}M pool liquidity${m.holders ? `, ${(m.holders / 1e6).toFixed(2)}M holders` : ""}`,
      });
    }
    // security
    const red = m.securityHits.filter((h) => policy.redSecurityHits.some((r) => h.toLowerCase().includes(r)));
    if (red.length) {
      reasons.push({ rule: "red_security", kind: "hard_reject", message: `CMC security scan flags: ${red.join(", ")}` });
    }
    if (m.securityUnavailable) {
      components.push({ id: "contract", label: "Contract risk", points: 10, max: 15, detail: "CMC has no security scan for this contract (neutral)" });
    } else {
      const yellow = m.securityHits.filter((h) => !red.includes(h));
      const pts = clamp(15 - 2.5 * yellow.length, 0, 15);
      components.push({
        id: "contract",
        label: "Contract risk",
        points: r1(pts),
        max: 15,
        detail: yellow.length ? `CMC flags (yellow): ${yellow.join("; ")}` : "no CMC security findings",
      });
      for (const y of yellow) reasons.push({ rule: "yellow_security", kind: "penalty", points: -2.5, message: y });
    }
  }

  // rails
  const railPts = o.method === "eip3009" ? 10 : o.method === "permit2" ? 3 : 0;
  components.push({
    id: "rails",
    label: "Payment rails",
    points: railPts,
    max: 10,
    detail: o.method === "eip3009" ? "EIP-3009 signed authorization, gasless for the payer" : o.method === "permit2" ? "Permit2, needs on-chain approval" : "unknown method",
  });

  const score = r1(components.reduce((a, c) => a + c.points, 0));
  const verdict: Verdict = reasons.some((r) => r.kind === "hard_reject") ? "rejected" : "eligible";
  const chain = (CHAINS as Record<string, { name: string }>)[o.network];
  return {
    index: o.index,
    chain: o.network,
    chainName: chain?.name ?? o.network,
    symbol: o.symbol,
    assetId: o.known?.id ?? null,
    assetName: o.known?.name ?? o.symbol,
    token: o.asset,
    method: o.method,
    methodLabel: o.methodLabel,
    amountAtomic: o.amountAtomic.toString(),
    decimals: o.decimals,
    nominalUsd: o.nominalUsd,
    verdict,
    score,
    components,
    reasons,
    metrics: m,
  };
}

function worstWick(m: PegMetrics): number | null {
  const lo = m.dexLow7d !== null ? (1 - m.dexLow7d) * 10_000 : -Infinity;
  const hi = m.dexHigh7d !== null ? (m.dexHigh7d - 1) * 10_000 : -Infinity;
  return lo >= hi ? m.dexLow7d : m.dexHigh7d;
}

/** Rank: eligible first, then score desc, then EIP-3009 over Permit2, then menu order. */
export function rankOptions(scored: ScoredOption[]): ScoredOption[] {
  return [...scored].sort((a, b) => {
    if (a.verdict !== b.verdict) return a.verdict === "eligible" ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    const rail = (x: ScoredOption) => (x.method === "eip3009" ? 0 : 1);
    if (rail(a) !== rail(b)) return rail(a) - rail(b);
    return a.index - b.index;
  });
}
