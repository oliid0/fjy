import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
// Download pinned, verified model assets for the APK; no compilation happens here.
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const crc32c = (bytes) => {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      value = (value >>> 1) ^ (value & 1 ? 0x82f63b78 : 0);
    }
  }
  const result = Buffer.alloc(4);
  result.writeUInt32BE((value ^ 0xffffffff) >>> 0);
  return result.toString("base64");
};

export const verifyModel = (bytes, file) =>
  bytes.length === file.size &&
  (file.sha256
    ? createHash("sha256").update(bytes).digest("hex") === file.sha256
    : crc32c(bytes) === file.crc32c);

const downloadModel = async (url, file) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!response.ok) {
    throw new Error(`Model download failed: ${file.name} (${response.status})`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!verifyModel(bytes, file)) {
    throw new Error(`Model checksum mismatch: ${file.name}`);
  }
  return bytes;
};

export const fetchSpeechModels = async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const manifest = JSON.parse(
    await readFile(new URL("./speech-models.json", import.meta.url), "utf8"),
  );
  const speechAssets = path.join(root, "android/app/src/main/assets/speech");
  for (const [language, model] of Object.entries(manifest.models)) {
    const target = path.join(speechAssets, language);
    await mkdir(target, { recursive: true });
    let archive;
    for (const file of model.files) {
      const output = path.join(target, file.name);
      try {
        if (verifyModel(await readFile(output), file)) {
          continue;
        }
      } catch {
        /* Not downloaded yet. */
      }
      let bytes;
      if (file.archiveEntry) {
        archive ??= await downloadModel(model.archive.url, model.archive);
        bytes = execFileSync("tar", ["-xOjf", "-", file.archiveEntry], {
          input: archive,
          maxBuffer: file.size + 1024,
        });
      } else {
        bytes = await downloadModel(
          file.url || new URL(file.name, model.baseUrl),
          file,
        );
      }
      if (!verifyModel(bytes, file)) {
        throw new Error(`Model checksum mismatch: ${file.name}`);
      }
      await writeFile(`${output}.pending`, bytes);
      await rename(`${output}.pending`, output);
      console.info(`Verified ${file.name} (${bytes.length} bytes)`);
    }
  }
  const currentModels = Object.keys(manifest.models);
  for (const entry of await readdir(speechAssets)) {
    if (!currentModels.includes(entry)) {
      await rm(path.join(speechAssets, entry), {
        recursive: true,
        force: true,
      });
    }
  }
};

if (
  import.meta.url.startsWith("file:") &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await fetchSpeechModels();
}
