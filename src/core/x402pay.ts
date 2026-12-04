import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { decodeChallenge, parseChallenge, type Challenge, type PaymentOption } from "./challenge";
import type { ChainKey } from "./chains";
import { buildEip3009, recoverSigner, signEip3009, simulateEip3009, type SimulationReport, type TypedDataBundle } from "./eip3009";
import { SpendLedger } from "./ledger";
import { preflight, type PreflightResult } from "./preflight";
import type { CmcOptions } from "./cmc";
import { explorerTx, hashReceipt, type Receipt } from "./receipt";

export interface PayOptions {
  url: string;
  /** query string params */
  params?: Record<string, string>;
  /** hex private key; only read from env/.secrets by the CLI, never in the web app */
  privateKey?: Hex;
  /** false (default) = dry run: preflight + simulation + preview signature, nothing is sent back to the server */
  execute?: boolean;
  ledger?: SpendLedger;
  fetchImpl?: typeof fetch;
  policy?: PreflightResult["policy"];
  /** CMC data options (e.g. { live: false } to use recordings) */
  cmc?: CmcOptions;
  /** run read-only on-chain simulation (default true) */
  simulate?: boolean;
}

export interface PayResult {
  receipt: Receipt;
  preflight: PreflightResult;
  paidBody?: unknown;
  notes: string[];
}

export function encodePaymentSignature(challenge: Challenge, option: PaymentOption, td: TypedDataBundle, signature: Hex): string {
  const payload = {
    x402Version: challenge.x402Version,
    resource: challenge.resource,
    accepted: option.raw,
    payload: {
      authorization: {
        from: td.message.from,
        to: td.message.to,
        value: td.message.value,
        validAfter: td.message.validAfter,
        validBefore: td.message.validBefore,
        nonce: td.message.nonce,
      },
      signature,
    },
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

export function decodePaymentResponse(header: string | null): unknown {
  if (!header) return null;
  try {
    return JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    try {
      return JSON.parse(header);
    } catch {
      return header;
    }
  }
}

function fullUrl(url: string, params?: Record<string, string>) {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params ?? {})) u.searchParams.set(k, v);
  return u.toString();
}

/**
 * The Rifyuh payment flow:
 *  1. GET the resource → expect 402 with a PAYMENT-REQUIRED menu
 *  2. preflight: parse menu, pull CMC data, score, apply hard rules → decision
 *  3. caps + replay guard
 *  4. build EIP-3009 typed data, sign (real key, or a throwaway preview key in dry-run without a key)
 *  5. simulate: recover signer, on-chain domain, balance, nonce, eth_call
 *  6. only if execute=true: resend with PAYMENT-SIGNATURE and record the settlement receipt
 */
