import { useState } from "react";
import { Button, CircularProgress, IconButton } from "@mui/material";
import { CloseIcon } from "@fcboard/fcboard/components/icons";
import { t } from "@fcboard/fcboard/i18n";

import { MaterialPanel } from "./MaterialPanel";

import "./QuizLibrary.scss";

import type { QuizRecord } from "./quizHistory";

export const QuizLibrary = ({
  open,
  records,
  loading,
  exporting,
  error,
  onClose,
  onNew,
  onOpen,
  onCancel,
  onDelete,
  onExport,
}: {
  open: boolean;
  records: QuizRecord[];
  loading: boolean;
  exporting: boolean;
  error: string;
  onClose: () => void;
  onNew: () => void;
  onOpen: (id: string) => void;
  onCancel: (ids: string[]) => void;
  onDelete: (ids: string[]) => void;
  onExport: (ids: string[]) => void;
}) => {
  const [chosen, setChosen] = useState<string[]>([]);
  const selected = records.filter((record) => chosen.includes(record.id));
  const all = !!records.length && selected.length === records.length;
  return (
    <MaterialPanel
      centered
      open={open}
      keepMounted
      onDismiss={onClose}
      aria-label={t("fcboard.quizForm.title")}
      className="fc-quiz-library"
    >
      <header>
        <h2>{t("fcboard.quizForm.title")}</h2>
        <IconButton aria-label={t("fcboard.back")} onClick={onNew}>
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M10 5 3 12l7 7M3 12h18" />
          </svg>
        </IconButton>
        <IconButton aria-label={t("buttons.close")} onClick={onClose}>
          {CloseIcon}
        </IconButton>
      </header>
      <div className="fc-quiz-library-actions">
        <Button variant="contained" onClick={onNew}>
          {t("fcboard.quizLibrary.new")}
        </Button>
        <Button
          aria-label={t("fcboard.quizLibrary.export")}
          disabled={
            exporting ||
            !selected.length ||
            selected.some(
              (record) =>
                record.status !== "completed" || !record.quiz?.questions.length,
            )
          }
          onClick={() => onExport(selected.map((record) => record.id))}
        >
          {exporting ? (
            <CircularProgress size={16} />
          ) : (
            t("fcboard.quizLibrary.export")
          )}
        </Button>
        <Button
          disabled={!selected.some((record) => record.status === "generating")}
          onClick={() =>
            onCancel(
              selected
                .filter((record) => record.status === "generating")
                .map((record) => record.id),
            )
          }
        >
          {t("fcboard.quizLibrary.cancel")}
        </Button>
        <Button
          disabled={!selected.length || exporting}
          color="error"
          onClick={() => {
            onDelete(selected.map((record) => record.id));
            setChosen([]);
          }}
        >
          {t("labels.delete")}
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="fc-quiz-library-table">
        <table>
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  aria-label={t("fcboard.quizLibrary.selectAll")}
                  checked={all}
                  onChange={() =>
                    setChosen(all ? [] : records.map((record) => record.id))
                  }
                />
              </th>
              <th>{t("fcboard.quizLibrary.question")}</th>
              <th>{t("fcboard.quizLibrary.time")}</th>
              <th>{t("fcboard.quizLibrary.status")}</th>
              <th aria-label={t("fcboard.quizLibrary.actions")} />
            </tr>
          </thead>
          <tbody>
            {records.map((record) => (
              <tr key={record.id}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={t("fcboard.quizLibrary.select", {
                      title: record.title,
                    })}
                    checked={chosen.includes(record.id)}
                    onChange={(event) =>
                      setChosen(
                        event.target.checked
                          ? [...chosen, record.id]
                          : chosen.filter((id) => id !== record.id),
                      )
                    }
                  />
                </td>
                <td className="fc-quiz-library-title">{record.title}</td>
                <td>
                  <time dateTime={new Date(record.createdAt).toISOString()}>
                    {new Date(record.createdAt).toLocaleString()}
                  </time>
                </td>
                <td>
                  <span
                    role={record.status === "generating" ? "status" : undefined}
                  >
                    {t(`fcboard.quizLibrary.${record.status}`)}
                  </span>
                  {record.quiz && record.quiz.plannedCount && (
                    <small>
                      {record.quiz.questions.length} /{" "}
                      {record.quiz.plannedCount || record.quiz.questions.length}
                    </small>
                  )}
                  {record.error && (
                    <small
                      role={record.status === "error" ? "alert" : undefined}
                    >
                      {record.error}
                    </small>
                  )}
                </td>
                <td>
                  {record.status === "completed" && (
                    <Button onClick={() => onOpen(record.id)}>
                      {t("fcboard.quizLibrary.open")}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {loading && (
          <div role="status" className="fc-quiz-library-empty">
            <CircularProgress size={24} />
          </div>
        )}
        {!loading && !records.length && !error && (
          <p className="fc-quiz-library-empty">
            {t("fcboard.quizLibrary.empty")}
          </p>
        )}
      </div>
    </MaterialPanel>
  );
};
