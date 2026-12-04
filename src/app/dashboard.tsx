"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { formatScore } from "@/core/score";

type Reason = { rule: string; kind: string; points?: number; message: string };
type Component = { id: string; label: string; points: number; max: number; detail: string };
type Metrics = {
  spot: number | null; dexLow7d: number | null; dexHigh7d: number | null; dexWorstWickBps: number | null; dexWorstWickAt: string | null;
  quoteWorstDevBps: number | null; liquidityUsd: number | null; holders: number | null; securityHits: string[]; securityLevel: string | null;
};
type Option = {
  index: number; chainName: string; symbol: string; assetId: string | null; assetName: string; method: string; methodLabel: string | null;
  nominalUsd: number | null; verdict: "eligible" | "rejected"; score: number; components: Component[]; reasons: Reason[]; metrics: Metrics | null;
};
type Preflight = {
  rifyuh?: { version: string; generatedAt: string };
  resource: { url: string | null };
  policy: { maxUsdPerCall: number; maxUsdPerDay: number; dexWickBandBps: number; quoteDeviationMaxBps: number; minLiquidityUsd: number };
  decision: { status: "pay" | "refuse"; optionIndex: number | null; headline: string; why: string[] };
  options: Option[];
  ranking: number[];
  dataSources: { assetId: string; live: string[]; recorded: string[]; missing: string[]; recordedAt: string | null; via?: { pro: string[]; keyless: string[] } }[];
  cmcAccess?: { keyConfigured: boolean; pro: number; keyless: number; recorded: number };
};
type Series = { assetId: string; label: string; candles: { t: number; low: number; high: number }[]; quotes: { t: number; p: number }[]; live: string[]; via?: { pro: string[]; keyless: string[] } };
type Receipt = {
  mode: string; createdAt: string; payment: Record<string, string | number | null>;
  signature: { value: string; recoveredSigner: string | null; matchesPayer: boolean | null; simulatedPreview: boolean };
  simulation: { ok: boolean; checks: { id: string; ok: boolean | null; detail: string }[] } | null;
  settlement: { status: string; txHash: string | null; explorerUrl: string | null; httpStatus: number | null };
  receiptHash: string;
};

const COLORS: Record<string, string> = { BASE_USDC: "#5ee0b5", BSC_USDC: "#7aa2ff", BSC_USDT: "#f5b942", BSC_USD1: "#c792ea", BSC_U: "#ff6b6b" };
const shortChain = (c: string) => (c === "BNB Smart Chain" ? "BNB Chain" : c);
const short = (s: string | null | undefined, n = 6) => (s ? (s.length > 2 * n + 2 ? `${s.slice(0, n + 2)}…${s.slice(-n)}` : s) : "—");
const usd = (x: number | null | undefined, d = 4) => (x === null || x === undefined ? "—" : `$${x.toFixed(d)}`);
const millions = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `$${(x / 1e6).toFixed(1)}M`);

function cmcModeLabel(a?: Preflight["cmcAccess"]): string {
  if (!a) return "CMC data";
  const live = a.pro + a.keyless;
  if (live > 0 && a.recorded === 0) {
    if (a.pro > 0 && a.keyless === 0) return "live, CoinMarketCap Pro API";
    if (a.keyless > 0 && a.pro === 0) return "live, keyless public-api";
    return "live, Pro API and keyless public-api";
  }
  if (live === 0 && a.recorded > 0) return "recorded CMC snapshots";
  if (live > 0 && a.recorded > 0) return `mixed: ${live} live + ${a.recorded} recorded`;
  return "no CMC data";
}

/** e.g. 2026-12-04 16:54 UTC (17:54 WAT) */
function scoredAt(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const utc = d.toISOString().slice(0, 16).replace("T", " ");
  const wat = new Date(d.getTime() + 3_600_000).toISOString().slice(11, 16);
  return `${utc} UTC (${wat} WAT)`;
}

