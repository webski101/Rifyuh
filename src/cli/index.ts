#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { decodeChallenge, type Challenge } from "../core/challenge";
import { cmcDataModeLabel, preflight, recordedChallenge } from "../core/preflight";
import { formatScore } from "../core/score";
import { SpendLedger } from "../core/ledger";
import { rifyuhPay } from "../core/x402pay";
import { verifyReceipt, type Receipt } from "../core/receipt";
import { CHAINS, type ChainKey } from "../core/chains";
import { publicClient } from "../core/eip3009";
import { formatUnits, parseAbi } from "viem";

const CMC_X402_QUOTES = "https://pro-api.coinmarketcap.com/x402/v3/cryptocurrency/quotes/latest";
const SECRETS = path.resolve(process.cwd(), ".secrets");

function loadChallengeArg(arg?: string): string | Challenge | undefined {
  if (!arg) return undefined;
  if (arg === "recorded") return recordedChallenge() ?? undefined;
  if (fs.existsSync(arg)) return decodeChallenge(fs.readFileSync(arg, "utf8"));
  return arg;
}

function loadPayerKey(): Hex | undefined {
  const fromEnv = process.env.RIFYUH_PAYER_PRIVATE_KEY;
  if (fromEnv) return fromEnv as Hex;
  const p = path.join(SECRETS, "payer.env");
  if (!fs.existsSync(p)) return undefined;
  const m = fs.readFileSync(p, "utf8").match(/^RIFYUH_PAYER_PRIVATE_KEY\s*=\s*"?(0x[0-9a-fA-F]{64})"?/m);
  return m ? (m[1] as Hex) : undefined;
}

const program = new Command();
program.name("rifyuh").description("Rifyuh — before an AI agent pays CoinMarketCap's x402, check which dollar is safe to pay in.").version("0.1.0");

program
  .command("preflight")
  .description("Read an x402 402 menu (recorded CMC menu by default), score every payment asset with CMC data, and decide.")
  .option("-c, --challenge <file|base64|recorded>", "402 challenge to analyse", "recorded")
  .option("--fetch <url>", "fetch a live 402 from an x402 URL instead")
  .option("--no-live", "use bundled CMC recordings only")
  .option("--json", "print JSON")
  .option("--max-per-call <usd>", "per-call cap in USD")
  .option("--wick-band <bps>", "DEX wick band in bps")
  .action(async (o) => {
    let challenge = loadChallengeArg(o.challenge);
    if (o.fetch) {
      const res = await fetch(o.fetch, { headers: { accept: "application/json" } });
      const h = res.headers.get("payment-required");
      challenge = decodeChallenge(h ?? (await res.text()));
    }
    const policy: Record<string, number> = {};
    if (o.maxPerCall) policy.maxUsdPerCall = Number(o.maxPerCall);
    if (o.wickBand) policy.dexWickBandBps = Number(o.wickBand);
    const r = await preflight({ challenge, cmc: { live: o.live }, policy });
    if (o.json) {
      console.log(JSON.stringify(r, null, 2));
      return;
    }
    console.log(`\nRifyuh preflight — ${r.resource.url ?? "x402 resource"}\n`);
    console.log(`DECISION: ${r.decision.headline}\n`);
    console.log(" #  chain              asset  method    score  verdict");
    for (const i of r.ranking) {
      const x = r.options[i];
      console.log(
        ` ${String(x.index).padEnd(2)} ${x.chainName.padEnd(18)} ${x.symbol.padEnd(6)} ${x.method.padEnd(9)} ${formatScore(x.score).padStart(5)}  ${x.verdict}${
          x.verdict === "rejected" ? "  ← " + x.reasons.filter((q) => q.kind === "hard_reject").map((q) => q.message).join("; ") : ""
        }`,
      );
    }
    console.log("\nWhy:");
    for (const w of r.decision.why) console.log(` - ${w}`);
    const src = r.dataSources.map((d) => `${d.assetId}: ${d.live.length} live (${d.via?.pro.length ?? 0} pro) / ${d.recorded.length} recorded`).join(", ");
    console.log(`\nScore basis: ${cmcDataModeLabel(r.cmcAccess)} · scored at ${r.rifyuh.generatedAt}`);
    console.log(`CMC data: ${src}`);
    console.log(`CMC API key configured: ${r.cmcAccess.keyConfigured ? "yes" : "no"}`);
    if (r.cmcAccess.recorded && r.cmcAccess.pro + r.cmcAccess.keyless === 0) {
      console.log("Note: recorded scores can differ from the live dashboard (spot, liquidity and 7d wicks move). Toggle live data off on the dashboard to compare the same snapshot.");
    }
  });

