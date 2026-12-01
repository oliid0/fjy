import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { isolatePptxFileReader } from "../../config/pptxRuntimeBoundary";

it("removes the installed PPTX library's browser FileReader replacement", () => {
  const require = createRequire(import.meta.url);
  const code = readFileSync(
    require
      .resolve("pptxviewjs")
      .replace("PptxViewJS.cjs.js", "PptxViewJS.es.js"),
    "utf8",
  );
  const isolated = isolatePptxFileReader(code);
  expect(isolated).not.toContain("window.FileReader = FileReader;");
  expect(isolated).toContain("new window.FileReader()");
  expect(isolated).toContain("export { PPTXViewer");
});
