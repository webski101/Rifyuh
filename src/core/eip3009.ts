import {
  createPublicClient,
  encodeFunctionData,
  fallback,
  getAddress,
  hashTypedData,
  http,
  parseAbi,
  recoverTypedDataAddress,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CHAINS, PINNED_RPCS, type ChainKey } from "./chains";
import type { PaymentOption } from "./challenge";

export const transferWithAuthorizationTypes = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

const tokenAbi = parseAbi([
  "function name() view returns (string)",
  "function version() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);

export interface Authorization {
  from: Hex;
  to: Hex;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: Hex;
}

export interface TypedDataBundle {
  domain: { name: string; version: string; chainId: number; verifyingContract: Hex };
  types: typeof transferWithAuthorizationTypes;
  primaryType: "TransferWithAuthorization";
  message: Authorization;
}

export function randomNonce(): Hex {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return ("0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")) as Hex;
}

export function buildEip3009(option: PaymentOption, from: Hex, opts: { nonce?: Hex; nowSec?: number } = {}): TypedDataBundle {
  if (option.method !== "eip3009") throw new Error("option is not EIP-3009");
  const chain = CHAINS[option.network as ChainKey];
  if (!chain) throw new Error(`unsupported network ${option.network}`);
  const now = opts.nowSec ?? Math.floor(Date.now() / 1000);
  return {
    domain: {
      name: option.domainName ?? option.known?.domain.name ?? "",
      version: option.domainVersion ?? option.known?.domain.version ?? "1",
      chainId: chain.chainId,
      verifyingContract: getAddress(option.asset),
    },
    types: transferWithAuthorizationTypes,
    primaryType: "TransferWithAuthorization",
    message: {
      from: getAddress(from),
      to: getAddress(option.payTo),
      value: option.amountAtomic.toString(),
      validAfter: "0",
      validBefore: String(now + option.maxTimeoutSeconds + 300),
      nonce: opts.nonce ?? randomNonce(),
    },
  };
}

export function typedDataHash(td: TypedDataBundle): Hex {
  return hashTypedData({
    domain: td.domain,
    types: td.types,
    primaryType: td.primaryType,
    message: {
      from: td.message.from,
      to: td.message.to,
      value: BigInt(td.message.value),
      validAfter: BigInt(td.message.validAfter),
      validBefore: BigInt(td.message.validBefore),
      nonce: td.message.nonce,
    },
  });
}

export async function recoverSigner(td: TypedDataBundle, signature: Hex): Promise<Hex> {
  return recoverTypedDataAddress({
    domain: td.domain,
    types: td.types,
    primaryType: td.primaryType,
    message: {
      from: td.message.from,
      to: td.message.to,
      value: BigInt(td.message.value),
      validAfter: BigInt(td.message.validAfter),
      validBefore: BigInt(td.message.validBefore),
      nonce: td.message.nonce,
    },
    signature,
  });
}

export function publicClient(chain: ChainKey, rpc?: string) {
  const urls = rpc ? [rpc] : PINNED_RPCS[chain];
  return createPublicClient({ transport: fallback(urls.map((u) => http(u, { timeout: 8000 }))) });
}

export interface SimulationReport {
  ok: boolean;
  checks: { id: string; ok: boolean | null; detail: string }[];
  onchainDomain?: { name: string | null; version: string | null; decimals: number | null };
  balanceAtomic?: string;
  balanceUsd?: number;
  nonceUsedOnchain?: boolean;
  ethCall?: "success" | "revert" | "skipped";
}

/** Read-only pre-sign simulation: on-chain domain, payer balance, nonce state, and an eth_call of the transfer. */
export async function simulateEip3009(td: TypedDataBundle, chain: ChainKey, signature?: Hex, rpc?: string): Promise<SimulationReport> {
  const client = publicClient(chain, rpc);
  const token = td.domain.verifyingContract;
  const checks: SimulationReport["checks"] = [];
  const rep: SimulationReport = { ok: true, checks };
  const tryRead = async <T>(fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch {
      return null;
    }
  };
  const [name, version, decimals] = await Promise.all([
    tryRead(() => client.readContract({ address: token, abi: tokenAbi, functionName: "name" }) as Promise<string>),
    tryRead(() => client.readContract({ address: token, abi: tokenAbi, functionName: "version" }) as Promise<string>),
    tryRead(() => client.readContract({ address: token, abi: tokenAbi, functionName: "decimals" }) as Promise<number>),
  ]);
  rep.onchainDomain = { name, version, decimals: decimals === null ? null : Number(decimals) };
  if (name !== null) {
    const ok = name === td.domain.name;
    checks.push({ id: "domain_name", ok, detail: ok ? `on-chain name "${name}" matches the signed domain` : `on-chain name "${name}" ≠ signed "${td.domain.name}"` });
  } else checks.push({ id: "domain_name", ok: null, detail: "could not read on-chain name" });
  if (version !== null) {
    const ok = version === td.domain.version;
    checks.push({ id: "domain_version", ok, detail: ok ? `on-chain version "${version}" matches` : `on-chain version "${version}" ≠ signed "${td.domain.version}"` });
  }
  const bal = await tryRead(() => client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [td.message.from] }) as Promise<bigint>);
  if (bal !== null) {
    const dec = decimals === null ? 18 : Number(decimals);
    rep.balanceAtomic = bal.toString();
    rep.balanceUsd = Number(bal) / 10 ** dec;
    const ok = bal >= BigInt(td.message.value);
    checks.push({ id: "balance", ok, detail: `payer holds ${rep.balanceUsd.toFixed(6)} tokens; needs ${Number(td.message.value) / 10 ** dec}` });
  } else checks.push({ id: "balance", ok: null, detail: "could not read balance" });
  const used = await tryRead(() => client.readContract({ address: token, abi: tokenAbi, functionName: "authorizationState", args: [td.message.from, td.message.nonce] }) as Promise<boolean>);
  if (used !== null) {
    rep.nonceUsedOnchain = used;
    checks.push({ id: "nonce_unused", ok: !used, detail: used ? "nonce already used on-chain" : "nonce unused on-chain" });
  }

  if (signature) {
    const sig = signature.slice(2);
    const r = ("0x" + sig.slice(0, 64)) as Hex;
    const s = ("0x" + sig.slice(64, 128)) as Hex;
    let v = parseInt(sig.slice(128, 130), 16);
    if (v < 27) v += 27;
    try {
      await client.call({
        to: token,
        data: encodeFunctionData({
          abi: tokenAbi,
          functionName: "transferWithAuthorization",
          args: [
            td.message.from,
            td.message.to,
            BigInt(td.message.value),
            BigInt(td.message.validAfter),
            BigInt(td.message.validBefore),
            td.message.nonce,
            v,
            r,
            s,
          ],
        }),
      });
      rep.ethCall = "success";
      checks.push({ id: "eth_call", ok: true, detail: "eth_call of transferWithAuthorization succeeds" });
    } catch (e) {
      rep.ethCall = "revert";
      const msg = (e as { shortMessage?: string; message?: string }).shortMessage ?? (e as Error).message ?? "revert";
      const unfunded = bal !== null && bal < BigInt(td.message.value);
      checks.push({ id: "eth_call", ok: unfunded ? null : false, detail: `eth_call reverted: ${msg.split("\n")[0]}${unfunded ? " (expected: payer is unfunded)" : ""}` });
    }
  } else {
    rep.ethCall = "skipped";
  }
  rep.ok = checks.every((c) => c.ok !== false);
  return rep;
}

/** Sign only; the caller must already have run preflight + caps + simulation. Key never leaves this process. */
export async function signEip3009(td: TypedDataBundle, privateKey: Hex): Promise<{ signature: Hex; signer: Hex }> {
  const account = privateKeyToAccount(privateKey);
  const signature = await account.signTypedData({
    domain: td.domain,
    types: td.types,
    primaryType: td.primaryType,
    message: {
      from: td.message.from,
      to: td.message.to,
      value: BigInt(td.message.value),
      validAfter: BigInt(td.message.validAfter),
      validBefore: BigInt(td.message.validBefore),
      nonce: td.message.nonce,
    },
  });
  return { signature, signer: account.address };
}
