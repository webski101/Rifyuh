import { PINNED_CMC_PAYTO } from "./assets";

export interface Policy {
  /** hard cap per x402 call, USD */
  maxUsdPerCall: number;
  /** hard cap on cumulative spend tracked by this Rifyuh instance, USD */
  maxUsdPerDay: number;
  /** DEX 7d wick band around $1, basis points. A wick outside ⇒ reject. */
  dexWickBandBps: number;
  /** CMC hourly quotes 7d max |price-1|, basis points. Exceed ⇒ reject. */
  quoteDeviationMaxBps: number;
  /** minimum pool liquidity (USD) for the asset on its chain */
  minLiquidityUsd: number;
  /** security findings (CMC security/detail hits) treated as disqualifying */
  redSecurityHits: string[];
  /** allow permit2 options (requires an on-chain approval ⇒ gas). Default true: allowed with a penalty. */
  allowPermit2: boolean;
  /** pinned receivers */
  pinnedPayTo: string[];
}

export const DEFAULT_POLICY: Policy = {
  maxUsdPerCall: 0.05,
  maxUsdPerDay: 1.0,
  dexWickBandBps: 50,
  quoteDeviationMaxBps: 50,
  minLiquidityUsd: 5_000_000,
  redSecurityHits: ["honeypot", "rug_pull", "scam", "fake_token", "malicious_creator", "selfdestruct", "hack"],
  allowPermit2: true,
  pinnedPayTo: [PINNED_CMC_PAYTO],
};
