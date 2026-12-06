import { expect, test } from "@playwright/test";

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 3080, height: 1240 },
  { width: 390, height: 844 },
]) {
  for (const [kind, label] of [
    ["mindmap", "思维导图"],
    ["fourline", "四线格"],
  ] as const) {
    test(`ordinary handwriting stays as ink in ${kind} at ${viewport.width}`, async ({
      page,
    }, info) => {
      await page.setViewportSize(viewport);
      await page.addInitScript(() =>
        localStorage.setItem(
          "fcboard-settings",
          JSON.stringify({ apiKey: "test-only", model: "test", ocr: "cloud" }),
        ),
      );
      let recognitions = 0;
      await page.route(
        "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
        async (route) => {
          const body = route.request().postDataJSON();
          expect(body.messages[0].content).toContain("Transcribe only");
          recognitions++;
          await route.fulfill({
            json: {
              choices: [
                { finish_reason: "stop", message: { content: "Hello" } },
              ],
            },
          });
        },
      );
      await page.goto("/");
      await page
        .getByRole("toolbar", { name: "白板工具栏", exact: true })
        .getByRole("button", { name: "工具箱", exact: true })
        .click();
      await page.getByRole("button", { name: label, exact: true }).click();
      await expect(
        page.getByRole("dialog", { name: label, exact: true }),
      ).toBeHidden();
      await expect
        .poll(() =>
          page.evaluate(
            (kind) =>
              JSON.parse(localStorage.getItem("fcboard") || "[]").some(
                (item: {
                  type: string;
                  customData?: { fcInsertion?: { kind: string } };
                }) =>
                  item.type === "rectangle" &&
                  item.customData?.fcInsertion?.kind === kind,
              ),
            kind,
          ),
        )
        .toBe(true);
      const point = await page.evaluate((kind) => {
        const elements = JSON.parse(localStorage.getItem("fcboard") || "[]");
        const body = elements.find(
          (item: {
            type: string;
            customData?: { fcInsertion?: { kind: string; textIndex: number } };
          }) =>
            item.type === "rectangle" &&
            item.customData?.fcInsertion?.kind === kind &&
            item.customData.fcInsertion.textIndex === 0,
        );
        const state = JSON.parse(localStorage.getItem("fcboard-state") || "{}");
        const zoom = state.zoom?.value || 1;
        return {
          x: (body.x + body.width / 2 + (state.scrollX || 0)) * zoom,
          y: (body.y + body.height / 2 + (state.scrollY || 0)) * zoom,
          strokeWidth: Math.min(38, body.width * zoom * 0.35),
        };
      }, kind);
      if (kind === "mindmap") {
        await page.mouse.click(point.x, point.y);
        await expect(
          page.getByRole("button", { name: "移动节点", exact: true }),
        ).toBeVisible();
      }
      // Write through the node's canvas interior, outside its four editing handles.
      expect(
        await page.evaluate(
          ({ x, y }) =>
            document.elementFromPoint(x, y)?.matches("canvas.interactive"),
          point,
        ),
      ).toBe(true);
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await page.mouse.move(point.x + point.strokeWidth / 2, point.y + 12, {
        steps: 6,
      });
      await page.mouse.move(point.x + point.strokeWidth, point.y + 5, {
        steps: 6,
      });
      await page.mouse.up();
      await expect
        .poll(() =>
          page.evaluate(
            (kind) =>
              JSON.parse(localStorage.getItem("fcboard") || "[]").some(
                (item: {
                  type: string;
                  isDeleted?: boolean;
                  customData?: {
                    fcInsertion?: { kind: string; inkCell?: number };
                  };
                }) =>
                  !item.isDeleted &&
                  item.type === "freedraw" &&
                  item.customData?.fcInsertion?.kind === kind &&
                  item.customData.fcInsertion.inkCell === 0,
              ),
            kind,
          ),
        )
        .toBe(true);
      expect(recognitions).toBe(0);
      await expect(
        page.getByRole("toolbar", { name: "手写识别", exact: true }),
      ).toBeHidden();
      await page.screenshot({
        path: info.outputPath(`${kind}-handwriting.png`),
      });
    });
  }
}