function PegChart({ series, band }: { series: Series[]; band: number }) {
  const W = 1100, H = 240, padL = 52, padR = 12, padT = 12, padB = 26;
  const all = series.flatMap((s) => s.candles.flatMap((c) => [c.low, c.high])).filter((v) => Number.isFinite(v));
  if (!all.length) return <div className="reasons">No candle data.</div>;
  // Fixed display window so one deep wick (USD1 $0.9335) doesn't flatten every other line; out-of-window points are marked.
  const lo = 0.975;
  const hi = 1.022;
  const ts = series.flatMap((s) => s.candles.map((c) => c.t));
  const t0 = Math.min(...ts), t1 = Math.max(...ts);
  const x = (t: number) => padL + ((t - t0) / Math.max(1, t1 - t0)) * (W - padL - padR);
  const y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
  const yTicks = [0.98, 1 - band / 1e4, 1, 1 + band / 1e4, 1.02].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b);
  const yc = (v: number) => y(Math.max(lo, Math.min(hi, v)));
  const days: number[] = [];
  for (let t = Math.ceil(t0 / 864e5) * 864e5; t <= t1; t += 864e5) days.push(t);
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="7-day DEX hourly wick ranges per stablecoin">
      <rect x={padL} y={y(1 + band / 1e4)} width={W - padL - padR} height={y(1 - band / 1e4) - y(1 + band / 1e4)} fill="rgba(94,224,181,0.08)" />
      {yTicks.map((v) => (
        <g key={v}>
          <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="#20263a" strokeDasharray={v === 1 ? "" : "3 4"} />
          <text x={padL - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#8b94ab">${v.toFixed(3)}</text>
        </g>
      ))}
      {days.map((t) => (
        <text key={t} x={x(t)} y={H - 8} textAnchor="middle" fontSize="11" fill="#8b94ab">{new Date(t).toISOString().slice(5, 10)}</text>
      ))}
      {series.map((s) => (
        <g key={s.assetId} stroke={COLORS[s.assetId] ?? "#fff"} strokeWidth={1.6} opacity={0.85}>
          {s.candles.map((c, i) => (
            <g key={i}>
              <line x1={x(c.t)} x2={x(c.t)} y1={yc(c.high)} y2={yc(c.low)} />
              {c.low < lo && <text x={x(c.t)} y={H - padB - 4} textAnchor="middle" fontSize="10" fill={COLORS[s.assetId]} stroke="none">▼ ${c.low.toFixed(4)}</text>}
            </g>
          ))}
        </g>
      ))}
    </svg>
  );
}

