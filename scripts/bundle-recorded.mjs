// Regenerate src/core/recorded-bundle.ts from data/recorded so serverless builds include the recordings.
// Recordings are gzip+base64 encoded to keep the generated module small.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
const root = "data/recorded";
const files = {};
for (const p of fs.readdirSync(path.join(root, "snapshots")).sort()) files[`snapshots/${p}`] = JSON.parse(fs.readFileSync(path.join(root, "snapshots", p), "utf8"));
files["cmc-x402-402-quotes.json"] = JSON.parse(fs.readFileSync(path.join(root, "cmc-x402-402-quotes.json"), "utf8"));
const gz = zlib.gzipSync(Buffer.from(JSON.stringify(files)), { level: 9 }).toString("base64");
fs.writeFileSync(
  "src/core/recorded-bundle.ts",
  `// AUTO-GENERATED from data/recorded (scripts/bundle-recorded.mjs). Bundled so serverless deploys always have recordings.\nexport const RECORDED_BUNDLE_GZ = "${gz}";\n`,
);
console.log("bundled", Object.keys(files).length, "recordings");