program
  .command("pay")
  .description("Run preflight against a live CMC x402 URL, simulate, then (only with --execute) pay the chosen option.")
  .option("-u, --url <url>", "x402 resource", CMC_X402_QUOTES)
  .option("-p, --param <k=v...>", "query params", (v: string, acc: string[] = []) => [...acc, v], [])
  .option("--execute", "actually send the signed payment (real $0.01)")
  .option("-o, --out <file>", "write the receipt JSON here")
  .action(async (o) => {
    const params: Record<string, string> = {};
    for (const kv of o.param as string[]) {
      const [k, ...rest] = kv.split("=");
      params[k] = rest.join("=");
    }
    if (!Object.keys(params).length && o.url === CMC_X402_QUOTES) params.symbol = "BTC";
    const key = loadPayerKey();
    const ledger = new SpendLedger(path.join(SECRETS, "ledger.json"));
    const res = await rifyuhPay({ url: o.url, params, privateKey: key, execute: !!o.execute, ledger });
    console.log(`\nDECISION: ${res.preflight.decision.headline}`);
    console.log(`Mode: ${res.receipt.mode}  payer: ${res.receipt.payment.payer}`);
    if (res.receipt.simulation) {
      console.log("Simulation:");
      for (const c of res.receipt.simulation.checks) console.log(`  ${c.ok === true ? "✓" : c.ok === false ? "✗" : "·"} ${c.id}: ${c.detail}`);
    }
    console.log(`Signature recovers to payer: ${res.receipt.signature.matchesPayer}${res.receipt.signature.simulatedPreview ? " (preview key)" : ""}`);
    console.log(`Settlement: ${res.receipt.settlement.status}${res.receipt.settlement.txHash ? " tx " + res.receipt.settlement.txHash : ""}`);
    for (const n of res.notes) console.log(`note: ${n}`);
    console.log(`Receipt hash: ${res.receipt.receiptHash}`);
    if (o.out) {
      fs.mkdirSync(path.dirname(o.out), { recursive: true });
      fs.writeFileSync(o.out, JSON.stringify({ receipt: res.receipt, preflight: res.preflight }, null, 2));
      console.log(`Wrote ${o.out}`);
    }
  });

program
  .command("verify")
  .description("Verify a Rifyuh receipt: hash integrity, signature recovery, and (if settled) the on-chain transfer.")
  .argument("<file>", "receipt JSON")
  .action(async (file) => {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const r: Receipt = raw.receipt ?? raw;
    console.log(`receipt hash valid: ${verifyReceipt(r)}`);
    if (r.typedData && r.signature?.value) {
      const { recoverSigner } = await import("../core/eip3009");
      const rec = await recoverSigner(r.typedData, r.signature.value as Hex);
      console.log(`signature recovers to ${rec} (payer ${r.payment.payer}): ${rec.toLowerCase() === r.payment.payer.toLowerCase()}`);
    }
    if (r.settlement.txHash) {
      const client = publicClient(r.payment.chain as ChainKey);
      const rcpt = await client.getTransactionReceipt({ hash: r.settlement.txHash as Hex });
      const transfer = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
      const { decodeEventLog } = await import("viem");
      let found = false;
      for (const log of rcpt.logs) {
        if (log.address.toLowerCase() !== r.payment.asset.toLowerCase()) continue;
        try {
          const ev = decodeEventLog({ abi: transfer, data: log.data, topics: log.topics });
          const a = ev.args as { from: string; to: string; value: bigint };
          if (a.from.toLowerCase() === r.payment.payer.toLowerCase() && a.to.toLowerCase() === r.payment.payTo.toLowerCase() && a.value === BigInt(r.payment.amountAtomic)) found = true;
        } catch {}
      }
      console.log(`on-chain tx ${r.settlement.txHash} status=${rcpt.status}; matching Transfer event: ${found}`);
    } else console.log("no settlement tx on this receipt (dry run)");
  });

program
  .command("wallet")
  .description("Show the throwaway payer address and its balances (never prints the key).")
  .action(async () => {
    const key = loadPayerKey();
    if (!key) return console.log("no payer key found in .secrets/payer.env");
    const addr = privateKeyToAccount(key).address;
    console.log(`payer: ${addr}`);
    const tokens: Record<ChainKey, [string, Hex, number][]> = {
      "eip155:8453": [["USDC", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", 6]],
      "eip155:56": [
        ["USDT", "0x55d398326f99059fF775485246999027B3197955", 18],
        ["USDC", "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", 18],
        ["USD1", "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d", 18],
        ["U", "0xcE24439F2D9C6a2289F741120FE202248B666666", 18],
      ],
    };
    for (const c of Object.keys(tokens) as ChainKey[]) {
      try {
        const client = publicClient(c);
        const native = await client.getBalance({ address: addr });
        const parts = [`native ${formatUnits(native, 18)}`];
        for (const [sym, t, dec] of tokens[c]) {
          const b = (await client.readContract({ address: t, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [addr] })) as bigint;
          parts.push(`${sym} ${formatUnits(b, dec)}`);
        }
        console.log(`${CHAINS[c].name}: ${parts.join(", ")}`);
      } catch (e) {
        console.log(`${CHAINS[c].name}: rpc error ${(e as Error).message.split("\n")[0]}`);
      }
    }
  });

program.parseAsync(process.argv).catch((e) => {
  console.error("error:", (e as Error).message);
  process.exit(1);
});
