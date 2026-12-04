import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
    return JSON.parse(fs.readFileSync(p, "utf8")) as RecordedEntry;
  } catch {
    return null;
  }
}

export function readRecordedRaw(rel: string): unknown | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir(), rel), "utf8"));
  } catch {
    return null;
  }
}
