import { useEffect, useRef, useState } from "react";
import { t, useI18n } from "@fcboard/fcboard/i18n";

import { timestamp } from "./recording";
import { askRecording } from "./recordingQuestions";
import { currentSettings } from "./settings";

import type { Recording } from "./recording";
import type { RecordingTurn } from "./recordingQuestions";

export const RecordingChat = ({
  item,
  hasKey,
  readPosition,
  seek,
}: {
  item: Recording;
  hasKey: boolean;
  readPosition: () => Promise<number>;
  seek: (time: number) => void;
}) => {
  const { langCode } = useI18n();
  const [turns, setTurns] = useState<RecordingTurn[]>([]);
  const [question, setQuestion] = useState("");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  const messages = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const frames = useRef(new Map<string, string>());

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    const view = messages.current;
    if (view && follow.current) {
      view.scrollTop = view.scrollHeight;
    }
  }, [turns.length, draft]);

  const send = async () => {
    const content = question.trim();
    if (!hasKey || !content || request.current) {
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const deadline = setTimeout(
      () =>
        controller.abort(
          new Error(
            t(
              "fcboard.ai_request_timed_out_check_your_connection_or_try_again_later",
            ),
          ),
        ),
      120000,
    );
    const next: RecordingTurn[] = [...turns, { role: "user", content }];
    follow.current = true;
    setTurns(next);
    setQuestion("");
    setError("");
    setDraft("");
    setPending(true);
    try {
      const position = Math.min(
        item.duration,
        await readPosition().catch(() => 0),
      );
      controller.signal.throwIfAborted();
      const answer = await askRecording({
        item,
        turns: next.slice(-13),
        position,
        language: langCode,
        settings: currentSettings(),
        signal: controller.signal,
        onText: setDraft,
        frames: frames.current,
      });
      setTurns([...next, { role: "assistant", content: answer }]);
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === "AbortError")) {
        setError(failure instanceof Error ? failure.message : String(failure));
        setQuestion(content);
        setTurns(turns);
      }
    } finally {
      clearTimeout(deadline);
      request.current = undefined;
      setDraft("");
      setPending(false);
    }
  };
  const answer = (value: string) =>
    value.split(/(\[\d+:\d{2}\])/g).map((part, index) => {
      const match = /^\[(\d+):(\d{2})\]$/.exec(part);
      const time = match ? Number(match[1]) * 60 + Number(match[2]) : -1;
      return time >= 0 && time <= item.duration ? (
        <button
          className="fc-recording-chat-time"
          type="button"
          key={index}
          onClick={() => seek(time)}
        >
          {timestamp(time)}
        </button>
      ) : (
        part
      );
    });
  return (
    <section
      className="fc-recording-chat"
      aria-label={t("fcboard.recordingQuestions")}
    >
      <div
        className="fc-recording-chat-content"
        ref={messages}
        role="log"
        onScroll={({ currentTarget: view }) => {
          follow.current =
            view.scrollHeight - view.clientHeight - view.scrollTop < 16;
        }}
      >
        {!turns.length && (
          <p>
            {t(
              hasKey
                ? "fcboard.recordingQuestionsHint"
                : "fcboard.recordingSummaryKey",
            )}
          </p>
        )}
        {turns.map((turn, index) => (
          <p key={index} data-role={turn.role}>
            {turn.role === "assistant" ? answer(turn.content) : turn.content}
          </p>
        ))}
        {pending && (
          <p data-role="assistant">
            {draft ? answer(draft) : t("fcboard.processing")}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <input
          aria-label={t("fcboard.recordingQuestions")}
          placeholder={t("fcboard.recordingQuestions")}
          value={question}
          maxLength={2000}
          disabled={!hasKey || pending}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <button type="submit" disabled={!hasKey || pending || !question.trim()}>
          {t("fcboard.recordingAsk")}
        </button>
      </form>
    </section>
  );
};
