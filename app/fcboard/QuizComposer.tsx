import { useId, useState } from "react";
import { IconButton } from "@mui/material";
import { CloseIcon } from "@fcboard/fcboard/components/icons";
import { t, useI18n } from "@fcboard/fcboard/i18n";

import { MaterialPanel } from "./MaterialPanel";
import { quizTypes } from "./quiz";

import quizIcon from "./factory-selection-icons/quiz-default.svg?url";

import "./QuizComposer.scss";

import type { QuizQuestion } from "./quiz";

export const QuizComposer = ({
  open,
  onClose,
  onLibrary,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  onLibrary?: () => void;
  onSubmit: (
    prompt: string,
    type?: QuizQuestion["type"],
    title?: string,
  ) => void;
}) => {
  useI18n();
  const difficultyGroup = useId();
  const [grade, setGrade] = useState("any");
  const [type, setType] = useState<QuizQuestion["type"] | "mixed">("mixed");
  const [difficulty, setDifficulty] = useState("any");
  const [subject, setSubject] = useState("");
  const [supplement, setSupplement] = useState("");
  return (
    <MaterialPanel
      centered
      open={open}
      keepMounted
      onDismiss={onClose}
      aria-label={t("fcboard.quizForm.title")}
      className="fc-quiz-composer"
    >
      <header>
        <h2>
          <img src={quizIcon} alt="" />
          {t("fcboard.quizForm.title")}
        </h2>
        <IconButton aria-label={t("buttons.close")} onClick={onClose}>
          {CloseIcon}
        </IconButton>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const prompt = [
            "Generate a quiz using the following requirements and the supplied board/selection context.",
            ...(grade === "any"
              ? []
              : [
                  `Grade: ${
                    grade === "higher" ? "higher education" : `Grade ${grade}`
                  }.`,
                ]),
            ...(type === "mixed" ? [] : [`Question type: only ${type}.`]),
            ...(difficulty === "any" ? [] : [`Difficulty: ${difficulty}.`]),
            ...(subject.trim() ? [`Subject: ${subject.trim()}.`] : []),
            ...(supplement.trim()
              ? [
                  `Additional requirements (subject, knowledge points, quantity or other instructions):\n${supplement.trim()}`,
                ]
              : []),
          ].join("\n");
          onSubmit(
            prompt,
            type === "mixed" ? undefined : type,
            [
              subject.trim(),
              grade === "any"
                ? ""
                : grade === "higher"
                ? t("fcboard.quizForm.gradeHigher")
                : t("fcboard.quizForm.gradeNumber", { grade }),
              supplement.trim(),
            ]
              .filter(Boolean)
              .join(" · ")
              .slice(0, 160) || t("fcboard.quizForm.title"),
          );
        }}
      >
        <div className="fc-quiz-fields">
          <label>
            {t("fcboard.quizForm.grade")}
            <select
              value={grade}
              onChange={(event) => setGrade(event.target.value)}
            >
              <option value="any">{t("fcboard.quizForm.gradeAny")}</option>
              {Array.from({ length: 12 }, (_, index) => String(index + 1)).map(
                (value) => (
                  <option key={value} value={value}>
                    {t("fcboard.quizForm.gradeNumber", { grade: value })}
                  </option>
                ),
              )}
              <option value="higher">
                {t("fcboard.quizForm.gradeHigher")}
              </option>
            </select>
          </label>
          <label>
            {t("fcboard.quizForm.type")}
            <select
              value={type}
              onChange={(event) => setType(event.target.value as typeof type)}
            >
              <option value="mixed">{t("fcboard.quizForm.mixed")}</option>
              {quizTypes.map((value) => (
                <option key={value} value={value}>
                  {t(`fcboard.aiMessages.quizType_${value}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("fcboard.quizLibrary.subject")}
            <input
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              maxLength={80}
            />
          </label>
          <fieldset>
            <legend>{t("fcboard.quizForm.difficulty")}</legend>
            {(["any", "easy", "medium", "hard"] as const).map((value) => (
              <label key={value} className="fc-quiz-level">
                <input
                  type="radio"
                  name={difficultyGroup}
                  value={value}
                  checked={difficulty === value}
                  onChange={() => setDifficulty(value)}
                />
                <span>
                  {value === "any"
                    ? t("fcboard.quizLibrary.any")
                    : t(`fcboard.quizForm.${value}`)}
                </span>
              </label>
            ))}
          </fieldset>
          <label className="fc-quiz-supplement">
            {t("fcboard.quizForm.supplement")}
            <textarea
              value={supplement}
              onChange={(event) => setSupplement(event.target.value)}
              maxLength={4000}
              rows={5}
              placeholder={t("fcboard.quizForm.placeholder")}
            />
          </label>
        </div>
        <footer>
          {onLibrary && (
            <button type="button" onClick={onLibrary}>
              {t("fcboard.quizLibrary.history")}
            </button>
          )}
          <button type="button" onClick={onClose}>
            {t("buttons.cancel")}
          </button>
          <button type="submit" className="fc-primary">
            {t("fcboard.quizForm.generate")}
          </button>
        </footer>
      </form>
    </MaterialPanel>
  );
};
