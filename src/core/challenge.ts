import { z } from "zod";
import { findAsset, PINNED_CMC_PAYTO, type AssetInfo } from "./assets";

/** x402 v2 PaymentRequirements (one entry of `accepts`). */
export const requirementSchema = z
  .object({
    scheme: z.string(),
    network: z.string(),
    amount: z.string().regex(/^[0-9]+$/),
    asset: z.string(),
    payTo: z.string(),
    maxTimeoutSeconds: z.number().int().positive().optional(),
    extra: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export const challengeSchema = z
  .object({
    x402Version: z.number().int(),
    error: z.string().optional(),
    resource: z.object({ url: z.string().optional(), description: z.string().optional(), mimeType: z.string().optional() }).passthrough().optional(),
    accepts: z.array(requirementSchema).min(1),
    extensions: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export type PaymentRequirement = z.infer<typeof requirementSchema>;
export type Challenge = z.infer<typeof challengeSchema>;

export type TransferMethod = "eip3009" | "permit2" | "unknown";

export interface PaymentOption {
  index: number;
  raw: PaymentRequirement;
  scheme: string;
  network: string;
  asset: string;
  payTo: string;
  amountAtomic: bigint;
  maxTimeoutSeconds: number;
  /** normalised method */
  method: TransferMethod;
  /** label exactly as the server sent it (e.g. "permit2-exact") */
  methodLabel: string | null;
  decimals: number | null;
  domainName: string | null;
  domainVersion: string | null;
  signerAddress: string | null;
  spenderAddress: string | null;
  known: AssetInfo | null;
  symbol: string;
  /** USD value of the amount, assuming $1 peg (we price later with CMC) */
  nominalUsd: number | null;
  checks: OptionCheck[];
}

export interface OptionCheck {
  id: "scheme" | "payto" | "known_asset" | "domain" | "method_label";
  ok: boolean;
  severity: "hard" | "warn" | "info";
  message: string;
}

function b64decode(s: string): string {
  const norm = s.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(norm, "base64").toString("utf8");
}

/** Decode the base64 `PAYMENT-REQUIRED` header (or a raw JSON body fallback). */
export function decodeChallenge(input: string): Challenge {
  const trimmed = input.trim();
  const json = trimmed.startsWith("{") ? trimmed : b64decode(trimmed);
  return challengeSchema.parse(JSON.parse(json));
}

export function normalizeMethod(label: unknown): TransferMethod {
  if (typeof label !== "string") return "unknown";
  const l = label.toLowerCase();
  if (l === "eip3009") return "eip3009";
  if (l.startsWith("permit2")) return "permit2";
  return "unknown";
}

export interface ParseOptions {
  pinnedPayTo?: string[];
}

export const KNOWN_DECIMALS: Record<string, number> = {
  "eip155:8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": 6,
  "eip155:56:0x55d398326f99059ff775485246999027b3197955": 18,
  "eip155:56:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d": 18,
  "eip155:56:0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d": 18,
  "eip155:56:0xce24439f2d9c6a2289f741120fe202248b666666": 18,
};

export function parseChallenge(challenge: Challenge, opts: ParseOptions = {}): PaymentOption[] {
  const pinned = (opts.pinnedPayTo ?? [PINNED_CMC_PAYTO]).map((p) => p.toLowerCase());
  return challenge.accepts.map((raw, index) => {
    const extra = (raw.extra ?? {}) as Record<string, unknown>;
    const label = typeof extra.assetTransferMethod === "string" ? extra.assetTransferMethod : null;
    let method = normalizeMethod(label);
    // Per the x402 spec, an "exact" EVM option with no assetTransferMethod defaults to EIP-3009.
    if (method === "unknown" && label === null && raw.scheme === "exact") method = "eip3009";
    // CMC's menu omits decimals; use the on-chain decimals from the registry (CMC dex/token `dec` agrees).
    const decimals = typeof extra.decimals === "number" ? extra.decimals : (KNOWN_DECIMALS[`${raw.network}:${raw.asset.toLowerCase()}`] ?? null);
    const known = findAsset(raw.network, raw.asset) ?? null;
    const amountAtomic = BigInt(raw.amount);
    const nominalUsd = decimals !== null ? Number(amountAtomic) / 10 ** decimals : known ? Number(amountAtomic) / 1e18 : null;
    const domainName = typeof extra.name === "string" ? extra.name : null;
    const domainVersion = typeof extra.version === "string" ? extra.version : null;
    const checks: OptionCheck[] = [];
    checks.push({
      id: "scheme",
      ok: raw.scheme === "exact",
      severity: "hard",
      message: raw.scheme === "exact" ? "scheme is exact" : `unsupported scheme "${raw.scheme}"`,
    });
    const payToOk = pinned.includes(raw.payTo.toLowerCase());
    checks.push({
      id: "payto",
      ok: payToOk,
      severity: "hard",
      message: payToOk ? "payTo matches the pinned CoinMarketCap receiver" : `payTo ${raw.payTo} is NOT the pinned receiver`,
    });
    checks.push({
      id: "known_asset",
      ok: !!known,
      severity: "hard",
      message: known ? `known asset ${known.name} on ${known.chain}` : "asset is not in Rifyuh's stablecoin registry",
    });
    if (known && domainName) {
      const dOk = domainName === known.domain.name;
      checks.push({
        id: "domain",
        ok: dOk,
        severity: "warn",
        message: dOk
          ? `EIP-712 domain name "${domainName}" matches ${known.symbol}`
          : `EIP-712 domain name "${domainName}" differs from on-chain name "${known.domain.name}" (a signature would be invalid; server may rely on ecrecover)`,
      });
    }
    if (label && label !== method) {
      checks.push({
        id: "method_label",
        ok: true,
        severity: "info",
        message: `server labels method "${label}"; Rifyuh normalises it to ${method} (some SDKs treat any non-"permit2" label as EIP-3009)`,
      });
    }
    return {
      index,
      raw,
      scheme: raw.scheme,
      network: raw.network,
      asset: raw.asset.toLowerCase(),
      payTo: raw.payTo,
      amountAtomic,
      maxTimeoutSeconds: raw.maxTimeoutSeconds ?? 30,
      method,
      methodLabel: label,
      decimals,
      domainName,
      domainVersion,
      signerAddress: typeof extra.signerAddress === "string" ? extra.signerAddress : null,
      spenderAddress: typeof extra.spenderAddress === "string" ? extra.spenderAddress : null,
      known,
      symbol: known?.symbol ?? String(extra.symbol ?? "UNKNOWN"),
      nominalUsd,
      checks,
    };
  });
}
