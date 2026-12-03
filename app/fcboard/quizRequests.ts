import { getDataURL } from "@fcboard/fcboard/data/blob";
import { t } from "@fcboard/fcboard/i18n";

import { quizFigureResource } from "./quizFigure";

import type { QuizQuestion } from "./quiz";

/** Diagram JSON arrives with the question; retry only renders the same data locally. */
export const generateQuizImage = async (
  question: QuizQuestion,
  signal: AbortSignal,
) => {
  signal.throwIfAborted();
  if (question.image?.method === "source") {
    const url = new URL(question.image.url || "");
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error(t("fcboard.quizForm.imageInvalid"));
    }
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (
      !response.ok ||
      Number(response.headers.get("content-length")) > 8 * 1024 * 1024
    ) {
      throw new Error(t("fcboard.quizForm.imageInvalid"));
    }
    const blob = await response.blob();
    if (
      !/^image\/(png|jpeg|webp)$/i.test(blob.type) ||
      !blob.size ||
      blob.size > 8 * 1024 * 1024
    ) {
      throw new Error(t("fcboard.quizForm.imageInvalid"));
    }
    signal.throwIfAborted();
    return getDataURL(blob);
  }
  const { renderQuizGraphic } = await import("./quizGraphic");
  const resource = await quizFigureResource(
    question.image?.spec,
    question.image?.caption || question.question,
  );
  signal.throwIfAborted();
  return renderQuizGraphic(resource, signal);
};
