import { useEffect, useId, useRef, useState } from "react";
import { historyIcon } from "@fcboard/fcboard/components/icons";
import { t, useI18n } from "@fcboard/fcboard/i18n";

import { FloatingToolPanel } from "./FloatingToolPanel";
import { quizTypes } from "./quiz";
import { readQuizBank } from "./quizBank";

import "./QuizComposer.scss";

import type { QuizQuestion } from "./quiz";
import type { QuizBankDocument } from "./quizBank";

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
    bank?: readonly QuizBankDocument[],
  ) => void;
}) => {
  useI18n();
  const supplementId = useId();
  const [grade, setGrade] = useState("any");
  const [type, setType] = useState<QuizQuestion["type"] | "mixed">("mixed");
  const [difficulty, setDifficulty] = useState("any");
  const [subject, setSubject] = useState("");
  const [supplement, setSupplement] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const loading = useRef<AbortController | undefined>(undefined);
  const [bank, setBank] = useState<QuizBankDocument[]>([]);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  useEffect(() => {
    if (!open) {
      setBank([]);
      setImporting(false);
      setImportError("");
    }
    return () => loading.current?.abort();
  }, [open]);
  const importFiles = async (files: File[]) => {
    loading.current?.abort();
    const request = new AbortController();
    loading.current = request;
    setImporting(true);
    setImportError("");
    const failures: string[] = [];
    for (const file of files) {
      try {
        const document = await readQuizBank(file, request.signal);
        request.signal.throwIfAborted();
        setBank((current) => [
          ...current.filter((item) => item.name !== file.name),
          document,
        ]);
      } catch (failure) {
        if (request.signal.aborted) {
          return;
        }
        failures.push(
          `${file.name} · ${
            failure instanceof Error ? failure.message : String(failure)
          }`,
        );
      }
    }
    if (loading.current === request && !request.signal.aborted) {
      loading.current = undefined;
      setImportError(failures.join("\n"));
      setImporting(false);
    }
  };
  return (
    <FloatingToolPanel
      title={t("fcboard.quizForm.title")}
      width={570}
      height={490}
      visible={open}
      onClose={onClose}
      className="fc-quiz-composer"
      headerActions={
        onLibrary && (
          <button
            type="button"
            className="fc-floating-chrome"
            aria-label={t("fcboard.quizLibrary.history")}
            title={t("fcboard.quizLibrary.history")}
            onClick={onLibrary}
          >
            {historyIcon}
          </button>
        )
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (importing) {
            return;
          }
          const prompt = [
            "Select existing questions matching the following requirements and the supplied context.",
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
            bank.length ? bank : undefined,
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
            {t("fcboard.quizForm.difficulty")}
            <select
              value={difficulty}
              onChange={(event) => setDifficulty(event.target.value)}
            >
              <option value="any">{t("fcboard.quizLibrary.any")}</option>
              {(["easy", "medium", "hard"] as const).map((value) => (
                <option key={value} value={value}>
                  {t(`fcboard.quizForm.${value}`)}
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
          <section className="fc-quiz-supplement">
            <div className="fc-quiz-supplement-heading">
              <label htmlFor={supplementId}>
                {t("fcboard.quizForm.supplement")}
              </label>
              <button
                type="button"
                onClick={() => picker.current?.click()}
                disabled={importing}
              >
                {t("fcboard.quizForm.import")}
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                  const files = [...(event.target.files || [])];
                  event.target.value = "";
                  if (files.length) {
                    void importFiles(files);
                  }
                }}
              />
            </div>
            {!!bank.length && (
              <ul className="fc-quiz-imported">
                {bank.map((file) => (
                  <li key={file.name}>
                    {file.name}
                    <button
                      type="button"
                      aria-label={t("fcboard.quizForm.removeImported", {
                        name: file.name,
                      })}
                      onClick={() =>
                        setBank((current) =>
                          current.filter((item) => item !== file),
                        )
                      }
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {importing && <p role="status">{t("fcboard.processing")}</p>}
            {importError && <p role="alert">{importError}</p>}
            <textarea
              id={supplementId}
              value={supplement}
              onChange={(event) => setSupplement(event.target.value)}
              maxLength={4000}
              rows={5}
              placeholder={t("fcboard.quizForm.placeholder")}
            />
          </section>
        </div>
        <footer>
          <button type="submit" className="fc-primary" disabled={importing}>
            {t("fcboard.quizForm.generate")}
          </button>
        </footer>
      </form>
    </FloatingToolPanel>
  );
};
