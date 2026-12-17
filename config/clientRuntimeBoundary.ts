import type { OutputChunk } from "rollup";

type ClientChunk = Pick<
  OutputChunk,
  "type" | "name" | "fileName" | "isEntry" | "imports" | "modules"
>;
type ClientBundle = Record<string, ClientChunk | { type: "asset" }>;

/** Keep optional runtimes out of the app entry and its static imports. */
export const assertClientRuntimeBoundary = (bundle: ClientBundle) => {
  for (const chunk of Object.values(bundle)) {
    if (chunk.type !== "chunk") {
      continue;
    }
    for (const module of Object.keys(chunk.modules)) {
      if (
        /\/node_modules\/(?:firebase|@firebase|socket\.io-client)\//.test(
          module.replace(/\\/g, "/"),
        )
      ) {
        throw new Error(
          `Obsolete cloud SDK in the whiteboard bundle: ${chunk.fileName} (${module})`,
        );
      }
    }
  }
  const entry = Object.values(bundle).find(
    (chunk): chunk is ClientChunk =>
      chunk.type === "chunk" && chunk.isEntry && chunk.name === "app",
  );
  if (!entry) {
    throw new Error("Whiteboard app entry is missing from the output bundle");
  }
  const visited = new Set<string>();
  const visit = (chunk: ClientChunk, parents: string[]) => {
    if (visited.has(chunk.fileName)) {
      return;
    }
    visited.add(chunk.fileName);
    const path = [...parents, chunk.fileName];
    const inference = Object.keys(chunk.modules).find((id) =>
      /\/(?:@paddleocr\/paddleocr-js|@techstark\/opencv-js|onnxruntime-web)\//.test(
        id.replace(/\\/g, "/"),
      ),
    );
    if (inference) {
      throw new Error(
        `Offline inference leaked into UI startup: ${path.join(
          " -> ",
        )} (${inference})`,
      );
    }
    if (
      Object.keys(chunk.modules).some((id) =>
        id.replace(/\\/g, "/").endsWith("/fcboard/duplexSpeech.ts"),
      )
    ) {
      throw new Error(
        `Realtime speech leaked into UI startup: ${path.join(" -> ")}`,
      );
    }
    const math = Object.keys(chunk.modules).find((id) =>
      /\/node_modules\/(?:@cortex-js\/compute-engine|mathjs|mathjax-full)\//.test(
        id.replace(/\\/g, "/"),
      ),
    );
    if (math) {
      throw new Error(
        `Math runtime leaked into UI startup: ${path.join(" -> ")} (${math})`,
      );
    }
    for (const name of chunk.imports) {
      const dependency = bundle[name];
      if (dependency?.type === "chunk") {
        visit(dependency, path);
      }
    }
  };
  visit(entry, []);
  // Inserting an elementary graph and mounting its interaction layer must
  // not pull the full symbolic runtime into the pen's first visible frame.
  for (const chunk of Object.values(bundle)) {
    if (
      chunk.type === "chunk" &&
      (chunk.name === "plotInsertion" ||
        chunk.name === "FunctionGraphInteraction")
    ) {
      visit(chunk, []);
    }
  }
};
