import type { ChainKey } from "./chains";

export type AssetId = "BASE_USDC" | "BSC_USDT" | "BSC_USDC" | "BSC_USD1" | "BSC_U";

export interface AssetInfo {
  id: AssetId;
  symbol: string;
  name: string;
  issuer: string;
  chain: ChainKey;
  /** lowercase contract address */
  address: `0x${string}`;
  /** CMC crypto id for quotes/historical (first-party listing where known) */
  cmcId: number;
  /** all CMC crypto ids that share this ticker (ambiguous names are flagged) */
  cmcIdCandidates: number[];
  /** expected on-chain EIP-712 domain, used to verify the 402 menu */
  domain: { name: string; version: string };
  /** Reserves are independently attested (Big-4 / trust charter). Informational only. */
  attestation: "attested" | "unknown";
}

export const ASSETS: AssetInfo[] = [
  {
    id: "BASE_USDC", symbol: "USDC", name: "USD Coin", issuer: "Circle",
    chain: "eip155:8453", address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    cmcId: 3408, cmcIdCandidates: [3408], domain: { name: "USD Coin", version: "2" }, attestation: "attested",
  },
  {
    id: "BSC_USDT", symbol: "USDT", name: "Tether USD (BSC-USD)", issuer: "Tether",
    chain: "eip155:56", address: "0x55d398326f99059ff775485246999027b3197955",
    cmcId: 825, cmcIdCandidates: [825], domain: { name: "Tether USD", version: "1" }, attestation: "attested",
  },
  {
    id: "BSC_USDC", symbol: "USDC", name: "Binance-Peg USD Coin", issuer: "Circle (Binance-Peg)",
    chain: "eip155:56", address: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d",
    cmcId: 3408, cmcIdCandidates: [3408], domain: { name: "USD Coin", version: "1" }, attestation: "attested",
  },
  {
    id: "BSC_USD1", symbol: "USD1", name: "World Liberty Financial USD", issuer: "WLFI / BitGo",
    chain: "eip155:56", address: "0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d",
    cmcId: 36148, cmcIdCandidates: [36148], domain: { name: "World Liberty Financial USD", version: "1" }, attestation: "unknown",
  },
  {
    id: "BSC_U", symbol: "U", name: "United Stables", issuer: "United Stables",
    chain: "eip155:56", address: "0xce24439f2d9c6a2289f741120fe202248b666666",
    cmcId: 39120, cmcIdCandidates: [36639, 39120], domain: { name: "United Stables", version: "1" }, attestation: "unknown",
  },
];

export function findAsset(chain: string, address: string): AssetInfo | undefined {
  return ASSETS.find((a) => a.chain === chain && a.address === address.toLowerCase());
}

/** CoinMarketCap's pinned x402 payment receiver (from CMC's recorded 402 menus). */
export const PINNED_CMC_PAYTO = "0x3c5f3a6ce224bb89d72f5eb4232ecc27f67b3eea";

/** Canonical Permit2 contract (Uniswap). */
export const PERMIT2_ADDRESS = "0x000000000022d473030f116ddee9f6b43ac78ba3";
