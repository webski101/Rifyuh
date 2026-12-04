import fs from "node:fs";
import path from "node:path";

export interface SpendEntry {
  at: string;
  chain: string;
  asset: string;
  amountUsd: number;
  nonce: string;
  payer: string;
  resource: string;
  status: "signed" | "settled" | "failed";
  txHash?: string;
}

/**
 * Spending caps + replay guard. Entries persist to a local JSON file (never committed).
 * - per-call cap and rolling 24h cap are enforced before signing
 * - a nonce can be signed only once (replay guard); signed-but-unsettled authorizations still count
 */
export class SpendLedger {
  private entries: SpendEntry[] = [];
  constructor(private file: string | null = null) {
    if (file && fs.existsSync(file)) {
      try {
        this.entries = JSON.parse(fs.readFileSync(file, "utf8")) as SpendEntry[];
      } catch {
        this.entries = [];
      }
    }
  }
  private save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.entries, null, 2), { mode: 0o600 });
  }
  all(): SpendEntry[] {
    return [...this.entries];
  }
  spentLast24h(now = Date.now()): number {
    return this.entries
      .filter((e) => e.status !== "failed" && now - Date.parse(e.at) < 86_400_000)
      .reduce((a, e) => a + e.amountUsd, 0);
  }
  nonceUsed(nonce: string): boolean {
    const n = nonce.toLowerCase();
    return this.entries.some((e) => e.nonce.toLowerCase() === n && e.status !== "failed");
  }
  check(amountUsd: number, caps: { maxUsdPerCall: number; maxUsdPerDay: number }, now = Date.now()) {
    const spent = this.spentLast24h(now);
    const reasons: string[] = [];
    if (amountUsd > caps.maxUsdPerCall) reasons.push(`$${amountUsd} exceeds per-call cap $${caps.maxUsdPerCall}`);
    if (spent + amountUsd > caps.maxUsdPerDay) reasons.push(`24h spend $${spent.toFixed(4)} + $${amountUsd} exceeds daily cap $${caps.maxUsdPerDay}`);
    return { ok: reasons.length === 0, spent24h: spent, reasons };
  }
  record(e: SpendEntry) {
    this.entries.push(e);
    this.save();
  }
  update(nonce: string, patch: Partial<SpendEntry>) {
    const n = nonce.toLowerCase();
    for (const e of this.entries) if (e.nonce.toLowerCase() === n) Object.assign(e, patch);
    this.save();
  }
}