export default function Dashboard() {
  const [pf, setPf] = useState<Preflight | null>(null);
  const [series, setSeries] = useState<Series[]>([]);
  const [wick, setWick] = useState(50);
  const [cap, setCap] = useState(0.05);
  const [live, setLive] = useState(true);
  const [loading, setLoading] = useState(false);
  const [sim, setSim] = useState<{ receipt: Receipt; notes: string[] } | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const [realReceipts, setRealReceipts] = useState<{ receipt: Receipt; preflight?: Preflight; file?: string }[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = `live=${live ? 1 : 0}&wick=${wick}&cap=${cap}`;
      const [a, b] = await Promise.all([fetch(`/api/preflight?${q}`).then((r) => r.json()), fetch(`/api/series?live=${live ? 1 : 0}`).then((r) => r.json())]);
      setPf(a);
      setSeries(b.assets ?? []);
    } finally {
      setLoading(false);
    }
  }, [live, wick, cap]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  useEffect(() => {
    fetch("/receipts.json").then((r) => (r.ok ? r.json() : [])).then((d) => setRealReceipts(Array.isArray(d) ? d : [])).catch(() => {});
  }, []);

  const runSim = async () => {
    setSimLoading(true);
    try {
      setSim(await fetch("/api/simulate").then((r) => r.json()));
    } finally {
      setSimLoading(false);
    }
  };

  const ranked = useMemo(() => (pf ? pf.ranking.map((i) => pf.options[i]) : []), [pf]);
  const liveCount = pf ? pf.dataSources.reduce((a, d) => a + d.live.length, 0) : 0;
  const recCount = pf ? pf.dataSources.reduce((a, d) => a + d.recorded.length, 0) : 0;
  const chosen = pf && pf.decision.optionIndex !== null ? pf.options[pf.decision.optionIndex] : null;

  return (
    <div className="wrap">
      <nav className="nav">
        <div className="brand"><div className="logo">R</div> Rifyuh</div>
        <div className="links">
          <a href="#menu">Payment menu</a>
          <a href="#scores">Scores</a>
          <a href="#peg">Peg history</a>
          <a href="#receipts">Receipts</a>
          <a href="https://github.com/webski101/rifyuh" target="_blank" rel="noreferrer">GitHub</a>
        </div>
      </nav>

      <div className="hero">
        <div>
          <div className="kicker">x402 payment preflight for AI agents · powered by CoinMarketCap data</div>
          <h1>Before your agent pays, Rifyuh checks which dollar is safe to pay in.</h1>
          <p className="lead">
            CoinMarketCap&apos;s x402 endpoints answer <code>402 Payment Required</code> with a menu: Base USDC, plus BSC U, USD1, USDT and USDC. Agents
            usually grab the first option. Rifyuh reads the whole menu, scores every stablecoin with CoinMarketCap&apos;s own DEX, security, holder and
            quote data, applies hard safety rules and spending caps, simulates the signature, and only then lets the agent sign.
          </p>
          <div className="controls">
            <label><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> use live CMC data (falls back to recordings)</label>
            <label>DEX wick band ± <input type="range" min={10} max={800} step={5} value={wick} onChange={(e) => setWick(Number(e.target.value))} /> {wick} bps</label>
            <label>per-call cap $ <input type="range" min={0.005} max={0.1} step={0.005} value={cap} onChange={(e) => setCap(Number(e.target.value))} /> {cap.toFixed(3)}</label>
            {loading && <span className="pill">refreshing…</span>}
          </div>
        </div>
        <div className={`card decision ${pf?.decision.status === "refuse" ? "refuse" : ""}`}>
          <div className="kicker">Decision</div>
          <div className="headline">{pf ? pf.decision.headline : "Loading CoinMarketCap data…"}</div>
          {chosen && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
              <span className="pill good">score {formatScore(chosen.score)}/100</span>
              <span className="pill">{chosen.methodLabel ?? chosen.method}</span>
              <span className="pill">${chosen.nominalUsd?.toFixed(2)} per call</span>
            </div>
          )}
          <ul className="why">{pf?.decision.why.map((w, i) => <li key={i}>{w}</li>)}</ul>
          <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
            <span className={`pill ${liveCount ? "live" : ""}`}>{liveCount} live CMC responses{pf?.cmcAccess && liveCount ? ` (${pf.cmcAccess.pro} via Pro API key, ${pf.cmcAccess.keyless} keyless)` : ""}</span>
            <span className="pill">{recCount} recorded CMC responses</span>
            {pf && (
              <span className={`pill ${liveCount ? "live" : ""}`}>
                scores from {cmcModeLabel(pf.cmcAccess)}{scoredAt(pf.rifyuh?.generatedAt) ? ` · as of ${scoredAt(pf.rifyuh?.generatedAt)}` : ""}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="section" id="menu">
        <h2>1 · The 402 payment menu</h2>
        <p className="sub">Decoded from the <code>PAYMENT-REQUIRED</code> header of <code>{pf?.resource.url ?? "CMC x402"}</code>. Rifyuh checks scheme, pinned receiver, asset registry and EIP-712 domain on every option.</p>
        <div className="menu">
          {pf?.options.map((o) => (
            <div key={o.index} className={`opt ${o.verdict === "eligible" ? "good" : "bad"}`}>
              <div className="kicker">option #{o.index}</div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>{o.symbol}<span style={{ display: "block", color: "var(--muted)", fontWeight: 400, fontSize: 12.5, marginTop: 2 }}>{shortChain(o.chainName)}</span></div>
              <div className="reasons">{o.methodLabel ?? o.method} · ${o.nominalUsd?.toFixed(2)}</div>
              <div style={{ marginTop: 6 }}><span className={`pill ${o.verdict === "eligible" ? "good" : "bad"}`}>{o.verdict}</span></div>
            </div>
          ))}
        </div>
      </div>

      <div className="section" id="scores">
        <h2>2 · Safety scores from CoinMarketCap data</h2>
        <p className="sub">
          Score = peg stability (0–60: DEX 7d wicks, CMC hourly quotes, spot) + liquidity (0–15) + contract risk (0–15) + payment rails (0–10).
          Hard rules reject an option regardless of score: unsupported scheme, unpinned receiver, unknown asset, over the per-call cap, DEX wick outside ±{pf?.policy.dexWickBandBps ?? wick} bps, spot outside the band right now,
          CMC hourly deviation above {pf?.policy.quoteDeviationMaxBps ?? 50} bps, liquidity below {millions(pf?.policy.minLiquidityUsd ?? 5e6)}, red security findings.
          Scores are shown to one decimal. This snapshot is <strong>{cmcModeLabel(pf?.cmcAccess)}</strong>{scoredAt(pf?.rifyuh?.generatedAt) ? ` as of ${scoredAt(pf?.rifyuh?.generatedAt)}` : ""}.
          Live spot, liquidity and 7-day wicks move, so a CLI run a few minutes apart can differ by a few tenths (for example 82.5 vs 82.8).
          Uncheck “use live CMC data” here, or pass <code>--no-live</code> to the CLI, to compare the same bundled recording.
        </p>
        <div className="table-card">
          <table className="scores-table">
            <colgroup>
              <col style={{ width: 30 }} /><col style={{ width: 112 }} /><col style={{ width: 92 }} /><col style={{ width: 64 }} /><col style={{ width: 84 }} />
              <col style={{ width: 142 }} /><col style={{ width: 72 }} /><col style={{ width: 76 }} /><col style={{ width: 84 }} /><col style={{ width: 76 }} /><col style={{ width: 170 }} /><col />
            </colgroup>
            <thead>
              <tr><th>#</th><th>Asset</th><th>Method</th><th>Score</th><th></th><th>DEX 7d range</th><th>Worst wick</th><th>CMC quotes</th><th>Liquidity</th><th>Holders</th><th>Security (CMC)</th><th>Verdict</th></tr>
            </thead>
            <tbody>
              {ranked.map((o) => {
                const m = o.metrics;
                const hard = o.reasons.filter((r) => r.kind === "hard_reject");
                return (
                  <tr key={o.index} className={o === chosen ? "chosen" : o.verdict === "rejected" ? "rejected" : ""}>
                    <td>{o.index}</td>
                    <td><b>{o.symbol}</b><div className="reasons">{shortChain(o.chainName)}</div></td>
                    <td className="mono method-cell">
                      {o.method}
                      {o.methodLabel && o.methodLabel !== o.method && (
                        <div className="reasons" style={{ fontSize: 10.5 }}>
                          labelled
                          <br />
                          “{o.methodLabel}”
                        </div>
                      )}
                    </td>
                    <td className="score nowrap">{formatScore(o.score)}</td>
                    <td><div className={`bar ${o.verdict === "rejected" ? "bad" : ""}`}><span style={{ width: `${Math.max(0, Math.min(100, o.score))}%` }} /></div></td>
                    <td className="mono nowrap" style={{ fontSize: 12 }}>{usd(m?.dexLow7d)} – {usd(m?.dexHigh7d)}</td>
                    <td className="nowrap">{m?.dexWorstWickBps !== null && m?.dexWorstWickBps !== undefined ? `${Math.round(m.dexWorstWickBps)} bps` : "—"}</td>
                    <td className="nowrap">{m?.quoteWorstDevBps !== null && m?.quoteWorstDevBps !== undefined ? `${Math.round(m.quoteWorstDevBps)} bps` : "—"}</td>
                    <td className="nowrap">{millions(m?.liquidityUsd)}</td>
                    <td className="nowrap">{m?.holders ? `${(m.holders / 1e6).toFixed(2)}M` : "—"}</td>
                    <td className="reasons">{m ? (m.securityHits.length ? m.securityHits.join("; ") : m.securityLevel === "unknown" ? "no CMC scan" : "none") : "—"}</td>
                    <td>
                      <span className={`pill ${o.verdict === "eligible" ? "good" : "bad"}`}>{o === chosen ? "✓ chosen" : o.verdict}</span>
                      {hard.length > 0 && <div className="reasons" style={{ marginTop: 4 }}>{hard.map((r, i) => <div key={i} className="hard">{r.message}</div>)}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {chosen && (
          <div className="card" style={{ marginTop: 14 }}>
            <h3>Score breakdown · {chosen.symbol} on {chosen.chainName}</h3>
            <table>
              <tbody>
                {chosen.components.map((c) => (
                  <tr key={c.id}>
                    <td style={{ width: 200 }}>{c.label}</td>
                    <td style={{ width: 80 }} className="score">{formatScore(c.points)}/{c.max}</td>
                    <td className="reasons">{c.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="section" id="peg">
        <h2>3 · Seven days of DEX wicks</h2>
        <p className="sub">Hourly high–low from CoinMarketCap <code>/v1/k-line/candles</code> for each payment token on its own chain. The shaded band is the policy&apos;s ±{wick} bps.</p>
        <div className="card">
          <PegChart series={series} band={wick} />
          <div className="legend">{series.map((s) => <span key={s.assetId}><i style={{ background: COLORS[s.assetId] }} />{s.label}{s.live.includes("/v1/k-line/candles") ? ` (live${s.via?.pro.includes("/v1/k-line/candles") ? ", Pro API" : ""})` : " (recorded)"}</span>)}</div>
        </div>
      </div>

      <div className="section">
        <h2>4 · How Rifyuh decides</h2>
        <div className="steps">
          {[
            ["402 menu", "Decode PAYMENT-REQUIRED: asset, chain, amount, payTo, method"],
            ["Verify menu", "Pin CMC receiver, known stablecoin registry, EIP-712 domain"],
            ["CMC data", "dex/token, security/detail, holders/count, k-line candles, quotes/historical"],
            ["Score + rules", "Deterministic score; hard rejects; per-call and daily caps"],
            ["Simulate", "Build EIP-3009 authorization, recover signer, on-chain domain, balance, nonce, eth_call"],
            ["Pay + receipt", "Sign, resend with PAYMENT-SIGNATURE, store tamper-evident receipt with tx hash"],
          ].map(([t, d], i) => (
            <div className="step" key={t}><b>{i + 1}. {t}</b><span>{d}</span></div>
          ))}
        </div>
      </div>

      <div className="section" id="receipts">
        <h2>5 · Simulation and receipts</h2>
        <p className="sub">The public demo never holds a key. “Run live dry-run” fetches CMC&apos;s live 402, runs preflight, signs a preview with a throwaway test key and simulates it on Base.</p>
        <div className="grid two">
          <div className="card">
            <h3>Live dry-run <button className="secondary" onClick={runSim} disabled={simLoading} style={{ marginLeft: 8 }}>{simLoading ? "running…" : "Run live dry-run"}</button></h3>
            {sim ? <ReceiptView r={sim.receipt} notes={sim.notes} /> : <div className="reasons">Not run yet.</div>}
          </div>
          <div className="card">
            <h3>Real settled payments</h3>
            {realReceipts.length ? realReceipts.map((x, i) => (
              <div key={x.receipt.settlement.txHash ?? i} style={{ marginTop: i ? 18 : 0, paddingTop: i ? 18 : 0, borderTop: i ? "1px solid var(--line, rgba(255,255,255,0.08))" : undefined }}>
                <ReceiptView r={x.receipt} verified docPath={x.file} />
              </div>
            )) : (
              <div className="reasons">No settled payment recorded yet. A real $0.01 CMC x402 payment will be added here with its on-chain tx hash once the throwaway payer is funded.</div>
            )}
          </div>
        </div>
      </div>

      <div className="section">
        <h2>6 · Use it from an agent (MCP)</h2>
        <div className="card">
          <p className="reasons">Remote MCP server (Streamable HTTP): <code>POST /api/mcp</code> · tools: <code>preflight_payment</code>, <code>simulate_payment</code>, <code>verify_receipt</code>. Local stdio: <code>npx tsx src/mcp/stdio.ts</code>.</p>
          <pre>{`curl -s -X POST ${typeof window !== "undefined" ? window.location.origin : "https://rifyuh.vercel.app"}/api/mcp \\
  -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"preflight_payment","arguments":{}}}'`}</pre>
        </div>
      </div>

      <div className="footer">
        Rifyuh · built for the CoinMarketCap “Build with CMC” API Hackathon · data from the CoinMarketCap Pro API (keyless public-api and bundled recordings as fallbacks) · policy is configurable and deterministic; Rifyuh is not investment advice.
      </div>
    </div>
  );
}

function ReceiptView({ r, notes, verified, docPath }: { r: Receipt; notes?: string[]; verified?: boolean; docPath?: string }) {
  const p = r.payment;
  const doc = docPath ?? "docs/live-receipt.json";
  const githubDoc = `https://github.com/webski101/rifyuh/blob/main/${doc}`;
  return (
    <div>
      <dl className="kv">
        <dt>Mode</dt><dd><span className={`pill ${r.mode === "live" ? "live" : ""}`}>{r.mode}</span></dd>
        <dt>Created</dt><dd>{r.createdAt}</dd>
        <dt>Pay in</dt><dd>{String(p.symbol)} on {String(p.chainName)} via {String(p.method)} · {p.amountUsd !== null ? `$${Number(p.amountUsd).toFixed(2)}` : ""}</dd>
        <dt>Payer</dt><dd className="mono">{short(String(p.payer), 8)}</dd>
        <dt>Pay to (CMC)</dt><dd className="mono">{short(String(p.payTo), 8)}</dd>
        <dt>Nonce</dt><dd className="mono">{short(String(p.nonce), 8)}</dd>
        <dt>Signature recovers</dt><dd>{r.signature.matchesPayer === null ? "—" : r.signature.matchesPayer ? "✓ to payer" : "✗ mismatch"}{r.signature.simulatedPreview ? " (preview key)" : ""}</dd>
        <dt>Settlement</dt><dd>
          {r.settlement.status}
          {r.settlement.txHash && <> · <a href={r.settlement.explorerUrl ?? "#"} target="_blank" rel="noreferrer" className="mono">{r.settlement.txHash}</a> (BaseScan)</>}
        </dd>
        {verified && (
          <>
            <dt>Verification</dt>
            <dd>
              <span className="pill live">✓ receipt hash valid</span> · <span className="pill live">✓ signature recovers to payer</span> · <span className="pill live">✓ on-chain Transfer of $0.01 USDC to CMC&apos;s receiver</span>
              <div className="reasons">Checked with <code>npm run verify -- {doc}</code>. <a href={githubDoc} target="_blank" rel="noreferrer">Full receipt JSON ↗</a></div>
            </dd>
          </>
        )}
        {r.settlement.txHash && (
          <>
            <dt>BaseScan &apos;From&apos;</dt>
            <dd className="reasons">
              The transaction&apos;s <em>From</em> address on BaseScan is the x402 facilitator (relayer) that submitted the gasless EIP-3009 authorization, not the payer.
              The USDC Transfer is from the payer {short(String(p.payer), 6)} to CMC&apos;s receiver {short(String(p.payTo), 6)}.
            </dd>
          </>
        )}
        <dt>Receipt hash</dt><dd className="mono">{short(r.receiptHash, 10)}</dd>
      </dl>
      {r.simulation && (
        <div style={{ marginTop: 10 }}>
          <div className="kicker">On-chain simulation</div>
          <ul className="why" style={{ marginTop: 6 }}>
            {r.simulation.checks.map((c) => <li key={c.id}>{c.ok === true ? "✓" : c.ok === false ? "✗" : "·"} {c.detail}</li>)}
          </ul>
        </div>
      )}
      {notes?.length ? <div className="reasons" style={{ marginTop: 8 }}>{notes.join(" ")}</div> : null}
    </div>
  );
}
