import { ASSETS, type AssetId, type AssetInfo } from "./assets";
import { CMC_PLATFORM } from "./chains";
import { readRecorded, type RecordedEntry } from "./recorded";

export const CMC_PUBLIC_API = "https://pro-api.coinmarketcap.com/public-api";
export const CMC_PRO_API = "https://pro-api.coinmarketcap.com";

/** Server-side only. Never sent to the browser. */
export function cmcApiKey(): string | null {
  const k = process.env.CMC_API_KEY;
  return k && k.trim() ? k.trim() : null;
}

export type AccessMode = "pro" | "keyless";

export interface AssetSnapshot {
  assetId: AssetId;
  /** spot price from /v1/dex/token */
  price: number | null;
  liquidityUsd: number | null;
  riskLevel: string | null;
  volume24h: number | null;
  txs24h: number | null;
  decimals: number | null;
  low24h: number | null;
  high24h: number | null;
  holders: number | null;
  security: SecuritySummary | null;
  candles: { ts: number; high: number; low: number; close: number }[];
  hourly: { ts: number; price: number }[];
  /** where each piece came from */
  source: { live: string[]; recorded: string[]; missing: string[]; notes: string[]; via: { pro: string[]; keyless: string[] } };
  recordedAt: string | null;
}

export interface SecuritySummary {
  level: string | null;
  buyTax: string | null;
  sellTax: string | null;
  hits: string[];
  /** CMC has no security scan for this contract */
  unavailable?: boolean;
}

type FetchLike = typeof fetch;

export interface CmcOptions {
  /** try live CMC first (default true) */
  live?: boolean;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  /** in-memory cache TTL ms (default 10 min) */
  cacheTtlMs?: number;
}

const cache = new Map<string, { at: number; value: unknown }>();
/** once CMC answers 429 we stop calling it for a cooldown, and use recordings */
let rateLimitedUntil = 0;

export function cmcRateLimited(): boolean {
  return Date.now() < rateLimitedUntil;
}

const cooldown: Record<AccessMode, number> = { pro: 0, keyless: 0 };

function usable(res: Response, body: { status?: { error_code?: string | number } } | null): boolean {
  if (res.status === 429) return false;
  if (!res.ok) return false;
  const code = String(body?.status?.error_code ?? "0");
  // 1022 = anonymous limit, 1008/1009/1010/1011 = key/plan limits
  if (code !== "0") return false;
  return true;
}

/** One HTTP GET against a CMC base; null on any failure. Never logs the key. */
/** Seconds a CMC response may be reused. Slow-moving data is reused longer to save credits. */
export function revalidateFor(url: string): number {
  if (url.includes("/v1/dex/token")) return 30 * 60;
  return 3 * 60 * 60;
}

const inflight = new Map<string, Promise<unknown | null>>();

async function cmcFetch(base: string, path: string, params: Record<string, string>, mode: AccessMode, opts: CmcOptions): Promise<unknown | null> {
  const url = `${base}${path}?${new URLSearchParams(params)}`;
  const cacheKey = `${mode}:${url}`;
  const ttl = opts.cacheTtlMs ?? 10 * 60_000;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  if (Date.now() < cooldown[mode]) return null;
  const pending = inflight.get(cacheKey);
  if (pending) return pending;
  const p = cmcFetchOnce(url, cacheKey, mode, opts).finally(() => inflight.delete(cacheKey));
  inflight.set(cacheKey, p);
  return p;
}

async function cmcFetchOnce(url: string, cacheKey: string, mode: AccessMode, opts: CmcOptions): Promise<unknown | null> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (mode === "pro") {
    const key = cmcApiKey();
    if (!key) return null;
    headers["X-CMC_PRO_API_KEY"] = key;
  }
  const f = opts.fetchImpl ?? fetch;
  try {
    // On Vercel, Next's shared Data Cache dedupes CMC calls across function instances and slider
    // values, which keeps credit use bounded (see revalidateFor). Ignored outside Next.
    const init = { headers, signal: AbortSignal.timeout(opts.timeoutMs ?? 8000), next: { revalidate: revalidateFor(url) } } as RequestInit;
    const res = await f(url, init);
    const body = (await res.json().catch(() => null)) as { status?: { error_code?: string | number } } | null;
    if (!usable(res, body)) {
      if (res.status === 429 || String(body?.status?.error_code ?? "") === "1022") cooldown[mode] = Date.now() + 60_000;
      return null;
    }
    cache.set(cacheKey, { at: Date.now(), value: body });
    return body;
  } catch {
    return null;
  }
}

/**
 * Live CMC call: Pro API with CMC_API_KEY when configured (no anonymous rate limits), then the
 * keyless /public-api mirror. Returns which access mode answered.
 */
