import { expect } from "@playwright/test";

import { openToolbox } from "./menu";

import type { Page } from "@playwright/test";

/** Use the actual composer; only provider transport is mocked by each test. */
export const submitQuiz = async (page: Page, requirements: string) => {
  await openToolbox(page);
  await page.getByRole("button", { name: "AI 出题", exact: true }).click();
  const composer = page.getByRole("dialog", { name: "AI 出题", exact: true });
  await expect(composer).toBeVisible();
  const newQuiz = composer.getByRole("button", {
    name: "新建题目",
    exact: true,
  });
  if (await newQuiz.count()) {
    await newQuiz.click();
  }
  await composer
    .getByRole("combobox", { name: "年级", exact: true })
    .selectOption("8");
  await composer.getByLabel("补充内容", { exact: true }).fill(requirements);
  await composer.getByRole("button", { name: "生成题目", exact: true }).click();
};

export const openQuizResult = async (page: Page) => {
  if (await page.locator(".fc-quiz-panel").isVisible()) {
    return;
  }
  await page
    .locator(".fc-quiz-library")
    .getByRole("button", { name: "打开", exact: true })
    .first()
    .click();
  await expect(page.locator(".fc-quiz-panel")).toBeVisible();
};
