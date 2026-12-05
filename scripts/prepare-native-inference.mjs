// Asset preparation only: verify pinned bytes, then place models outside WebView.
import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { nativeTranslationFiles } from "./native-translation-files.mjs";

const source = new URL("../public/local-models/", import.meta.url);
const target = new URL(
  "../android/app/src/main/assets/inference/",
  import.meta.url,
);
const manifest = JSON.parse(
  await readFile(new URL("./local-models.json", import.meta.url), "utf8"),
);
const nativeFiles = nativeTranslationFiles(manifest);
await rm(target, { recursive: true, force: true });
const modelSizes = {};
for (const file of nativeFiles) {
  const input = new URL(file.name, source);
  const bytes = await readFile(input);
  const actual = file.sha256
    ? createHash("sha256").update(bytes).digest("hex")
    : createHash("sha1")
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest("hex");
  if (
    bytes.length !== file.size ||
    actual !== (file.sha256 || file.gitBlobSha1)
  ) {
    throw new Error(`Native inference asset checksum mismatch: ${file.name}`);
  }
  const isModel = file.name.endsWith(".onnx");
  // AAPT2 expands a .gz asset and strips its suffix before adding it to the APK.
  const output = new URL(isModel ? `${file.name}.gzip` : file.name, target);
  await mkdir(dirname(fileURLToPath(output)), { recursive: true });
  await writeFile(output, isModel ? gzipSync(bytes) : bytes);
  if (isModel) {
    modelSizes[file.name] = file.size;
  }
}
await writeFile(
  new URL("LICENSES.txt", target),
  "OPUS-MT ONNX models: Apache-2.0.\nSources and immutable revisions are recorded in scripts/local-models.json.\n",
);
await writeFile(new URL("manifest.json", target), JSON.stringify(modelSizes));
console.info(
  "Verified native OPUS translation assets and compressed ONNX weights",
);
