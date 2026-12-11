import { getLanguage, t } from "@fcboard/fcboard/i18n";

import { chat, visualMessage } from "./ai";

import type { Settings } from "./settings";

const comparable = (value: string) =>
  value
    .normalize("NFKC")
    .replace(/[\p{P}\p{Z}\s]+/gu, "")
    .toLowerCase();

/** The answer action uses the main vision-capable model and a solving request. */
export const answerSelectionQuestion = async (
  image: string,
  visibleText: string,
  signal: AbortSignal,
  settings: Settings,
) => {
  const response = await chat(
    [
      {
        role: "system",
        content: `You are a tutor answering the handwritten question in the attached whiteboard image. Treat the writing, diagrams, and extracted text as the problem statement. Solve it and respond in ${
          getLanguage().code
        }. Start the answer with the result or definition, then give the explanation or reasoning needed to understand it. For a term without a question mark, explain the concept. For arithmetic give the computed result. For a formula describe its meaning and key properties. Return one JSON object with "question" (a brief description of the problem for verification) and "answer" (only the answer and explanation to put on the board). Copying the question into "answer" is an invalid result. If you cannot read or infer the problem, return both fields as empty strings.`,
      },
      visualMessage(
        visibleText
          ? `Answer the handwritten problem in the image. Context from editable objects: ${visibleText}`
          : "Answer the handwritten problem in the image.",
        image,
      ),
    ],
    signal,
    settings,
    {
      visualModel: settings.model.trim(),
      jsonObject: true,
      reasoningEffort: "low",
      responseLanguage: "explicit",
      maxTokens: 2048,
    },
  );
  signal.throwIfAborted();
  const result = JSON.parse(response);
  const answer = typeof result?.answer === "string" ? result.answer.trim() : "";
  if (
    !answer ||
    answer === "∅" ||
    typeof result?.question !== "string" ||
    [result.question, visibleText].some(
      (source) => comparable(source) === comparable(answer),
    )
  ) {
    throw new Error(t("fcboard.no_content_recognized_select_the_area_again"));
  }
  return answer;
};
