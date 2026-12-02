import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";
import {
  playerPlayIcon,
  playerStopFilledIcon,
  settingsIcon,
  fullscreenIcon,
  resetZoom,
} from "@fcboard/fcboard/components/icons";

import {
  defaultTimer,
  timerResourceId,
} from "@fcboard/fcboard/interactiveHtml";

import { ResourceWindow } from "@fcboard/fcboard/components/ResourceWindow";

import { newElementWith, CaptureUpdateAction } from "@fcboard/element";

import type { InteractiveResourceFrameProps } from "@fcboard/fcboard/components/InteractiveResourceFrame";
import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import type { TimerState } from "@fcboard/fcboard/interactiveHtml";

import { classroomCommands } from "./commands";
import { TimerWheel } from "./TimerWheel";

/** TimerFloatingService: remaining = saved time - (wall clock - start), not interval ticks. */
export const timerValue = (
  state: { elapsed: number; started: number | null },
  now = Date.now(),
) =>
  state.elapsed +
  (state.started === null ? 0 : Math.max(0, now - state.started));
const advanceTimer = (
  previous: TimerState,
  args: Record<string, unknown>,
): TimerState => {
  const action = args.action ?? "open";
  if (
    !["open", "close", "read", "start", "pause", "reset", "configure"].includes(
      String(action),
    ) ||
    (args.seconds !== undefined &&
      (typeof args.seconds !== "number" ||
        !Number.isFinite(args.seconds) ||
        args.seconds < 1 ||
        args.seconds > 359999)) ||
    (args.muted !== undefined && typeof args.muted !== "boolean")
  ) {
    throw new Error(t("fcboard.invalid_style_parameters"));
  }
  const clock = Date.now();

  let next = { ...previous };
  if (args.seconds !== undefined) {
    next = {
      ...next,
      duration: Number(args.seconds) * 1000,
      elapsed: 0,
      started: null,
    };
  }
  if (typeof args.muted === "boolean") {
    next.muted = args.muted;
  }
  if (action === "start" && next.started === null) {
    next.started = clock;
    if (next.elapsed >= next.duration) {
      next.elapsed = 0;
    }
  }
  if (action === "pause") {
    next.elapsed = Math.min(next.duration, timerValue(next, clock));
    next.started = null;
  }
  if (action === "reset" || action === "close") {
    next.elapsed = 0;
    next.started = null;
  }
  return next;
};
export const ToolTimer = ({ api }: { api: FcboardImperativeAPI }) => {
  const act = useCallback(
    async (args: Record<string, unknown>) => {
      const selected = api.getAppState().selectedElementIds;
      const timers = api
        .getSceneElements()
        .filter(
          (item) =>
            item.customData?.fcInteractiveResource?.id === timerResourceId,
        );
      const object = timers.find((item) => selected[item.id]) ?? timers.at(-1);
      const resource = object?.customData?.fcInteractiveResource;
      const timer = advanceTimer(resource?.timer ?? defaultTimer, args);
      if (args.action === "close") {
        if (object) {
          api.updateScene({
            elements: api
              .getSceneElementsIncludingDeleted()
              .map((item) =>
                item.id === object.id
                  ? newElementWith(item, { isDeleted: true })
                  : item,
              ),
            captureUpdate: CaptureUpdateAction.IMMEDIATELY,
          });
        }
      } else if (args.action !== "read") {
        if (object) {
          api.updateScene({
            elements: api.getSceneElementsIncludingDeleted().map((item) =>
              item.id === object.id
                ? newElementWith(item, {
                    customData: {
                      ...item.customData,
                      fcInteractiveResource: { ...resource, timer },
                    },
                  })
                : item,
            ),
            captureUpdate: CaptureUpdateAction.IMMEDIATELY,
          });
        } else {
          await classroomCommands.execute({
            name: "canvas.resource",
            args: {
              resource: {
                id: timerResourceId,
                title: t("fcboard.timer"),
                html: "",
                timer,
              },
            },
          });
        }
      }
      const remaining = Math.max(0, timer.duration - timerValue(timer)) / 1000;
      return {
        ...timer,
        remaining,
        running: timer.started !== null && remaining > 0,
      };
    },
    [api],
  );
  useEffect(
    () =>
      classroomCommands.register(
        "tools.timer",
        "Built-in countdown. args.action=open|close|read|start|pause|reset|configure; seconds=1..359999, muted=boolean. Continues while other board tools are used.",
        act,
        {
          parameters: {
            type: "object",
            properties: {
              action: {
                type: "string",
                enum: [
                  "open",
                  "close",
                  "read",
                  "start",
                  "pause",
                  "reset",
                  "configure",
                ],
              },
              seconds: { type: "number", minimum: 1, maximum: 359999 },
              muted: { type: "boolean" },
            },
            additionalProperties: false,
          },
          returns:
            "{duration,elapsed,started,remaining,running,muted}: actual timer state; duration/elapsed in ms, remaining in seconds",
        },
      ),
    [act],
  );
  return null;
};
export const TimerObject = ({
  resource,
  window: frame,
  onResourceChange,
}: InteractiveResourceFrameProps) => {
  const [full, setFull] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const change = () => setFull(document.fullscreenElement === panel.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  const [compact, setCompact] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState([0, 1, 0]);
  const [interaction, setInteraction] = useState(0);
  const reveal = useCallback(() => {
    setCompact(false);
    setInteraction((value) => value + 1);
  }, []);
  const state = resource.timer ?? defaultTimer;
  const persist = useRef(onResourceChange);
  persist.current = onResourceChange;
  const current = useRef(state);
  current.current = state;
  const [now, setNow] = useState(Date.now);
  const sound = useRef<AudioContext | undefined>(undefined);
  const unlockSound = () => {
    if (typeof AudioContext === "undefined") {
      return;
    }
    sound.current ??= new AudioContext();
    void sound.current.resume().catch(() => {});
  };
  useEffect(
    () => () => {
      void sound.current?.close();
    },
    [],
  );
  useEffect(() => {
    if (state.started === null) {
      return;
    }
    const tick = () => {
      const clock = Date.now();
      setNow(clock);
      if (timerValue(current.current, clock) >= current.current.duration) {
        const next = {
          ...current.current,
          elapsed: current.current.duration,
          started: null,
        };
        current.current = next;
        persist.current?.({ ...resource, timer: next });
      }
    };
    tick();
    const id = window.setInterval(tick, 100);
    return () => clearInterval(id);
  }, [state.started, resource]);
  // TimerFloatingService.mCountdownTone rings immediately and every minute until stopped.
  useEffect(() => {
    const audio = sound.current;
    if (
      state.started !== null ||
      state.elapsed < state.duration ||
      state.muted ||
      audio?.state !== "running"
    ) {
      return;
    }
    const active = new Set<OscillatorNode>();
    const ring = () => {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.frequency.value = 880;
      gain.gain.setValueAtTime(0.12, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 1.5);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.onended = () => {
        active.delete(oscillator);
        oscillator.disconnect();
        gain.disconnect();
      };
      active.add(oscillator);
      oscillator.start();
      oscillator.stop(audio.currentTime + 1.5);
    };
    ring();
    const repeat = window.setInterval(ring, 60000);
    return () => {
      clearInterval(repeat);
      active.forEach((oscillator) => oscillator.stop());
    };
  }, [state.started, state.elapsed, state.duration, state.muted]);
  // TimerFloatingService.vanish: 5s after start, otherwise 7s; tapping restores controls.
  useEffect(() => {
    if (full || editing) {
      return;
    }
    const timer = setTimeout(
      () => setCompact(true),
      state.started === null ? 7000 : 5000,
    );
    return () => clearTimeout(timer);
  }, [full, editing, state.started, interaction]);
  const act = (args: Record<string, unknown>) => {
    const next = advanceTimer(current.current, args);
    current.current = next;
    onResourceChange?.({ ...resource, timer: next });
    setNow(Date.now());
    reveal();
    if (args.action === "start") {
      setEditing(false);
    }
  };
  const seconds = Math.ceil(
    Math.max(0, state.duration - timerValue(state, now)) / 1000,
  );
  const text = [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  if (!frame) {
    return null;
  }
  const setTime = () => {
    const remaining = Math.ceil(
      Math.max(0, current.current.duration - timerValue(current.current)) /
        1000,
    );
    act({ action: "pause" });
    setDraft([
      Math.min(23, Math.floor(remaining / 3600)),
      Math.floor(remaining / 60) % 60,
      remaining % 60,
    ]);
    setEditing(true);
  };
  return (
    <div className="fc-timer-object" ref={panel}>
      {full ? (
        <section
          className="fc-timer-full"
          role="dialog"
          aria-label={t("fcboard.timer")}
          tabIndex={0}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => {
            void document.exitFullscreen();
            reveal();
          }}
          onKeyDown={(event) => {
            if (["Escape", "Enter", " "].includes(event.key)) {
              event.preventDefault();
              event.stopPropagation();
              void document.exitFullscreen();
              reveal();
            }
          }}
        >
          <output
            role="timer"
            style={{ color: seconds < 5 ? "#ff0000" : "#ffffff" }}
          >
            {text}
          </output>
        </section>
      ) : (
        <ResourceWindow
          {...frame}
          title={resource.title}
          dragIcon={<span>{resource.title}</span>}
        >
          {(drag) => (
            <div
              className={`fc-native-timer ${
                compact && !editing ? "is-compact" : ""
              } ${editing ? "is-editing" : ""}`}
            >
              {(!compact || editing) && (
                <header>
                  {drag}
                  <button
                    type="button"
                    className="fc-timer-mute"
                    aria-label={t("fcboard.timer_mute")}
                    aria-pressed={state.muted}
                    onClick={() =>
                      act({ action: "configure", muted: !state.muted })
                    }
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      aria-hidden="true"
                    >
                      <path d="M10 5 5 9H2v6h3l5 4z" />
                      {state.muted ? (
                        <path d="m15 9 6 6m0-6-6 6" />
                      ) : (
                        <path d="M14 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />
                      )}
                    </svg>
                  </button>
                  <button
                    type="button"
                    aria-label={t("buttons.close")}
                    onClick={frame.onClose}
                  >
                    ×
                  </button>
                </header>
              )}
              <div
                className="fc-timer-body"
                onPointerDownCapture={reveal}
                onKeyDownCapture={reveal}
              >
                {editing ? (
                  <div
                    className="fc-timer-wheels"
                    role="group"
                    aria-label={t("fcboard.timer_seconds")}
                  >
                    {draft.map((value, index) => (
                      <span key={index}>
                        {index > 0 && <b aria-hidden="true">:</b>}
                        <TimerWheel
                          label={["HH", "MM", "SS"][index]}
                          max={index === 0 ? 23 : 59}
                          value={value}
                          onChange={(next) =>
                            setDraft((previous) =>
                              previous.map((part, position) =>
                                position === index ? next : part,
                              ),
                            )
                          }
                        />
                      </span>
                    ))}
                  </div>
                ) : (
                  <output
                    role="timer"
                    tabIndex={0}
                    onClick={reveal}
                    className="fc-timer-digits"
                    style={{ color: seconds < 5 ? "#ff0000" : undefined }}
                  >
                    {text}
                  </output>
                )}
                {(!compact || editing) && (
                  <div className="fc-timer-actions">
                    <button
                      type="button"
                      aria-label={t(
                        editing ? "fcboard.reset" : "fcboard.settings",
                      )}
                      onClick={editing ? () => setDraft([0, 0, 0]) : setTime}
                    >
                      {editing ? resetZoom : settingsIcon}
                    </button>
                    <button
                      type="button"
                      aria-label={t(
                        state.started === null
                          ? "fcboard.play_tool"
                          : "fcboard.pause_tool",
                      )}
                      disabled={editing && !draft.some(Boolean)}
                      onClick={() => {
                        unlockSound();
                        if (editing) {
                          act({
                            action: "configure",
                            seconds: draft[0] * 3600 + draft[1] * 60 + draft[2],
                          });
                        }
                        act({
                          action: state.started === null ? "start" : "pause",
                        });
                      }}
                    >
                      {state.started === null
                        ? playerPlayIcon
                        : playerStopFilledIcon}
                    </button>
                    {!editing && (
                      <button
                        type="button"
                        aria-label={t("fcboard.fullscreen")}
                        onClick={() => {
                          void panel.current
                            ?.requestFullscreen()
                            .catch(() => {});
                        }}
                      >
                        {fullscreenIcon}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </ResourceWindow>
      )}
    </div>
  );
};
