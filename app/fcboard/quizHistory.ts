import { createStore, values, set, delMany } from "idb-keyval";

import type { Quiz } from "./quiz";

export type QuizRecord = {
  id: string;
  title: string;
  prompt: string;
  createdAt: number;
  updatedAt: number;
  status: "generating" | "completed" | "cancelled" | "error";
  quiz: Quiz | null;
  error: string;
};

const storage = createStore("fcboard-quiz-history", "records");

export const loadQuizRecords = async () => {
  const records = await values<QuizRecord>(storage);
  return records
    .filter(
      (record) =>
        record &&
        typeof record.id === "string" &&
        typeof record.title === "string" &&
        typeof record.prompt === "string" &&
        Number.isFinite(record.createdAt) &&
        Number.isFinite(record.updatedAt) &&
        typeof record.error === "string" &&
        ["generating", "completed", "cancelled", "error"].includes(
          record.status,
        ) &&
        (record.status !== "completed" || !!record.quiz?.questions?.length) &&
        (!record.quiz ||
          (typeof record.quiz.title === "string" &&
            Array.isArray(record.quiz.questions) &&
            Array.isArray(record.quiz.sources))),
    )
    .map(
      (record): QuizRecord =>
        record.status === "generating"
          ? {
              ...record,
              status: "cancelled",
              quiz: record.quiz ? { ...record.quiz, generating: false } : null,
            }
          : record,
    );
};

export const saveQuizRecord = (record: QuizRecord) =>
  set(record.id, record, storage);
export const deleteQuizRecords = (ids: string[]) => delMany(ids, storage);
