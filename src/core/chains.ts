export type ChainKey = "eip155:8453" | "eip155:56";

export interface ChainInfo {
  key: ChainKey;
  name: string;
  short: "base" | "bsc";
  chainId: number;
  explorer: string;
}

export const CHAINS: Record<ChainKey, ChainInfo> = {
  "eip155:8453": { key: "eip155:8453", name: "Base", short: "base", chainId: 8453, explorer: "https://basescan.org" },
  "eip155:56": { key: "eip155:56", name: "BNB Smart Chain", short: "bsc", chainId: 56, explorer: "https://bscscan.com" },
};

/** CoinMarketCap platform ids used by the keyless /public-api DEX endpoints. */
export const CMC_PLATFORM: Record<ChainKey, string> = { "eip155:8453": "base", "eip155:56": "bsc" };

export const PINNED_RPCS: Record<ChainKey, string[]> = {
  "eip155:8453": ["https://mainnet.base.org", "https://base-rpc.publicnode.com", "https://1rpc.io/base"],
  "eip155:56": ["https://bsc-dataseed.bnbchain.org", "https://bsc-rpc.publicnode.com", "https://1rpc.io/bnb"],
};