export async function rifyuhPay(opts: PayOptions): Promise<PayResult> {
  const f = opts.fetchImpl ?? fetch;
  const notes: string[] = [];
  const url = fullUrl(opts.url, opts.params);
  const first = await f(url, { headers: { accept: "application/json" } });
  if (first.status !== 402) {
    throw new Error(`expected HTTP 402 from ${url}, got ${first.status}`);
  }
  const hdr = first.headers.get("payment-required");
  let challenge: Challenge;
  if (hdr) challenge = decodeChallenge(hdr);
  else challenge = decodeChallenge(await first.text());

  const pf = await preflight({ challenge, policy: opts.policy, cmc: opts.cmc });
  const ledger = opts.ledger ?? new SpendLedger(null);
  const options = parseChallenge(challenge, { pinnedPayTo: pf.policy.pinnedPayTo });
  const chosen = pf.decision.optionIndex !== null ? options[pf.decision.optionIndex] : null;

  const account = opts.privateKey ? privateKeyToAccount(opts.privateKey) : null;
  const previewKey = ("0x7a3f9c1e5b2d8a4f6c0e9b7d5a3f1c8e2d4b6a8f0c2e4a6b8d0f2a4c6e8b0d2a") as Hex; // throwaway key for dry-run previews only (public; never funded)
  const signerAccount = account ?? privateKeyToAccount(previewKey);

  const receipt: Receipt = {
    kind: "rifyuh-receipt",
    version: 1,
    mode: opts.execute ? "live" : "dry-run",
    createdAt: new Date().toISOString(),
    resource: pf.resource,
    decision: pf.decision,
    payment: {
      chain: chosen?.network ?? "",
      chainName: chosen ? pf.decision.chainName ?? "" : "",
      asset: chosen?.asset ?? "",
      symbol: chosen?.symbol ?? "",
      method: chosen?.method ?? "",
      amountAtomic: chosen?.amountAtomic.toString() ?? "0",
      amountUsd: chosen?.nominalUsd ?? null,
      payer: signerAccount.address,
      payTo: chosen?.payTo ?? "",
      nonce: "",
      validBefore: "",
    },
    typedData: null as unknown as TypedDataBundle,
    signature: { value: "", recoveredSigner: null, matchesPayer: null, simulatedPreview: !account },
    simulation: null,
    settlement: { status: "not_attempted", httpStatus: null, txHash: null, explorerUrl: null, network: null, raw: null },
    evidence: { dataSources: pf.dataSources },
    receiptHash: "",
  };

  if (!chosen) {
    notes.push("Rifyuh refused: no payment option passed the safety rules.");
    receipt.receiptHash = hashReceipt(stripHash(receipt));
    return { receipt, preflight: pf, notes };
  }
  if (chosen.method !== "eip3009") {
    notes.push("Chosen option is not EIP-3009; Rifyuh does not sign Permit2 payments (would need an on-chain approval).");
    receipt.receiptHash = hashReceipt(stripHash(receipt));
    return { receipt, preflight: pf, notes };
  }

  // caps
  const amountUsd = chosen.nominalUsd ?? Infinity;
  const cap = ledger.check(amountUsd, pf.policy);
  if (!cap.ok) {
    notes.push(`Spending cap blocked payment: ${cap.reasons.join("; ")}`);
    receipt.mode = "dry-run";
    receipt.receiptHash = hashReceipt(stripHash(receipt));
    return { receipt, preflight: pf, notes };
  }

  const td = buildEip3009(chosen, signerAccount.address);
  if (ledger.nonceUsed(td.message.nonce)) throw new Error("replay guard: nonce already used");
  receipt.typedData = td;
  receipt.payment.nonce = td.message.nonce;
  receipt.payment.validBefore = td.message.validBefore;

  const { signature } = await signEip3009(td, opts.privateKey ?? previewKey);
  const recovered = await recoverSigner(td, signature);
  receipt.signature = {
    value: signature,
    recoveredSigner: recovered,
    matchesPayer: recovered.toLowerCase() === signerAccount.address.toLowerCase(),
    simulatedPreview: !account,
  };
  if (!account) notes.push("Dry run without a payer key: signature is a preview made with a public throwaway test key.");

  let sim: SimulationReport | null = null;
  if (opts.simulate !== false) {
    try {
      sim = await simulateEip3009(td, chosen.network as ChainKey, signature);
    } catch (e) {
      notes.push(`simulation unavailable: ${(e as Error).message}`);
    }
  } else notes.push("on-chain simulation skipped");
  receipt.simulation = sim;

  if (opts.execute) {
    if (!account) throw new Error("execute=true requires a payer private key");
    if (!receipt.signature.matchesPayer) throw new Error("signature does not recover to payer; refusing to send");
    if (!sim) throw new Error("on-chain simulation is required before sending a real payment");
    if (sim && sim.checks.some((c) => c.ok === false)) {
      notes.push("Simulation reported a failing check; refusing to send payment.");
      receipt.mode = "dry-run";
    } else {
      ledger.record({
        at: new Date().toISOString(),
        chain: chosen.network,
        asset: chosen.asset,
        amountUsd,
        nonce: td.message.nonce,
        payer: signerAccount.address,
        resource: url,
        status: "signed",
      });
      const header = encodePaymentSignature(challenge, chosen, td, signature);
      const paid = await f(url, { headers: { accept: "application/json", "PAYMENT-SIGNATURE": header } });
      const settle = decodePaymentResponse(paid.headers.get("payment-response") ?? paid.headers.get("x-payment-response"));
      const body = await paid.json().catch(() => null);
      const s = (settle ?? {}) as Record<string, unknown>;
      const tx = typeof s.transaction === "string" ? s.transaction : typeof s.txHash === "string" ? s.txHash : null;
      const ok = paid.ok && (s.success === undefined || s.success === true);
      receipt.settlement = {
        status: ok ? "settled" : "failed",
        httpStatus: paid.status,
        txHash: tx,
        explorerUrl: tx ? explorerTx(chosen.network, tx) : null,
        network: typeof s.network === "string" ? s.network : null,
        raw: settle,
      };
      ledger.update(td.message.nonce, { status: ok ? "settled" : "failed", txHash: tx ?? undefined });
      receipt.receiptHash = hashReceipt(stripHash(receipt));
      return { receipt, preflight: pf, paidBody: body, notes };
    }
  }

  receipt.receiptHash = hashReceipt(stripHash(receipt));
  return { receipt, preflight: pf, notes };
}

function stripHash(r: Receipt): Omit<Receipt, "receiptHash"> {
  const { receiptHash: _h, ...rest } = r;
  return rest;
}

