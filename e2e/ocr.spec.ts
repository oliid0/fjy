import { expect, test } from "@playwright/test";

import letters from "../app/fcboard/handwriting/glyphs.json";

test("the calculation pen evaluates handwritten strokes offline and preloads bundled OCR", async ({
  page,
}, testInfo) => {
  const glyphs = letters.glyphs as Record<
    string,
    { advance: number; strokes: number[][][] }
  >;
  const paths: [number, number][][] = [];
  let x = 200;
  for (const character of "1+1=") {
    const glyph = glyphs[character];
    const originX = x;
    for (const stroke of glyph.strokes) {
      paths.push(stroke.map(([a, b]) => [originX + a * 3, 160 + b * 3]));
    }
    x += glyph.advance * 3;
  }
  await page.addInitScript(() => {
    localStorage.setItem("fcboard", "[]");
    localStorage.setItem(
      "fcboard-state",
      JSON.stringify({
        viewBackgroundColor: "#002820",
        currentItemStrokeColor: "#ffffff",
      }),
    );
    localStorage.setItem(
      "fcboard-settings",
      JSON.stringify({
        ocr: "local",
        answerStyle: "handwritten",
        autoMath: true,
      }),
    );
  });
  let cloudRequests = 0;
  const modelRequests: string[] = [];
  const loadedOcrAssets = new Set<string>();
  page.on("request", (request) => {
    if (/\/(ocr|local-models)\//.test(request.url())) {
      modelRequests.push(request.url());
    }
  });
  page.context().on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (response.ok() && path.includes("/ocr/")) {
      loadedOcrAssets.add(path.split("/").at(-1)!);
    }
  });
  await page.route("https://ark.cn-beijing.volces.com/**", async (route) => {
    cloudRequests++;
    await route.abort();
  });
  await page.goto("/");
  await expect(page.getByRole("toolbar", { name: "白板工具栏" })).toBeVisible();
  expect(cloudRequests).toBe(0);
  expect(modelRequests).toEqual([]);
  await page.locator("[data-toolbar-pen]").click();
  await page.getByRole("button", { name: "算式笔", exact: true }).click();
  await expect(page.locator("[data-toolbar-pen]")).toHaveClass(
    /ToolIcon--selected/,
  );
  const started = Date.now();
  for (const path of paths) {
    await page.mouse.move(path[0][0], path[0][1]);
    await page.mouse.down();
    for (const [x, y] of path.slice(1)) {
      await page.mouse.move(x, y);
    }
    await page.mouse.up();
  }
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          JSON.parse(localStorage.getItem("fcboard") || "[]").some(
            (element: {
              isDeleted?: boolean;
              customData?: { fcWrittenText?: string };
            }) =>
              !element.isDeleted && element.customData?.fcWrittenText === "2",
          ),
        ),
      { timeout: 20000 },
    )
    .toBe(true);
  expect(cloudRequests).toBe(0);
  await testInfo.attach("local-ocr-timing", {
    body: JSON.stringify({ elapsedMs: Date.now() - started, cloudRequests }),
    contentType: "application/json",
  });
  await expect
    .poll(() => [...loadedOcrAssets], { timeout: 15000 })
    .toEqual(
      expect.arrayContaining([
        "worker.js",
        "PP-OCRv5_mobile_det.tar",
        "PP-OCRv5_mobile_rec.tar",
      ]),
    );
});
