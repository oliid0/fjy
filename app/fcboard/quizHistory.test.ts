import { clear, createStore, set } from "idb-keyval";

import {
  loadQuizRecords,
  saveQuizRecord,
  deleteQuizRecords,
} from "./quizHistory";

import type { QuizRecord } from "./quizHistory";

const storage = createStore("fcboard-quiz-history", "records");
const record = (
  id: string,
  status: QuizRecord["status"] = "completed",
): QuizRecord => ({
  id,
  title: `题目${id}`,
  prompt: "实际要求",
  status,
  createdAt: 1700000000000,
  updatedAt: 1700000000123,
  error: "",
  quiz: {
    id,
    title: `题目${id}`,
    generating: status === "generating",
    questions: [{ type: "short", question: "问题", answer: ["答案"] }],
    sources: [],
  },
});
beforeEach(() => clear(storage));
afterEach(() => clear(storage));

it("persists complete and cancelled records with original timestamps and full question JSON", async () => {
  await saveQuizRecord(record("a"));
  await saveQuizRecord(record("b", "cancelled"));
  expect(
    (await loadQuizRecords()).sort((a, b) => a.id.localeCompare(b.id)),
  ).toEqual([record("a"), record("b", "cancelled")]);
});

it("recovers interrupted generation as cancelled without inventing a finished quiz or losing partial questions", async () => {
  const partial = record("interrupted", "generating");
  await saveQuizRecord(partial);
  await saveQuizRecord({ ...partial, id: "empty", quiz: null });
  const records = await loadQuizRecords();
  expect(records.find((item) => item.id === "interrupted")).toEqual({
    ...partial,
    status: "cancelled",
    quiz: { ...partial.quiz!, generating: false },
  });
  expect(records.find((item) => item.id === "empty")).toMatchObject({
    status: "cancelled",
    quiz: null,
    createdAt: partial.createdAt,
  });
});

it("deletes only the chosen records atomically and preserves diagrams and binary data on survivors", async () => {
  const retained = record("keep");
  retained.quiz!.questions[0].image = {
    method: "draw",
    status: "ready",
    caption: "图示",
    dataURL: "data:image/png;base64,aGVsbG8=",
    spec: {
      mode: "vega-lite",
      spec: { data: { values: [{ x: 1 }] }, mark: "point" },
    },
  };
  await saveQuizRecord(retained);
  await saveQuizRecord(record("remove-a"));
  await saveQuizRecord(record("remove-b", "cancelled"));
  await deleteQuizRecords(["remove-a", "remove-b"]);
  expect(await loadQuizRecords()).toEqual([retained]);
});

it("ignores malformed saved entries without hiding valid history", async () => {
  await saveQuizRecord(record("valid"));
  await set("invalid", { id: "invalid", createdAt: "not a time" }, storage);
  await set(
    "empty-complete",
    { ...record("empty-complete"), quiz: null },
    storage,
  );
  await set(
    "broken-complete",
    { ...record("broken-complete"), quiz: { title: "broken", sources: [] } },
    storage,
  );
  expect(await loadQuizRecords()).toEqual([record("valid")]);
});
