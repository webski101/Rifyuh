import { keccak256, stringToBytes, type Hex } from "viem";
import { CHAINS, type ChainKey } from "./chains";
import type { SimulationReport, TypedDataBundle } from "./eip3009";
import type { PreflightResult } from "./preflight";

export interface Receipt {
  kind: "rifyuh-receipt";
  version: 1;
  mode: "dry-run" | "live";
  createdAt: string;
  resource: { url: string | null; description: string | null };
  decision: PreflightResult["decision"];
  payment: {
    chain: string;
    chainName: string;
    asset: string;
    symbol: string;
    method: string;
    amountAtomic: string;
    amountUsd: number | null;
    payer: string;
    payTo: string;
    nonce: string;
    validBefore: string;
  };
  typedData: TypedDataBundle;
  signature: { value: string; recoveredSigner: string | null; matchesPayer: boolean | null; simulatedPreview: boolean };
  simulation: SimulationReport | null;
  settlement: {
    status: "not_attempted" | "settled" | "failed";
    httpStatus: number | null;
    txHash: string | null;
    explorerUrl: string | null;
    network: string | null;
    raw: unknown;
  };
  evidence: { dataSources: PreflightResult["dataSources"] };
  /** keccak256 of the canonical JSON of this receipt without receiptHash — tamper-evident */
  receiptHash: string;
}

export function canonicalJson(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonicalJson).join(",")}]`;
  if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(x);
}

export function hashReceipt(r: Omit<Receipt, "receiptHash">): Hex {
  return keccak256(stringToBytes(canonicalJson(r)));
}

export function explorerTx(chain: string, tx: string): string | null {
  const c = CHAINS[chain as ChainKey];
  return c ? `${c.explorer}/tx/${tx}` : null;
}

export function verifyReceipt(r: Receipt): boolean {
  const { receiptHash, ...rest } = r;
  return hashReceipt(rest) === receiptHash;
}
