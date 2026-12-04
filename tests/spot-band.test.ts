import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Challenge } from "../src/core/challenge";
import { ASSETS } from "../src/core/assets";
import { getAssetSnapshot } from "../src/core/cmc";
import { preflight } from "../src/core/preflight";

const menu = JSON.parse(fs.readFileSync(path.resolve("data/recorded/cmc-x402-402-quotes.json"), "utf8")) as Challenge;

describe("spot band", () => {
  it("rejects an otherwise-fine asset whose current spot is outside the band", async () => {
    const snaps = await Promise.all(ASSETS.map((a) => getAssetSnapshot(a, { live: false })));
    const tweaked = snaps.map((s) => (s.assetId === "BASE_USDC" ? { ...s, price: 0.99 } : s));
    const r = await preflight({ challenge: menu, snapshots: tweaked });
    const base = r.options.find((o) => o.assetId === "BASE_USDC")!;
    expect(base.verdict).toBe("rejected");
    expect(base.reasons.some((x) => x.rule === "spot_band")).toBe(true);
    expect(r.decision.optionIndex).not.toBe(2);
  });
});
