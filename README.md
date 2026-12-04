# Rifyuh

**Before your AI agent pays CoinMarketCap's x402, Rifyuh checks which dollar is safe to pay in.**

CoinMarketCap's x402 endpoints answer `402 Payment Required` with a *menu* of ways to pay $0.01:
Base USDC, and on BNB Smart Chain: U, USD1, USDT and USDC, through EIP-3009 or Permit2.
Most agents take the first option. Rifyuh reads the whole menu, scores every stablecoin with
**CoinMarketCap's own data**, applies hard safety rules and spending caps, simulates the signature on-chain,
and only then signs. Every payment produces a tamper-evident receipt you can verify against the chain.

Built for the CoinMarketCap **Build with CMC: API Hackathon** (Round 2), track *AI Agents & Automation*.

- Live dashboard: https://rifyuh.vercel.app
- MCP server (remote, read-only): `POST https://rifyuh.vercel.app/api/mcp`
- Source: https://github.com/webski101/Rifyuh

---

## What it found on CMC's live menu (recorded 2026-12-04)

| # | Chain | Asset | Method label | Score | Verdict | Why |
|---|-------|-------|--------------|------:|---------|-----|
| 2 | Base | USDC | eip3009 | **83** | ✅ **chosen** | worst 7d DEX wick 10 bps, CMC hourly quotes within 5 bps, $168M liquidity, gasless |
| 3 | BSC | USDC | permit2-exact | 78 | eligible, 2nd | solid peg; Permit2 needs an on-chain approval (gas) |
| 6 | BSC | USDT | permit2-exact | 74 | eligible, 3rd | mintable flag; Permit2 |
| 1 | BSC | U | eip3009 | 47.5 | ❌ rejected | DEX traded at **$0.9805** (2026-12-03 20:00 UTC) and up to $1.0183, 195 bps off $1; spot **$0.9918** at 01:09 UTC on 12-04 |
| 5 | BSC | USD1 | eip3009 | 28.2 | ❌ rejected | DEX wick to **$0.9335** (2026-11-28 07:00 UTC); CMC hourly price 131 bps off $1 |

(Permit2 variants of U and USD1 are also rejected. Numbers change as live CMC data refreshes.)

## How it works

```
 GET x402 resource ──► 402 + PAYMENT-REQUIRED (base64 menu)
        │
        ▼
 1. Parse menu       scheme, network, asset, amount, payTo, assetTransferMethod, EIP-712 name/version
 2. Verify menu      payTo == pinned CMC receiver · asset in stablecoin registry · domain matches on-chain
 3. CMC data         /v1/dex/token · /v1/dex/security/detail · /v1/dex/holders/count · /v1/k-line/candles
                     · /v3/cryptocurrency/quotes/historical   (keyless public-api, cached, recorded fallback)
 4. Score + rules    deterministic 0–100 score; hard rejects; per-call and rolling 24h caps; replay guard
 5. Simulate         build EIP-3009 typed data → sign → recover signer → on-chain domain/balance/nonce → eth_call
 6. Pay + receipt    resend with PAYMENT-SIGNATURE → settlement tx → receipt with keccak256 hash
```

### Scoring (deterministic, published)

| Component | Max | Rule |
|-----------|----:|------|
| DEX 7d wick | 30 | `30 × (1 − worst hourly wick bps / 200)` from CMC k-line candles |
| CMC hourly quotes 7d | 20 | `20 × (1 − worst \|price−1\| bps / 100)` from CMC quotes/historical |
| Spot peg | 10 | `10 × (1 − \|spot−1\| bps / 50)` from CMC dex/token |
| Liquidity | 15 | `5 × (log10(pool liquidity) − 6)`, $1M → 0, $1B → 15 |
| Contract risk | 15 | 15 − 2.5 per yellow CMC security finding (10 if CMC has no scan) |
| Payment rails | 10 | 10 gasless EIP-3009 · 3 Permit2 (needs on-chain approval, costs gas) |

**Hard rejects** (any one ⇒ the option is ineligible): scheme ≠ `exact`; `payTo` ≠ pinned CMC receiver
`0x3C5f…3eeA`; asset not in the registry; amount above the per-call cap (default $0.05); DEX wick outside
±50 bps; CMC hourly deviation above 50 bps; pool liquidity below $5M; red CMC security findings
(honeypot, rug pull, scam, fake token…). Ranking: eligible first, then score, then EIP-3009 before Permit2.

Scores are always printed to one decimal (so 83 is `83.0`). The CLI and the dashboard use the same
function. Live scores move by a few tenths as CMC spot, liquidity and 7-day wicks refresh — a CLI
run and a dashboard load a few minutes apart can read 82.5 vs 82.8 even though both are live. Each
output labels the basis (`live, CoinMarketCap Pro API` vs `recorded CMC snapshots`) and the time
the snapshot was scored. Use `--no-live` / uncheck “use live CMC data” to compare the same bundled
recording.


