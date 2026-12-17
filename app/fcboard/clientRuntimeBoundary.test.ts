import { assertClientRuntimeBoundary } from "../../config/clientRuntimeBoundary";
import { assertNativeInferenceBoundary } from "../../config/nativeInferenceBoundary";

import type { OutputChunk } from "rollup";

const chunk = (
  name: string,
  imports: string[] = [],
  modules: string[] = [],
): Pick<
  OutputChunk,
  | "type"
  | "name"
  | "fileName"
  | "isEntry"
  | "imports"
  | "dynamicImports"
  | "modules"
> => ({
  type: "chunk",
  name,
  fileName: `${name}.js`,
  isEntry: name === "app",
  imports,
  dynamicImports: [],
  modules: Object.fromEntries(
    modules.map((id) => [
      id,
      {
        code: null,
        originalLength: 1,
        renderedLength: 1,
        removedExports: [],
        renderedExports: [],
      },
    ]),
  ),
});

it("keeps duplex speech out of the startup graph while allowing on-demand connections", () => {
  const speech = chunk("speech", [], ["/app/fcboard/duplexSpeech.ts"]);
  const bundle = { "app.js": chunk("app"), "speech.js": speech };
  expect(() => assertClientRuntimeBoundary(bundle)).not.toThrow();
  bundle["app.js"] = chunk("app", ["speech.js"]);
  expect(() => assertClientRuntimeBoundary(bundle)).toThrow(/Realtime speech/);
});

it.each(["@techstark/opencv-js", "@paddleocr/paddleocr-js", "onnxruntime-web"])(
  "rejects %s executing through a shared UI dependency",
  (packageName) => {
    expect(() =>
      assertClientRuntimeBoundary({
        "app.js": chunk("app", ["geometry.js"]),
        "geometry.js": chunk("geometry", ["ocr.js"]),
        "ocr.js": chunk("ocr", [], [`/node_modules/${packageName}/index.js`]),
      }),
    ).toThrow(/app\.js -> geometry\.js -> ocr\.js/);
  },
);

it("keeps inference available outside the initial static import closure", () => {
  expect(() =>
    assertClientRuntimeBoundary({
      "app.js": chunk("app", ["geometry.js"]),
      "geometry.js": chunk(
        "geometry",
        [],
        ["/node_modules/clipper-lib/index.js"],
      ),
      "ocr.js": chunk(
        "ocr",
        [],
        ["/node_modules/@techstark/opencv-js/index.js"],
      ),
      "model.wasm": { type: "asset" },
    }),
  ).not.toThrow();
});

it.each(["@cortex-js/compute-engine", "mathjs", "mathjax-full"])(
  "keeps %s off the startup import graph while allowing deferred math",
  (packageName) => {
    const math = chunk("math", [], [`/node_modules/${packageName}/index.js`]);
    expect(() =>
      assertClientRuntimeBoundary({
        "app.js": chunk("app", ["board.js"]),
        "board.js": chunk("board", ["math.js"]),
        "math.js": math,
      }),
    ).toThrow(/app\.js -> board\.js -> math\.js/);
    const appWithLazyMath = { ...chunk("app"), dynamicImports: ["math.js"] };
    expect(() =>
      assertClientRuntimeBoundary({
        "app.js": appWithLazyMath,
        "math.js": math,
      }),
    ).not.toThrow();
  },
);

it.each(["@firebase/firestore", "socket.io-client"])(
  "rejects removed cloud SDK %s even in a deferred app chunk",
  (name) => {
    expect(() =>
      assertClientRuntimeBoundary({
        "app.js": chunk("app"),
        "cloud.js": chunk("cloud", [], [`/node_modules/${name}/index.js`]),
      }),
    ).toThrow(/Obsolete cloud SDK/);
  },
);

it("handles shared import cycles without skipping a forbidden dependency", () => {
  expect(() =>
    assertClientRuntimeBoundary({
      "app.js": chunk("app", ["shared.js"]),
      "shared.js": chunk("shared", ["app.js", "ocr.js"]),
      "ocr.js": chunk("ocr", [], ["/node_modules/onnxruntime-web/index.js"]),
    }),
  ).toThrow(/Offline inference leaked/);
});

it("fails visibly when the app entry is missing", () => {
  expect(() => assertClientRuntimeBoundary({})).toThrow(/app entry is missing/);
});

it.each([
  "@paddleocr/paddleocr-js",
  "@huggingface/transformers",
  "onnxruntime-web",
])("Android rejects %s even in an unrelated lazy chunk", (name) => {
  expect(() =>
    assertNativeInferenceBoundary({
      "app.js": chunk("app"),
      "unused-lazy.js": chunk(
        "unused-lazy",
        [],
        [`/node_modules/${name}/index.js`],
      ),
    }),
  ).toThrow(/Android contains web inference/);
});
it("Android permits native bridges, geometry and plotting without any web model runtime", () => {
  expect(() =>
    assertNativeInferenceBoundary({
      "app.js": chunk(
        "app",
        [],
        [
          "/app/fcboard/nativeInference.ts",
          "/node_modules/clipper-lib/index.js",
          "/node_modules/vega/index.js",
        ],
      ),
    }),
  ).not.toThrow();
});

it.each([
  "assets/ort-wasm-simd-threaded.wasm",
  "assets/localInference.worker-123.js",
  "assets/worker-entry-C9UNuyOJ-EhIzhVdm.js",
  "model.onnx",
])("rejects orphan web inference asset %s in Android", (name) => {
  expect(() =>
    assertNativeInferenceBoundary({ [name]: { type: "asset" } }),
  ).toThrow(/web inference asset/);
});

it.each([
  "./localOcr",
  "../localOcr.ts",
  "/workspace/app/fcboard/localOcr.ts?import",
])("rejects a surviving browser OCR import %s in Android", (id) => {
  expect(() =>
    assertNativeInferenceBoundary({
      "app.js": { ...chunk("app"), dynamicImports: [id] },
    }),
  ).toThrow(/Android imports web inference/);
});

it.each(["plotInsertion", "FunctionGraphInteraction"])(
  "keeps the symbolic engine out of %s",
  (name) => {
    expect(() =>
      assertClientRuntimeBoundary({
        "app.js": chunk("app"),
        [`${name}.js`]: chunk(name, ["engine.js"]),
        "engine.js": chunk(
          "engine",
          [],
          ["/node_modules/@cortex-js/compute-engine/index.js"],
        ),
      }),
    ).toThrow(/engine.js/);
  },
);
