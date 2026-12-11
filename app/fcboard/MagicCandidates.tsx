import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t, useI18n } from "@fcboard/fcboard/i18n";

import { classroomCommands } from "./commands";
import { magicEmojiCandidates } from "./magicPen";

import "./MagicCandidates.scss";

import type { MagicCandidateInput, MagicChoice } from "./magicPen";

type Request = MagicCandidateInput & {
  id: number;
  error?: string;
  running: boolean;
  candidateController?: AbortController;
  finish: (choice?: MagicChoice) => void;
};

/** p6.s / layout_select_emoji: three columns, explicit selection then Confirm.
 * Independent regions keep their own preview jobs while the picker shows each in order. */
export const MagicCandidates = () => {
  useI18n();
  const [requests, setRequests] = useState<Request[]>([]);
  const [selection, setSelection] = useState<{
    id: number;
    value: MagicChoice;
  }>();
  const dialog = useRef<HTMLDivElement>(null);
  const active = requests[0];
  useEffect(() => {
    const pending = new Map<number, Request>();
    let sequence = 0;
    const publish = () => setRequests([...pending.values()]);
    const unregister = classroomCommands.register(
      "magic.candidates",
      "@internal",
      (args) => {
        const input = args as unknown as MagicCandidateInput;
        if (
          !(input.signal instanceof AbortSignal) ||
          !input.bounds ||
          ![
            input.bounds.left,
            input.bounds.top,
            input.bounds.right,
            input.bounds.bottom,
          ].every(Number.isFinite) ||
          !Array.isArray(input.candidates) ||
          (input.loadCandidates !== undefined &&
            typeof input.loadCandidates !== "function")
        ) {
          throw new Error("Invalid magic candidates");
        }
        input.signal.throwIfAborted();
        if (pending.size >= 8) {
          throw new Error(t("fcboard.local_queue_full"));
        }
        return new Promise<MagicChoice>((resolve, reject) => {
          const id = ++sequence;
          const abort = () => job.finish();
          const job: Request = {
            ...input,
            id,
            candidates: magicEmojiCandidates(input.candidates),
            running: !!input.loadCandidates,
            finish: (choice) => {
              if (!pending.delete(id)) {
                return;
              }
              input.signal.removeEventListener("abort", abort);
              job.candidateController?.abort();
              publish();
              if (choice) {
                resolve(choice);
              } else {
                reject(
                  new DOMException("Magic choice cancelled", "AbortError"),
                );
              }
            },
          };
          pending.set(id, job);
          input.signal.addEventListener("abort", abort, { once: true });
          publish();
          if (input.loadCandidates) {
            const candidateController = new AbortController();
            job.candidateController = candidateController;
            void Promise.resolve()
              .then(() => {
                candidateController.signal.throwIfAborted();
                return input.loadCandidates!(candidateController.signal);
              })
              .then((candidates) => {
                if (pending.has(id) && !input.signal.aborted) {
                  job.candidates = magicEmojiCandidates(candidates);
                  publish();
                }
              })
              .catch((error) => {
                if (pending.has(id) && !candidateController.signal.aborted) {
                  job.error =
                    error instanceof Error ? error.message : String(error);
                }
              })
              .finally(() => {
                if (pending.has(id)) {
                  job.running = false;
                  publish();
                }
              });
          }
        });
      },
    );
    const invalidate = classroomCommands.onInvalidate(() =>
      [...pending.values()].forEach((request) => request.finish()),
    );
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && pending.size) {
        event.stopPropagation();
        pending.values().next().value?.finish();
      }
    };
    window.addEventListener("keydown", escape);
    return () => {
      [...pending.values()].forEach((request) => request.finish());
      unregister();
      invalidate();
      window.removeEventListener("keydown", escape);
    };
  }, []);
  const open = !!active;
  useEffect(() => {
    if (!open) {
      return;
    }
    const publish = () => setRequests((current) => [...current]);
    const viewport = window.visualViewport;
    window.addEventListener("resize", publish);
    viewport?.addEventListener("resize", publish);
    viewport?.addEventListener("scroll", publish);
    document.addEventListener("fullscreenchange", publish);
    return () => {
      window.removeEventListener("resize", publish);
      viewport?.removeEventListener("resize", publish);
      viewport?.removeEventListener("scroll", publish);
      document.removeEventListener("fullscreenchange", publish);
    };
  }, [open]);
  useEffect(() => {
    dialog.current?.focus({ preventScroll: true });
  }, [active?.id]);
  if (!active) {
    return null;
  }
  const chosen = selection?.id === active.id ? selection.value : undefined;
  const host = document.fullscreenElement || document.body;
  const viewport = window.visualViewport;
  const x = viewport?.offsetLeft ?? 0;
  const y = viewport?.offsetTop ?? 0;
  const right = x + (viewport?.width ?? innerWidth);
  let bottom = y + (viewport?.height ?? innerHeight);
  const width = Math.min(464 * 0.67, Math.max(0, right - x - 16));
  const beside = active.bounds.right + 20 * 0.67;
  const left = Math.max(
    x + 8,
    Math.min(
      beside + width <= right - 8
        ? beside
        : active.bounds.left - width - 20 * 0.67,
      right - width - 8,
    ),
  );
  for (const bar of host.querySelectorAll(".fc-unified-toolbar")) {
    const rect = bar.getBoundingClientRect();
    if (
      rect.height > 0 &&
      rect.top > y &&
      rect.top < bottom &&
      rect.left < left + width &&
      rect.right > left &&
      getComputedStyle(bar).visibility !== "hidden"
    ) {
      bottom = rect.top;
    }
  }
  const height = Math.min(560 * 0.67, Math.max(0, bottom - y - 16));
  return createPortal(
    <div
      ref={dialog}
      className="fc-magic-candidates"
      role="dialog"
      aria-label={t("fcboard.magic_pen")}
      tabIndex={-1}
      data-prevent-outside-click
      onPointerDown={(event) => event.stopPropagation()}
      style={{
        left,
        top: Math.max(y + 8, Math.min(active.bounds.top, bottom - height - 8)),
        width,
        height,
      }}
    >
      <div
        className="fc-magic-grid"
        role="group"
        aria-label={t("fcboard.magic_pen")}
      >
        {!active.running && !active.candidates.length && (
          <span role={active.error ? "alert" : "status"}>
            {active.error ||
              t("fcboard.no_content_recognized_select_the_area_again")}
          </span>
        )}
        {active.candidates.map((text) => (
          <button
            key={text}
            type="button"
            aria-label={text}
            aria-pressed={chosen?.kind === "emoji" && chosen.text === text}
            onClick={() =>
              setSelection({ id: active.id, value: { kind: "emoji", text } })
            }
          >
            <span className="fc-magic-emoji">{text}</span>
          </button>
        ))}
      </div>
      <footer>
        <button type="button" onClick={() => active.finish()}>
          {t("buttons.cancel")}
        </button>
        <button
          type="button"
          disabled={!chosen}
          onClick={() => chosen && active.finish(chosen)}
        >
          {t("buttons.confirm")}
        </button>
      </footer>
    </div>,
    host,
  );
};
