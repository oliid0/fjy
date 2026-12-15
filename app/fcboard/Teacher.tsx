import { Capacitor } from "@capacitor/core";
import { t, useI18n } from "@fcboard/fcboard/i18n";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { generateQuizImage } from "./quizRequests";
import { boardContext } from "./ai";
import { raiseTool } from "./toolWindows";
import { classroomCommands } from "./commands";
import {
  loadQuizRecords,
  saveQuizRecord,
  deleteQuizRecords,
} from "./quizHistory";
import { saveDocumentPdf } from "./boardFile";

import type { Quiz, QuizQuestion } from "./quiz";
import type { QuizBankDocument } from "./quizBank";
import type { QuizRecord } from "./quizHistory";

const QuizComposer = lazy(() =>
  import("./QuizComposer").then((module) => ({ default: module.QuizComposer })),
);
const QuizPanel = lazy(() =>
  import("./QuizPanel").then((module) => ({ default: module.QuizPanel })),
);
const QuizLibrary = lazy(() =>
  import("./QuizLibrary").then((module) => ({ default: module.QuizLibrary })),
);
const stoppedQuiz = (quiz: Quiz | null) =>
  quiz ? { ...quiz, generating: false } : null;
const quizFailures = (quiz: Quiz) =>
  [
    ...(quiz.errors || []),
    ...quiz.questions.flatMap((question) =>
      question.image?.status === "error" && question.image.error
        ? [question.image.error]
        : [],
    ),
  ].join("; ");
