import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { RECORDED_BUNDLE_GZ } from "./recorded-bundle";

let bundled: Record<string, unknown> | null = null;
function bundledRecordings(): Record<string, unknown> {
  if (!bundled) {
    try {
      bundled = JSON.parse(gunzipSync(Buffer.from(RECORDED_BUNDLE_GZ, "base64")).toString("utf8"));
    } catch {
      bundled = {};
    }
  }
  return bundled!;
}

export interface RecordedEntry {
  url: string;
  status: number;
  recordedAt: string;
  body: unknown;
}

const here = path.dirname(fileURLToPath(import.meta.url));

function candidates(): string[] {
  const env = process.env.RIFYUH_DATA_DIR;
  return [
    ...(env ? [env] : []),
    path.resolve(process.cwd(), "data/recorded"),
    path.resolve(here, "../../data/recorded"),
    path.resolve(here, "../data/recorded"),
  ];
}

export function dataDir(): string {
  for (const c of candidates()) if (fs.existsSync(c)) return c;
  return candidates()[0];
}

/** Read a bundled recording: data/recorded/snapshots/<name>.json = {url,status,recordedAt,body} */
export function readRecorded(name: string): RecordedEntry | null {
  const p = path.join(dataDir(), "snapshots", `${name}.json`);
  try {
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf8")) as RecordedEntry;
  } catch {}
  return (bundledRecordings()[`snapshots/${name}.json`] as RecordedEntry | undefined) ?? null;
}

export function readRecordedRaw(rel: string): unknown | null {
  try {
    const p = path.join(dataDir(), rel);
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {}
  return bundledRecordings()[rel] ?? null;
}