Security-scan flags are scored on findings, not CMC's overall label: CMC labels U "safe" even though its
scan lists blacklist, pausable, mintable and upgradeable, and CMC labels Base USDC "caution" with the same list.

## CoinMarketCap endpoints used

| Endpoint | Used for |
|----------|----------|
| `GET https://pro-api.coinmarketcap.com/x402/v3/cryptocurrency/quotes/latest` | the paid x402 resource: returns the 402 menu, then the paid data |
| `GET /public-api/v1/dex/token?platform&address` | spot price, 24h high/low, pool liquidity, decimals, risk level |
| `GET /public-api/v1/dex/security/detail?platformName&address` | contract security findings |
| `GET /public-api/v1/dex/holders/count?platform&tokenAddress` | holder count |
| `GET /public-api/v1/k-line/candles?platform&address&interval=1h` | 7d hourly DEX highs/lows (wicks) |
| `GET /public-api/v3/cryptocurrency/quotes/historical?id&interval=1h` | 7d hourly aggregate prices (peg) |

**Access order for every data call:**
1. **CMC Pro API** (`https://pro-api.coinmarketcap.com/...` with `X-CMC_PRO_API_KEY`) when `CMC_API_KEY` is set
   (server-side env var only; never exposed to the browser).
2. **Keyless** mirror (`https://pro-api.coinmarketcap.com/public-api/...`) if the Pro call fails or no key is set.
3. **Bundled recordings** of real CMC responses in `data/recorded/snapshots/` (each file stores the URL and the time it
   was recorded).

Responses are cached for 10 minutes per server instance, and on Vercel also in Next's shared Data Cache across
instances (3 hours for historical/security data, 30 minutes for dex/token spot data). Query times are rounded to the
hour so cache keys stay stable. Identical concurrent requests are merged into one call (the Pro plan allows
50 requests/minute). The output and UI label every data point *live (Pro API)*, *live (keyless)* or *recorded*.
`quotes/historical` is requested once for all four CMC ids and split per asset.

## Proof of real API calls

- `data/recorded/cmc-x402-402-quotes.json`: decoded live `PAYMENT-REQUIRED` from CMC x402 (7 options, v2).
- `data/recorded/snapshots/*.json`: live CMC responses for all five payment tokens, recorded 2026-12-04 00:48–00:53 UTC.
- Reproduce the 402: `curl -si 'https://pro-api.coinmarketcap.com/x402/v3/cryptocurrency/quotes/latest?symbol=BTC' | grep -i payment-required`

## Quick start

```bash
npm install
npm test                          # unit tests (recorded CMC data, no network)
npm run preflight -- --no-live    # score CMC's recorded 402 menu
npm run preflight -- --fetch 'https://pro-api.coinmarketcap.com/x402/v3/cryptocurrency/quotes/latest?symbol=BTC'
npm run pay -- -o receipts/dry-run.json   # dry run: preflight + preview signature + on-chain simulation
npm run dev                       # dashboard at http://localhost:3000
```

Real payment (CLI only, never in the web app): put `RIFYUH_PAYER_PRIVATE_KEY=0x…` in `.secrets/payer.env`
(gitignored), check `npm run wallet`, then `npm run pay -- --execute -o receipts/live.json`.

### CLI

| Command | What it does |
|---------|--------------|
| `rifyuh preflight [--challenge file\|base64\|recorded] [--fetch url] [--no-live] [--json] [--wick-band bps] [--max-per-call usd]` | score the menu and decide |
| `rifyuh pay [-u url] [-p k=v] [--execute] [-o file]` | dry run by default; `--execute` sends the signed payment |
| `rifyuh verify <receipt.json>` | check receipt hash, signature recovery, and the on-chain Transfer |
| `rifyuh wallet` | payer address and balances (never prints the key) |

### MCP server: `rifyuh`

| Tool | Description |
|------|-------------|
| `preflight_payment` | challenge (base64/JSON) or URL → decision, ranking, scores, rejections, policy, data sources |
| `simulate_payment` | live 402 → preflight → preview EIP-3009 signature → read-only on-chain simulation |
| `verify_receipt` | check a receipt's hash and that its signature recovers to the payer |

Remote (Streamable HTTP): `POST /api/mcp`. Local stdio: `npm run mcp`. The MCP server and web app are read-only:
they never load a private key and never send a payment.

## Safety design

- **Pinned receiver**: any option paying somewhere other than CMC's receiver is rejected.
- **Spending caps**: per call (default $0.05) and rolling 24h (default $1), enforced before signing.
- **Replay guard**: every authorization gets a fresh 32-byte nonce; a nonce is signed once, and the nonce is checked unused on-chain.
- **Pre-sign simulation**: on-chain EIP-712 domain vs the menu's domain, payer balance, nonce state, and an `eth_call`
  of `transferWithAuthorization` with the signature.