async function cmcGet(path: string, params: Record<string, string>, opts: CmcOptions): Promise<{ body: unknown; via: AccessMode } | null> {
  if (opts.live === false) return null;
  if (cmcApiKey()) {
    const pro = await cmcFetch(CMC_PRO_API, path, params, "pro", opts);
    if (pro) return { body: pro, via: "pro" };
  }
  const kl = await cmcFetch(CMC_PUBLIC_API, path, params, "keyless", opts);
  if (kl) return { body: kl, via: "keyless" };
  return null;
}

function pickData(body: unknown): unknown {
  if (body && typeof body === "object" && "data" in (body as Record<string, unknown>)) return (body as { data: unknown }).data;
  return null;
}

function num(x: unknown): number | null {
  if (x === null || x === undefined || x === "") return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

export function parseDexToken(body: unknown) {
  const d = pickData(body) as Record<string, unknown> | null;
  if (!d) return null;
  const st = (Array.isArray(d.sts) ? d.sts : []) as Record<string, unknown>[];
  const d24 = st.find((s) => s.tp === "24h") ?? {};
  return {
    price: num(d.p),
    liquidityUsd: num(d.liqUsd),
    riskLevel: typeof d.rl === "string" ? d.rl : null,
    volume24h: num(d24.vu),
    txs24h: num(d24.txs),
    decimals: num(d.dec),
    low24h: num(d.pl24h),
    high24h: num(d.ph24h),
  };
}

export function parseSecurity(body: unknown): SecuritySummary | null {
  let d = pickData(body) as Record<string, unknown> | Record<string, unknown>[] | null;
  if (Array.isArray(d)) d = d[0] ?? null;
  if (!d) return null;
  const dd = d as Record<string, unknown>;
  if (dd.exist === false) return { level: "unknown", buyTax: null, sellTax: null, hits: [], unavailable: true } as SecuritySummary;
  const hits: string[] = [];
  const walk = (items: unknown) => {
    if (!Array.isArray(items)) return;
    for (const it of items as Record<string, unknown>[]) {
      if (it && it.isHit === true && typeof it.code === "string") hits.push(it.code);
      if (it && Array.isArray(it.subs)) walk(it.subs);
    }
  };
  walk(dd.securityItems);
  const extra = (dd.extra ?? {}) as Record<string, unknown>;
  return {
    level: typeof dd.securityLevel === "string" ? dd.securityLevel : null,
    buyTax: typeof extra.buyTax === "string" ? extra.buyTax : null,
    sellTax: typeof extra.sellTax === "string" ? extra.sellTax : null,
    hits,
  };
}

export function parseHolders(body: unknown): number | null {
  const d = pickData(body);
  if (typeof d === "number") return d;
  if (typeof d === "string") return num(d);
  if (d && typeof d === "object") return num((d as Record<string, unknown>).count);
  return null;
}

export function parseCandles(body: unknown) {
  const d = pickData(body);
  if (!Array.isArray(d)) return [];
  return (d as unknown[][])
    .map((c) => ({ ts: Number(c[5]) > 1e12 ? Number(c[5]) : Number(c[5]) * 1000, high: Number(c[1]), low: Number(c[2]), close: Number(c[3]) }))
    .filter((c) => Number.isFinite(c.high) && Number.isFinite(c.low) && c.high > 0);
}

export function parseHistorical(body: unknown, id?: number) {
  let d = pickData(body) as Record<string, unknown> | null;
  // Batched pro responses are keyed by id: { data: { "3408": { quotes: [...] } } }
  if (d && id !== undefined && !(Array.isArray(d.quotes)) && d[String(id)] && typeof d[String(id)] === "object") {
    d = d[String(id)] as Record<string, unknown>;
  }
  const q = (d?.quotes ?? []) as Record<string, unknown>[];
  return q
    .map((x) => {
      const usd = (x.quote as Record<string, unknown>)?.USD as Record<string, unknown> | undefined;
      return { ts: Date.parse(String(x.timestamp)), price: Number(usd?.price) };
    })
    .filter((p) => Number.isFinite(p.price));
}

function recordedBody(rec: RecordedEntry | null): unknown | null {
  if (!rec) return null;
  const b = rec.body as { status?: { error_code?: string } } | null;
  if (b && b.status && String(b.status.error_code) !== "0") return null;
  return rec.body;
}

/**
 * Gather CMC data for one asset. Each piece is taken live from CMC's keyless public-api when
 * possible, else from a bundled recording of a real CMC response (flagged in `source`).
 */
export async function getAssetSnapshot(asset: AssetInfo, opts: CmcOptions = {}): Promise<AssetSnapshot> {
  const platform = CMC_PLATFORM[asset.chain];
  // Round to the hour so URLs are stable and cacheable (hourly candles/quotes don't change within the hour).
  const now = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const day = 86_400_000;
  const specs = {
    token: { path: "/v1/dex/token", params: { platform, address: asset.address }, rec: `dex-token-${asset.id}` },
    security: { path: "/v1/dex/security/detail", params: { platformName: platform, address: asset.address }, rec: `security-${asset.id}` },
    holders: { path: "/v1/dex/holders/count", params: { platform, tokenAddress: asset.address }, rec: `holders-${asset.id}` },
    candles: {
      path: "/v1/k-line/candles",
      params: { platform, address: asset.address, interval: "1h", to: String(now), limit: "168" },
      rec: `kline-${asset.id}`,
    },
  } as const;

  const source: AssetSnapshot["source"] = { live: [], recorded: [], missing: [], notes: [], via: { pro: [], keyless: [] } };
  const bodies: Record<string, unknown> = {};
  let recordedAt: string | null = null;
  await Promise.all(
    Object.entries(specs).map(async ([k, s]) => {
      const live = await cmcGet(s.path, s.params as Record<string, string>, opts);
      if (live) {
        bodies[k] = live.body;
        source.live.push(s.path);
        source.via[live.via].push(s.path);
        return;
      }
      const rec = readRecorded(s.rec);
      const rb = recordedBody(rec);
      if (rb) {
        bodies[k] = rb;
        source.recorded.push(s.path);
        if (rec && (!recordedAt || rec.recordedAt > recordedAt)) recordedAt = rec.recordedAt;
      } else source.missing.push(s.path);
    }),
  );

  // hourly quotes for the peg (7d) — keyed by CMC crypto id
  let hourly: { ts: number; price: number }[] = [];
  const hParams = {
    id: [...new Set(ASSETS.map((a) => a.cmcId))].sort((a, b) => a - b).join(","),
    time_start: new Date(now - 7 * day).toISOString(),
    time_end: new Date(now).toISOString(),
    interval: "1h",
  };
  const hLiveRes = await cmcGet("/v3/cryptocurrency/quotes/historical", hParams, opts);
  const hLive = hLiveRes?.body ?? null;
  const hRecAll = recordedBody(readRecorded(`quotes-historical-all`)) as Record<string, unknown> | null;
  let hRec: unknown = null;
  if (hRecAll && hRecAll.data && typeof hRecAll.data === "object") {
    const byId = (hRecAll.data as Record<string, unknown>)[String(asset.cmcId)];
    if (byId) hRec = { data: byId };
  }
  // Keyless access without a plan sometimes returns only ~10 recent hourly points even when a 7d
  // window is requested. Use live only if it covers most of the window; otherwise use the recording.
  const liveHourly = hLive ? parseHistorical(hLive, asset.cmcId) : [];
  const recHourly = hRec ? parseHistorical(hRec) : [];
  const spanH = (xs: { ts: number }[]) => (xs.length > 1 ? (Math.max(...xs.map((x) => x.ts)) - Math.min(...xs.map((x) => x.ts))) / 3_600_000 : 0);
  if (liveHourly.length && spanH(liveHourly) >= 6 * 24) {
    hourly = liveHourly;
    source.live.push("/v3/cryptocurrency/quotes/historical");
    if (hLiveRes) source.via[hLiveRes.via].push("/v3/cryptocurrency/quotes/historical");
  } else if (recHourly.length) {
    hourly = recHourly;
    source.recorded.push("/v3/cryptocurrency/quotes/historical");
    if (liveHourly.length) source.notes.push(`live quotes/historical covered only ${Math.round(spanH(liveHourly))}h; used 7d recording`);
  } else if (liveHourly.length) {
    hourly = liveHourly;
    source.live.push("/v3/cryptocurrency/quotes/historical");
    if (hLiveRes) source.via[hLiveRes.via].push("/v3/cryptocurrency/quotes/historical");
  } else source.missing.push("/v3/cryptocurrency/quotes/historical");

  const tok = bodies.token ? parseDexToken(bodies.token) : null;
  return {
    assetId: asset.id,
    price: tok?.price ?? null,
    liquidityUsd: tok?.liquidityUsd ?? null,
    riskLevel: tok?.riskLevel ?? null,
    volume24h: tok?.volume24h ?? null,
    txs24h: tok?.txs24h ?? null,
    decimals: tok?.decimals ?? null,
    low24h: tok?.low24h ?? null,
    high24h: tok?.high24h ?? null,
    holders: bodies.holders ? parseHolders(bodies.holders) : null,
    security: bodies.security ? parseSecurity(bodies.security) : null,
    candles: bodies.candles ? parseCandles(bodies.candles) : [],
    hourly,
    source,
    recordedAt,
  };
}

export async function getAllSnapshots(opts: CmcOptions = {}): Promise<AssetSnapshot[]> {
  return Promise.all(ASSETS.map((a) => getAssetSnapshot(a, opts)));
}
