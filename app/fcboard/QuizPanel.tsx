import { useCallback, useEffect, useRef } from "react";
import { t } from "@fcboard/fcboard/i18n";

import { MediaPanel } from "./MediaPanel";
import { quizDocument, quizUpdate } from "./quiz";

import type { Quiz } from "./quiz";

export const QuizPanel = ({
  quiz,
  error,
  onClose,
  onRetryImage,
  open = true,
}: {
  open?: boolean;
  quiz: Quiz;
  error?: string;
  onClose: () => void;
  onRetryImage?: (id: string) => void;
}) => {
  const iframe = useRef<HTMLIFrameElement>(null);
  const documentValue = useRef({ identity: "", channel: "", html: "" });
  const sent = useRef<Quiz | undefined>(undefined);
  const identity = quiz.id || quiz.title;
  if (documentValue.current.identity !== identity) {
    const channel = crypto.randomUUID();
    documentValue.current = {
      identity,
      channel,
      html: quizDocument(quiz, channel),
    };
    sent.current = undefined;
  }
  const sync = useCallback(
    (full = false) => {
      iframe.current?.contentWindow?.postMessage(
        {
          type: "quiz-progress",
          channel: documentValue.current.channel,
          ...quizUpdate(quiz, full ? undefined : sent.current),
        },
        "*",
      );
      sent.current = quiz;
    },
    [quiz],
  );
  useEffect(() => sync(), [sync]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (
        event.source === iframe.current?.contentWindow &&
        event.data?.type === "quiz-retry-image" &&
        event.data.channel === documentValue.current.channel &&
        typeof event.data.id === "string"
      ) {
        onRetryImage?.(event.data.id);
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [onRetryImage]);
  return (
    <MediaPanel
      title={t("fcboard.quizForm.results")}
      onClose={onClose}
      visible={open}
      className="fc-quiz-panel"
      width={760}
      height={680}
    >
      {error && (
        <div role="alert" className="fc-quiz-panel-error">
          {error}
        </div>
      )}
      <iframe
        ref={iframe}
        title={quiz.title}
        srcDoc={documentValue.current.html}
        onLoad={() => sync(true)}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        style={{ flex: 1, width: "100%", border: 0, minHeight: 0 }}
      />
    </MediaPanel>
  );
};