- **No keys client-side**: the web app and remote MCP have no key; keys are read only by the local CLI from `.secrets/`.
- **Spot band**: an asset trading outside the ±50 bps band *right now* is rejected even if its 7d history looks calm.
- **Permit2**: CMC labels Permit2 options `permit2-exact`; some SDKs treat any label other than `permit2` as EIP-3009.
  Rifyuh normalises the label and scores Permit2 lower because it needs a prior on-chain approval.

## API friction notes

- The keyless `/public-api` returns **429 / error 1022** after bursts of anonymous calls; Rifyuh caches and ships recordings.
  Setting `CMC_API_KEY` switches live calls to the Pro API, which removed the 429s on the Vercel deployment.
- `/v2/cryptocurrency/ohlcv/historical` is not available on keyless access (403 / error 1005), and the current Pro plan
  does not support it either (error 1006). K-line candles and quotes/historical cover the peg instead.
- The Pro plan (checked with `/v1/key/info`): 15,000 credits/month, 50 requests/minute. A full preflight uses about
  21 Pro requests, cached for 10 minutes.
- `/v1/dex/holders/count` needs `tokenAddress` (not `address`), otherwise 400 / error 4002.
- CMC's security/detail returned no scan for Binance-Peg USDC on BSC (`exist: false`).
- The 402 menu omits token decimals; Rifyuh uses on-chain decimals (CMC dex/token `dec` agrees).
- Keyless `quotes/historical` sometimes returned only ~10 recent hourly points even with a 7-day window.
  Rifyuh checks how much time the live series covers and uses the 7-day recording when it is shorter.
- CMC's overall `securityLevel` can disagree with its own findings (U is labelled "safe" while its scan lists
  blacklist, pausable, mintable and upgradeable). Rifyuh scores the individual findings.

## Project layout

```
src/core/      challenge parser, CMC data, metrics, scoring, ledger, EIP-3009, receipts, payment flow
src/cli/       rifyuh CLI
src/mcp/       MCP server (stdio + Streamable HTTP)
src/app/       Next.js dashboard + API routes (/api/preflight, /api/series, /api/simulate, /api/mcp)
data/recorded/ real CMC 402 menu and CMC data snapshots
tests/         vitest
```

## Receipts

- **Second live payment ($0.01 to CMC x402, Base USDC via EIP-3009), 2026-12-04 16:54 WAT (15:54 UTC):**
  [BaseScan tx 0xc5959ae016247649c50014a57aaf44de18bee606459606066823ac72cfca0d80](https://basescan.org/tx/0xc5959ae016247649c50014a57aaf44de18bee606459606066823ac72cfca0d80)
  (Base block 66,046,543, status success). Receipt: `docs/live-receipt-2.json`. Receipt hash
  `0x073dcf0815d0186046743d43d8f329503a9c47559514084cf6665c0ede82479e`. `npm run verify` result:
  receipt hash valid ✓, signature recovers to the payer ✓, on-chain tx success with a matching Transfer
  of 0.01 USDC from `0xc355…7C1a` to CMC's receiver `0x3C5f…3eeA` ✓. This run scored on **live Pro API**
  data (82.8/100). On BaseScan, the transaction *From* address is the x402 facilitator (relayer) that
  submitted the gasless EIP-3009 authorization, not the payer.

- **First live payment ($0.01 to CMC x402, Base USDC via EIP-3009), 2026-12-04 16:17 WAT (15:17 UTC):**
  [BaseScan tx 0xc902b82167a686be972eac8fa57b5236b905820f15769f26be54479b5fc7740e](https://basescan.org/tx/0xc902b82167a686be972eac8fa57b5236b905820f15769f26be54479b5fc7740e)
  (Base block 66,035,487, status success). CMC returned HTTP 200 with `payment-response` settlement
  `success: true`. Receipt: `docs/live-receipt.json` (also shown on the [live dashboard](https://rifyuh.vercel.app/#receipts)).
  Receipt hash `0xa96a80b238233de325d9bb49d8434f3ed7c0b11bf56a542cfc254f0c89bb0a02`. `npm run verify` result:
  receipt hash valid ✓, signature recovers to the payer ✓, on-chain tx success with a matching Transfer event
  (0.01 USDC from `0xc355…7C1a` to CMC's receiver `0x3C5f…3eeA`) ✓. The payer balance went from 0.206566 to
  0.196566 USDC; the payer holds no ETH because EIP-3009 settlement is gasless (CMC's relayer pays gas).
  Note: the CLI payment run used the bundled CMC recordings for scoring (the Pro key is only configured on
  Vercel); the choice was the same as the live dashboard's, Base USDC via EIP-3009 at 83/100.

- `docs/dry-run-receipt.json`: a dry run against CMC's live x402 with the throwaway payer
  `0xc355A47bf686BA1C5999bC8059e90E6079537C1a`. It contains the EIP-3009 typed data, a signature that recovers to the payer,
  the on-chain simulation (domain matches; balance 0, recorded before funding) and the receipt hash.
  Verify with `npm run verify -- docs/dry-run-receipt.json`.

## License

MIT
