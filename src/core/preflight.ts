import { ASSETS, type AssetId } from "./assets";
import { decodeChallenge, parseChallenge, type Challenge, type PaymentOption } from "./challenge";
import { cmcApiKey, getAssetSnapshot, type AssetSnapshot, type CmcOptions } from "./cmc";
import { computeMetrics } from "./metrics";
import { DEFAULT_POLICY, type Policy } from "./policy";
import { formatScore, rankOptions, scoreOption, type ScoredOption } from "./score";

export interface PreflightInput {
  /** base64 PAYMENT-REQUIRED header value, or the JSON challenge */
  challenge?: string | Challenge;
  policy?: Partial<Policy>;
  cmc?: CmcOptions;
  /** pre-supplied snapshots (tests / recorded demo) */
  snapshots?: AssetSnapshot[];
}

export interface Decision {
  status: "pay" | "refuse";
  optionIndex: number | null;
  chain: string | null;
  chainName: string | null;
  symbol: string | null;
  method: string | null;
  amountUsd: number | null;
  headline: string;
  why: string[];
}

export interface PreflightResult {
  rifyuh: { version: string; generatedAt: string };
  resource: { url: string | null; description: string | null };
  policy: Policy;
  decision: Decision;
  options: ScoredOption[];
  ranking: number[];
  dataSources: { assetId: AssetId; live: string[]; recorded: string[]; missing: string[]; recordedAt: string | null; via?: { pro: string[]; keyless: string[] } }[];
  cmcAccess: { keyConfigured: boolean; pro: number; keyless: number; recorded: number };
}

export const RIFYUH_VERSION = "0.1.0";

export function recordedChallenge(): Challenge | null {
  // The recorded live 402 from CMC's /x402/v3/cryptocurrency/quotes/latest.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readRecordedRaw } = requireRecorded();
  return (readRecordedRaw("cmc-x402-402-quotes.json") as Challenge | null) ?? null;
}

function requireRecorded() {
  return recordedModule;
}
import * as recordedModule from "./recorded";

function explain(chosen: ScoredOption | undefined, all: ScoredOption[]): string[] {
  const why: string[] = [];
  if (chosen) {
    const m = chosen.metrics;
    why.push(
      `${chosen.assetName} on ${chosen.chainName} via ${chosen.method === "eip3009" ? "EIP-3009 (gasless)" : chosen.method} scores ${formatScore(chosen.score)}/100, the highest among options that pass every hard rule.`,
    );
    if (m) {
      if (m.dexLow7d !== null) why.push(`Its worst DEX hourly wick in 7 days is ${Math.round(m.dexWorstWickBps ?? 0)} bps off $1 (low $${m.dexLow7d.toFixed(4)}, high $${m.dexHigh7d?.toFixed(4)}).`);
      if (m.quoteWorstDevBps !== null) why.push(`CMC hourly quotes stayed within ${Math.round(m.quoteWorstDevBps)} bps of $1 over 7 days.`);
      if (m.liquidityUsd !== null) why.push(`Pool liquidity is $${(m.liquidityUsd / 1e6).toFixed(1)}M.`);
    }
  }
  const rejectedAssets = new Map<string, string[]>();
  for (const o of all) {
    if (o.verdict !== "rejected") continue;
    const hard = o.reasons.filter((r) => r.kind === "hard_reject").map((r) => r.message);
    const key = `${o.symbol} (${o.chainName})`;
    rejectedAssets.set(key, [...new Set([...(rejectedAssets.get(key) ?? []), ...hard])]);
  }
  for (const [k, msgs] of rejectedAssets) why.push(`Rejected ${k}: ${msgs.join("; ")}.`);
  return why;
}

export async function preflight(input: PreflightInput = {}): Promise<PreflightResult> {
  const policy: Policy = { ...DEFAULT_POLICY, ...(input.policy ?? {}) };
  const challenge: Challenge =
    typeof input.challenge === "string"
      ? decodeChallenge(input.challenge)
      : (input.challenge ?? recordedChallenge() ?? (() => { throw new Error("no 402 challenge available"); })());
  const options: PaymentOption[] = parseChallenge(challenge, { pinnedPayTo: policy.pinnedPayTo });

  const needed = new Set(options.map((o) => o.known?.id).filter(Boolean) as AssetId[]);
  const snaps = input.snapshots ?? (await Promise.all(ASSETS.filter((a) => needed.has(a.id)).map((a) => getAssetSnapshot(a, input.cmc))));
  const byId = new Map(snaps.map((s) => [s.assetId, s]));

  const scored = options.map((o) => {
    const snap = o.known ? byId.get(o.known.id) : undefined;
    return scoreOption(o, snap ? computeMetrics(snap) : null, policy);
  });
  const ranked = rankOptions(scored);
  const chosen = ranked.find((s) => s.verdict === "eligible");

  const decision: Decision = chosen
    ? {
        status: "pay",
        optionIndex: chosen.index,
        chain: chosen.chain,
        chainName: chosen.chainName,
        symbol: chosen.symbol,
        method: chosen.method,
        amountUsd: chosen.nominalUsd,
        headline: `Pay $${chosen.nominalUsd?.toFixed(2) ?? "?"} in ${chosen.symbol} on ${chosen.chainName} via ${chosen.method === "eip3009" ? "EIP-3009" : chosen.method}`,
        why: explain(chosen, scored),
      }
    : {
        status: "refuse",
        optionIndex: null,
        chain: null,
        chainName: null,
        symbol: null,
        method: null,
        amountUsd: null,
        headline: "Do not pay: no option on the menu passes Rifyuh's safety rules",
        why: explain(undefined, scored),
      };

  return {
    rifyuh: { version: RIFYUH_VERSION, generatedAt: new Date().toISOString() },
    resource: { url: challenge.resource?.url ?? null, description: challenge.resource?.description ?? null },
    policy,
    decision,
    options: scored,
    ranking: ranked.map((r) => r.index),
    dataSources: snaps.map((s) => ({ assetId: s.assetId, ...s.source, recordedAt: s.recordedAt })),
    cmcAccess: {
      keyConfigured: !!cmcApiKey(),
      pro: snaps.reduce((a, s) => a + (s.source.via?.pro.length ?? 0), 0),
      keyless: snaps.reduce((a, s) => a + (s.source.via?.keyless.length ?? 0), 0),
      recorded: snaps.reduce((a, s) => a + s.source.recorded.length, 0),
    },
  };
}

/** Short label for whether this preflight used live Pro, keyless, recorded, or a mix. */
export function cmcDataModeLabel(access: PreflightResult["cmcAccess"]): string {
  const live = access.pro + access.keyless;
  if (live > 0 && access.recorded === 0) {
    if (access.pro > 0 && access.keyless === 0) return "live, CoinMarketCap Pro API";
    if (access.keyless > 0 && access.pro === 0) return "live, keyless public-api";
    return "live, Pro API and keyless public-api";
  }
  if (live === 0 && access.recorded > 0) return "recorded CMC snapshots";
  if (live > 0 && access.recorded > 0) return `mixed: ${live} live + ${access.recorded} recorded`;
  return "no CMC data";
}
