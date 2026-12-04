import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import type { Locator, Page } from "@playwright/test";

const rotations = [
  { width: 800, height: 1280 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 1280, height: 720 },
];

const contained = async (page: Page, panel: Locator) => {
  await expect(panel).toBeVisible();
  const viewport = page.viewportSize()!;
  await expect
    .poll(async () => {
      const rect = await panel.boundingBox();
      return (
        !!rect &&
        rect.x >= 0 &&
        rect.y >= 0 &&
        rect.x + rect.width <= viewport.width + 1 &&
        rect.y + rect.height <= viewport.height + 1
      );
    })
    .toBe(true);
  expect(
    await panel.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
  ).toBe(true);
};

for (const language of ["zh-CN", "de-DE", "ar-SA"]) {
  test(`open menus reflow across rotations and retain state in ${language}`, async ({
    page,
  }, info) => {
    const { fcboard: labels } = JSON.parse(
      await readFile(`packages/fcboard/locales/${language}.json`, "utf8"),
    ) as { fcboard: Record<string, string> };
    await page.addInitScript(
      (code) => localStorage.setItem("fcboard-language", code),
      language,
    );
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/");
    const trigger = page.getByTestId("main-menu-trigger");
    await trigger.click();
    await page
      .getByRole("menuitem", { name: labels.settings, exact: true })
      .click();
    const settings = page.locator(".fc-settings-dialog");
    await settings
      .getByRole("button", { name: labels.background, exact: true })
      .click();
    const background = settings.locator(".fc-background-picker button").nth(3);
    await background.click();
    for (const viewport of rotations) {
      await page.setViewportSize(viewport);
      await contained(page, settings);
      await expect(background).toHaveAttribute("aria-pressed", "true");
      const content = (await settings
        .locator(".fc-settings-content")
        .boundingBox())!;
      const header = (await settings.locator(":scope > header").boundingBox())!;
      expect(header.y + header.height).toBeLessThanOrEqual(content.y + 1);
      expect(
        await settings
          .locator(".fc-settings-content")
          .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
      ).toBe(true);
    }
    await page.screenshot({
      path: info.outputPath(`settings-rotation-${language}.png`),
    });
    await page.keyboard.press("Escape");
    await trigger.click();
    const menu = page.locator(".fc-material-menu");
    for (const viewport of rotations) {
      await page.setViewportSize(viewport);
      await contained(page, menu);
      const toolbar = (await page
        .locator(".fc-unified-toolbar")
        .boundingBox())!;
      await expect
        .poll(async () => {
          const rect = (await menu.boundingBox())!;
          return rect.y + rect.height <= toolbar.y + 1;
        })
        .toBe(true);
    }
    await page.keyboard.press("Escape");
    const pen = page
      .locator(".fc-drawing-tools")
      .getByRole("button", { name: labels.pen, exact: true });
    await pen.click();
    await expect(page.locator(".fc-editor-properties")).toBeVisible();
    await pen.click();
    await expect(page.locator(".fc-editor-properties")).toBeHidden();
    await pen.click();
    const properties = page.locator(".fc-editor-properties");
    for (const viewport of rotations) {
      await page.setViewportSize(viewport);
      await contained(page, properties);
      const toolbar = (await page
        .locator(".fc-unified-toolbar")
        .boundingBox())!;
      const rect = (await properties.boundingBox())!;
      expect(rect.y + rect.height).toBeLessThanOrEqual(toolbar.y + 1);
    }
    await page.keyboard.press("Escape");
    await page.locator("[data-board-insert]").click();
    await page
      .getByRole("dialog", { name: labels.toolbox, exact: true })
      .getByRole("button", {
        name: labels.subject_tools || "Subject tools",
        exact: true,
      })
      .click();
    const resources = page.locator(".fc-resource-library");
    for (const viewport of rotations) {
      await page.setViewportSize(viewport);
      await contained(page, resources);
      await contained(page, resources.locator(".fc-resource-content"));
      expect(
        await resources.evaluate((panel) =>
          [
            ...panel.querySelectorAll<HTMLElement>(
              "header strong,header > span,.fc-resource-tabs button,.fc-resource-grid button span",
            ),
          ].every((node) => node.scrollWidth <= node.clientWidth + 1),
        ),
      ).toBe(true);
    }
    await page.keyboard.press("Escape");
    await page.locator("[data-board-insert]").click();
    await page
      .getByRole("button", { name: labels.recording, exact: true })
      .click();
    const recording = page.getByRole("dialog", {
      name: labels.recording,
      exact: true,
    });
    for (const viewport of rotations) {
      await page.setViewportSize(viewport);
      await contained(page, recording);
      await contained(page, recording.locator(".fc-media-content"));
    }
    await page.screenshot({
      path: info.outputPath(`recording-rotation-${language}.png`),
    });
  });
}