const failureText = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export const Teacher = ({ api }: { api: FcboardImperativeAPI }) => {
  useI18n();
  const [asking, setAskingState] = useState(false);
  const [composerRequested, setComposerRequested] = useState(false);
  const setAsking = useCallback((open: boolean) => {
    if (open) {
      raiseTool(document.querySelector<HTMLElement>(".fc-quiz-composer"));
      setComposerRequested(true);
    }
    setAskingState(open);
  }, []);
  const [questionWhole, setQuestionWhole] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [quizOpen, setQuizOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [captureCount, setCaptureCount] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [storageError, setStorageError] = useState("");
  const records = useRef(new Map<string, QuizRecord>());
  const [views, setViews] = useState<QuizRecord[]>([]);
  const active = useRef<string | undefined>(undefined);
  const [activeId, setActiveId] = useState<string>();
  const requests = useRef(new Map<string, AbortController>());
  const capturing = useRef(new Set<string>());
  const imageRequests = useRef(new Map<string, AbortController>());
  const exportRequest = useRef<AbortController | undefined>(undefined);
  const deleted = useRef(new Set<string>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const writes = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);
  const refresh = useCallback(() => {
    if (mounted.current) {
      setViews(
        [...records.current.values()].sort((a, b) => b.createdAt - a.createdAt),
      );
    }
  }, []);
  const enqueue = useCallback((operation: () => Promise<void>) => {
    const pending = writes.current.catch(() => {}).then(operation);
    writes.current = pending;
    void pending.catch((failure) => {
      if (mounted.current) {
        setStorageError(failureText(failure));
      }
    });
  }, []);
  const persist = useCallback(
    (record: QuizRecord, immediate = true) => {
      clearTimeout(timers.current.get(record.id));
      timers.current.delete(record.id);
      if (immediate) {
        enqueue(() => saveQuizRecord(record));
      } else {
        timers.current.set(
          record.id,
          setTimeout(() => {
            timers.current.delete(record.id);
            enqueue(() => saveQuizRecord(record));
          }, 150),
        );
      }
    },
    [enqueue],
  );
  const update = useCallback(
    (id: string, patch: Partial<QuizRecord>, immediate = true) => {
      const record = records.current.get(id);
      if (!record) {
        return;
      }
      const next = { ...record, ...patch, updatedAt: Date.now() };
      records.current.set(id, next);
      refresh();
      persist(next, immediate);
    },
    [persist, refresh],
  );
  const select = (id: string) => {
    active.current = id;
    setActiveId(id);
  };
  const currentRecord = () => records.current.get(active.current || "");

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    void loadQuizRecords()
      .then((saved) => {
        if (disposed) {
          return;
        }
        for (const record of saved) {
          if (
            !records.current.has(record.id) &&
            !deleted.current.has(record.id)
          ) {
            records.current.set(record.id, record);
          }
        }
        refresh();
      })
      .catch((failure) => {
        if (!disposed) {
          setStorageError(failureText(failure));
        }
      })
      .finally(() => {
        if (!disposed) {
          setLoading(false);
        }
      });
    const activeRequests = requests.current;
    const figures = imageRequests.current;
    return () => {
      disposed = true;
      mounted.current = false;
      activeRequests.forEach((request) => request.abort());
      figures.forEach((request) => request.abort());
      exportRequest.current?.abort();
    };
  }, [refresh]);

  const createQuiz = async (
    prompt: string,
    signal: AbortSignal,
    sourceContext?: { text?: string; image?: string },
    questionType?: QuizQuestion["type"],
    title?: string,
    bank?: readonly QuizBankDocument[],
  ) => {
    const id = crypto.randomUUID();
    const quizTitle = (quiz: Quiz): string => {
      if (title && title !== t("fcboard.quizForm.title")) {
        return title;
      }
      if (sourceContext?.image || title === t("fcboard.quizForm.title")) {
        return (
          quiz.questions[0]?.question.replace(/\s+/g, " ").slice(0, 160) ||
          title ||
          t("fcboard.quizLibrary.selection")
        );
      }
      return quiz.title;
    };
    const request = new AbortController();
    const now = Date.now();
    const initial: QuizRecord = {
      id,
      title:
        title ||
        (sourceContext?.image
          ? t("fcboard.quizLibrary.selection")
          : prompt.slice(0, 160)),
      prompt,
      createdAt: now,
      updatedAt: now,
      status: "generating",
      quiz: {
        id,
        title: title || prompt.slice(0, 160),
        questions: [],
        sources: [],
        generating: true,
        plannedCount: 1,
      },
      error: "",
    };
    records.current.set(id, initial);
    requests.current.set(id, request);
    capturing.current.add(id);
    setCaptureCount(capturing.current.size);
    setAsking(false);
    refresh();
    persist(initial);
    select(id);
    setQuizOpen(!!sourceContext);
    setLibraryOpen(false);
    const stopped = () => {
      capturing.current.delete(id);
      requests.current.delete(id);
      if (mounted.current) {
        setCaptureCount(capturing.current.size);
      }
      const record = records.current.get(id);
      if (record?.status === "generating") {
        update(id, {
          status: "cancelled",
          quiz: stoppedQuiz(record.quiz),
          error: "",
        });
      }
    };
    request.signal.addEventListener("abort", stopped, { once: true });
    const releaseOwner = classroomCommands.registerOwner(
      request.signal,
      signal,
    );
    const cancel = () => request.abort(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) {
      cancel();
    }
    try {
      request.signal.throwIfAborted();
      if (!sourceContext && !bank?.length && Capacitor.isNativePlatform()) {
        // PixelCopy reads the visible WebView: let closed panels paint first.
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        request.signal.throwIfAborted();
      }
      const [{ generateQuiz }, visible] = await Promise.all([
        import("./quiz"),
        (bank?.length ? {} : sourceContext) ||
          (classroomCommands.has("canvas.snapshot")
            ? (classroomCommands.execute({
                name: "canvas.snapshot",
                args: { signal: request.signal },
              }) as Promise<{ text?: string; image?: string }>)
            : classroomCommands.has("document.snapshot")
            ? (classroomCommands.execute({
                name: "document.snapshot",
              }) as Promise<{ text?: string; image?: string }>)
            : boardContext(api, questionWhole)),
      ]);
      request.signal.throwIfAborted();
      capturing.current.delete(id);
      if (mounted.current) {
        setCaptureCount(capturing.current.size);
      }
      if (active.current === id) {
        setQuizOpen(true);
      }
      const result = await generateQuiz(
        prompt,
        request.signal,
        visible.text || "",
        visible.image,
        questionType,
        (progress) => {
          if (!request.signal.aborted) {
            update(
              id,
              {
                quiz: { ...progress, id, title: quizTitle(progress) },
                title: quizTitle(progress),
              },
              false,
            );
          }
        },
        bank,
      );
      request.signal.throwIfAborted();
      if (!result.questions.length) {
        throw new Error(
          result.errors?.[0] || t("fcboard.generate_a_quiz_first"),
        );
      }
      const quiz = {
        ...result,
        id,
        title: quizTitle(result),
        generating: false,
      };
      update(id, {
        status: "completed",
        title: quiz.title,
        quiz,
        error: quizFailures(quiz),
      });
      return quiz;
    } catch (failure) {
      if (!request.signal.aborted) {
        if (active.current === id) {
          setQuizOpen(true);
        }
        update(id, {
          status: "error",
          quiz: {
            ...(records.current.get(id)?.quiz || initial.quiz!),
            generating: false,
            errors: [failureText(failure)],
          },
          error: failureText(failure),
        });
      }
      throw failure;
    } finally {
      capturing.current.delete(id);
      if (mounted.current) {
        setCaptureCount(capturing.current.size);
      }
      releaseOwner();
      signal.removeEventListener("abort", cancel);
      request.signal.removeEventListener("abort", stopped);
      requests.current.delete(id);
    }
  };
  const cancelRecords = (ids: string[]) => {
    for (const id of ids) {
      if (records.current.get(id)?.status !== "generating") {
        continue;
      }
      requests.current.get(id)?.abort();
    }
  };
  const removeRecords = (ids: string[]) => {
    const removed = ids
      .map((id) => records.current.get(id))
      .filter((record): record is QuizRecord => !!record);
    for (const id of ids) {
      deleted.current.add(id);
      records.current.delete(id);
      clearTimeout(timers.current.get(id));
      timers.current.delete(id);
      requests.current.get(id)?.abort();
      for (const [key, request] of imageRequests.current) {
        if (key.startsWith(`${id}/`)) {
          request.abort();
        }
      }
      if (active.current === id) {
        active.current = undefined;
        setActiveId(undefined);
        setQuizOpen(false);
      }
    }
    refresh();
    enqueue(async () => {
      try {
        await deleteQuizRecords(ids);
      } catch (failure) {
        for (const record of removed) {
          if (records.current.has(record.id)) {
            continue;
          }
          const restored: QuizRecord =
            record.status === "generating"
              ? {
                  ...record,
                  status: "cancelled",
                  quiz: stoppedQuiz(record.quiz),
                  updatedAt: Date.now(),
                }
              : record;
          deleted.current.delete(record.id);
          records.current.set(record.id, restored);
          persist(restored);
        }
        refresh();
        throw failure;
      }
    });
  };
  const showRecord = (id: string) => {
    const record = records.current.get(id);
    if (record?.status !== "completed" || !record.quiz) {
      throw new Error(t("fcboard.generate_a_quiz_first"));
    }
    select(id);
    setLibraryOpen(false);
    setAsking(false);
    setQuizOpen(true);
    return record.quiz;
  };
  const retryImage = async (recordId: string, questionId: string) => {
    const question = records.current
      .get(recordId)
      ?.quiz?.questions.find((item) => item.id === questionId);
    const key = `${recordId}/${questionId}`;
    if (question?.image?.status !== "error" || imageRequests.current.has(key)) {
      return;
    }
    const request = new AbortController();
    imageRequests.current.set(key, request);
    const publish = (image: NonNullable<QuizQuestion["image"]>) => {
      const record = records.current.get(recordId);
      if (record?.quiz) {
        const quiz = {
          ...record.quiz,
          questions: record.quiz.questions.map((item) =>
            item.id === questionId ? { ...item, image } : item,
          ),
        };
        update(recordId, { quiz, error: quizFailures(quiz) });
      }
    };
    publish({ ...question.image, status: "pending", error: undefined });
    try {
      let spec = question.image.spec;
      const dataURL = await generateQuizImage(
        question,
        request.signal,
        true,
        (figure) => {
          spec = figure;
        },
      );
      request.signal.throwIfAborted();
      publish({
        ...question.image,
        spec,
        status: "ready",
        dataURL,
        error: undefined,
      });
    } catch (failure) {
      publish({
        ...question.image,
        status: "error",
        error: request.signal.aborted
          ? t("fcboard.quizForm.cancelled")
          : failureText(failure),
      });
    } finally {
      imageRequests.current.delete(key);
    }
  };
  const exportRecords = async (ids: string[]) => {
    const selected = ids
      .map((id) => records.current.get(id))
      .filter((record): record is QuizRecord => !!record);
    if (
      exportRequest.current ||
      !selected.length ||
      selected.some((record) => record.status !== "completed")
    ) {
      return;
    }
    const request = new AbortController();
    exportRequest.current = request;
    setExporting(true);
    setStorageError("");
    try {
      const content = import("./quizPdf").then((module) =>
        module.quizPdf(selected, request.signal),
      );
      await saveDocumentPdf(
        content,
        (selected.length === 1
          ? selected[0].title
          : t("fcboard.quizLibrary.merged")
        )
          .replace(/[\\/:*?"<>|]/g, "_")
          .replace(/\p{Cc}/gu, "_")
          .slice(0, 100),
        request.signal,
      );
    } catch (failure) {
      if (!request.signal.aborted) {
        setStorageError(failureText(failure));
      }
    } finally {
      exportRequest.current = undefined;
      if (mounted.current) {
        setExporting(false);
      }
    }
  };

  useEffect(
    () =>
      classroomCommands.onInvalidate((source) => {
        if (
          source &&
          classroomCommands.isExpectedTransition(source) &&
          [...requests.current.values()].some((request) =>
            classroomCommands.isOwnedBy(source, request.signal),
          )
        ) {
          return;
        }
        // A captured quiz is independent of subsequent page navigation. Only a
        // capture still reading the outgoing canvas must stop; keep its record.
        capturing.current.forEach((id) => requests.current.get(id)?.abort());
        setAsking(false);
        setQuizOpen(false);
        setLibraryOpen(false);
      }),
    [setAsking],
  );

  useEffect(() => {
    const registrations = [
      classroomCommands.register(
        "assistant.open",
        "Open the quiz composer to choose grade, type, subject and difficulty.",
        (args) => {
          if (args.whole !== undefined && typeof args.whole !== "boolean") {
            throw new Error(t("fcboard.invalid_ai_command_please_try_again"));
          }
          setQuestionWhole(args.whole === true);
          setQuizOpen(false);
          setLibraryOpen(false);
          setAsking(true);
        },
      ),
      classroomCommands.register(
        "quiz.library",
        "Open saved and running quizzes.",
        () => {
          setAsking(false);
          setQuizOpen(false);
          setLibraryOpen(true);
        },
      ),
      classroomCommands.register("assistant.close", "@internal", () => {
        setAsking(false);
        setQuizOpen(false);
        setLibraryOpen(false);
      }),
      classroomCommands.register(
        "quiz.generate",
        "Generate quiz cards from args.prompt and optional args.context={text,image}; records are retained in the quiz task list. Return actual title/count after generation.",
        async (args) => {
          if (typeof args.prompt !== "string" || !args.prompt.trim()) {
            throw new Error(t("fcboard.invalid_ai_command_please_try_again"));
          }
          const signal =
            args.signal instanceof AbortSignal
              ? args.signal
              : new AbortController().signal;
          const context = args.context as
            | { text?: unknown; image?: unknown }
            | undefined;
          if (
            context !== undefined &&
            (!context ||
              typeof context !== "object" ||
              Array.isArray(context) ||
              Object.keys(context).some(
                (key) => !["text", "image"].includes(key),
              ) ||
              (context.text !== undefined &&
                (typeof context.text !== "string" ||
                  context.text.length > 12000)) ||
              (context.image !== undefined &&
                (typeof context.image !== "string" ||
                  !context.image.startsWith("data:image/") ||
                  context.image.length > 12000000)) ||
              (!(typeof context.text === "string" && context.text.trim()) &&
                !context.image))
          ) {
            throw new Error(t("fcboard.invalid_ai_command_please_try_again"));
          }
          const result = await createQuiz(
            args.prompt,
            signal,
            context as { text?: string; image?: string } | undefined,
          );
          return {
            title: result.title,
            count: result.questions.length,
            ...(result.errors?.length ? { errors: result.errors } : {}),
          };
        },
      ),
      classroomCommands.register(
        "quiz.inspect",
        "Inspect the selected or most recent quiz; zero-based args.index reads an actual question.",
        (args) => {
          const quiz = currentRecord()?.quiz;
          if (!quiz) {
            throw new Error(t("fcboard.generate_a_quiz_first"));
          }
          if (args.index === undefined) {
            return {
              title: quiz.title,
              count: quiz.questions.length,
              sources: quiz.sources,
            };
          }
          if (
            typeof args.index !== "number" ||
            !Number.isInteger(args.index) ||
            args.index < 0 ||
            args.index >= quiz.questions.length
          ) {
            throw new Error(t("fcboard.invalid_quiz_count"));
          }
          return quiz.questions[args.index];
        },
      ),
      classroomCommands.register(
        "quiz.open",
        "Open a completed quiz. Optional args.id selects its saved record; otherwise reopen the active or latest completed quiz.",
        (args) => {
          const record =
            typeof args.id === "string"
              ? records.current.get(args.id)
              : currentRecord()?.status === "completed"
              ? currentRecord()
              : [...records.current.values()]
                  .filter((record) => record.status === "completed")
                  .sort((a, b) => b.createdAt - a.createdAt)[0];
          if (!record) {
            throw new Error(t("fcboard.generate_a_quiz_first"));
          }
          const quiz = showRecord(record.id);
          return { title: quiz.title, count: quiz.questions.length };
        },
      ),
      classroomCommands.context("quiz", () => ({
        open: quizOpen,
        libraryOpen,
        generating: currentRecord()?.status === "generating",
        title: currentRecord()?.quiz?.title,
        count: currentRecord()?.quiz?.questions.length,
        error: currentRecord()?.error || undefined,
      })),
    ];
    return () => registrations.forEach((stop) => stop());
  });

  const visible = views.find((record) => record.id === activeId);
  return (
    <Suspense fallback={null}>
      {libraryOpen && (
        <QuizLibrary
          open={captureCount === 0}
          records={views}
          loading={loading}
          exporting={exporting}
          error={storageError}
          onClose={() => setLibraryOpen(false)}
          onNew={() => {
            setLibraryOpen(false);
            setAsking(true);
          }}
          onOpen={showRecord}
          onCancel={cancelRecords}
          onDelete={removeRecords}
          onExport={(ids) => {
            void exportRecords(ids);
          }}
        />
      )}
      {composerRequested && (
        <QuizComposer
          open={asking}
          onClose={() => setAsking(false)}
          onLibrary={() => {
            setAsking(false);
            setLibraryOpen(true);
          }}
          onSubmit={(prompt, type, title, bank) => {
            setAsking(false);
            void createQuiz(
              prompt,
              new AbortController().signal,
              undefined,
              type,
              title,
              bank,
            ).catch(() => {});
          }}
        />
      )}
      {visible?.quiz && (
        <QuizPanel
          open={quizOpen && captureCount === 0}
          quiz={visible.quiz}
          error={visible.error}
          onRetryImage={(id) => {
            void retryImage(visible.id, id);
          }}
          onClose={() => {
            setQuizOpen(false);
            setLibraryOpen(true);
          }}
        />
      )}
    </Suspense>
  );
};
