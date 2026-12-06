import { useEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";

import { Media } from "./builtinNative";
import { prepareRecordingPlayback } from "./recordingExport";
import { RecordingPlayIcon, RecordingSkipIcon } from "./RecordingPlayback";
import { timestamp } from "./recording";

import type { Recording } from "./recording";

export const NativeRecordingPlayback = ({
  recording,
  cue,
  positionReader,
}: {
  recording: Recording;
  cue?: { time: number };
  positionReader?: React.MutableRefObject<(() => Promise<number>) | undefined>;
}) => {
  const frame = useRef<HTMLDivElement>(null);
  const owner = useRef(crypto.randomUUID());
  const request = useRef<AbortController | undefined>(undefined);
  const prepared = useRef<
    Awaited<ReturnType<typeof prepareRecordingPlayback>> | undefined
  >(undefined);
  const active = useRef(false);
  useEffect(() => {
    if (!positionReader) {
      return;
    }
    positionReader.current = async () => {
      if (!active.current) {
        return 0;
      }
      const state = (await Media.action({
        owner: owner.current,
        action: "read",
      })) as { position?: number };
      return state.position || 0;
    };
    return () => {
      positionReader.current = undefined;
    };
  }, [positionReader]);
  const pendingCue = useRef<number | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const video = recording.mode !== "audio";

  const bounds = () => {
    const element = frame.current!;
    const box = element.getBoundingClientRect();
    const scrollArea = element
      .closest(".fc-recording-detail")
      ?.getBoundingClientRect();
    const visible =
      !scrollArea ||
      (box.top >= scrollArea.top - 2 && box.bottom <= scrollArea.bottom + 2);
    return {
      x: box.left,
      y: box.top,
      width: visible ? box.width : 0,
      height: visible ? box.height : 0,
      viewport: innerWidth,
    };
  };

  const open = async (play: boolean) => {
    if (request.current) {
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      if (!prepared.current) {
        const resource = await prepareRecordingPlayback(
          recording,
          controller.signal,
        );
        if (controller.signal.aborted) {
          await resource.close();
          return;
        }
        prepared.current = resource;
      }
      controller.signal.throwIfAborted();
      const id = owner.current;
      await Media.activateRecording({
        id: prepared.current.id,
        owner: id,
        title: recording.title || t("fcboard.recording"),
        video,
        bounds: bounds(),
        labels: {
          play: t("fcboard.media_play"),
          pause: t("fcboard.media_pause"),
          seek: t("fcboard.media_seek"),
          rewind: t(
            video ? "fcboard.recordingRewind" : "fcboard.recordingRewindAudio",
          ),
          forward: t(
            video
              ? "fcboard.recordingForward"
              : "fcboard.recordingForwardAudio",
          ),
          fullscreen: t("fcboard.fullscreen"),
          exitFullscreen: t("fcboard.media_exit_fullscreen"),
          swap: t("fcboard.swap_recording_views"),
        },
      });
      if (controller.signal.aborted) {
        await Media.action({ action: "close", owner: id });
        return;
      }
      active.current = true;
      setLoaded(true);
      const seconds = pendingCue.current;
      if (seconds !== undefined) {
        await Media.action({ owner: id, action: "seek", seconds });
        pendingCue.current = undefined;
      }
      if (play) {
        await Media.action({ owner: id, action: "play" });
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setBusy(false);
      }
    }
  };

  const openLatest = useRef(open);
  openLatest.current = open;

  useEffect(() => {
    if (!cue) {
      return;
    }
    const position = bounds();
    if (!position.height) {
      frame.current?.scrollIntoView?.({
        block: "nearest",
        behavior: "instant",
      });
    }
    const seconds = Math.min(Math.max(0, cue.time), recording.duration);
    if (active.current) {
      void Media.action({
        action: "seek",
        owner: owner.current,
        seconds,
      }).catch((failure) => setError(String(failure)));
    } else {
      pendingCue.current = seconds;
      void open(false);
    }
    // Selection is an explicit event even when the timestamp repeats.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cue]);

  useEffect(() => {
    const id = owner.current;
    const element = frame.current!;
    const listener = Media.addListener("mediaWindow", (event) => {
      if (
        event.owner === id &&
        (event.action === "release" || event.action === "close")
      ) {
        active.current = false;
        setLoaded(false);
      }
    });
    let raf = 0;
    let last = "";
    const schedule = () => {
      if (raf) {
        return;
      }
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!frame.current) {
          return;
        }
        const box = bounds();
        if (!active.current) {
          if (box.width && box.height) {
            void openLatest.current(false);
          }
          return;
        }
        const signature = JSON.stringify(box);
        if (signature !== last) {
          last = signature;
          void Media.place({ owner: id, bounds: box }).catch((failure) =>
            setError(String(failure)),
          );
        }
      });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    const changes = new MutationObserver(schedule);
    const windowElement = element.closest(".fc-recordings");
    if (windowElement) {
      changes.observe(windowElement, {
        attributes: true,
        attributeFilter: ["style"],
      });
    }
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    schedule();
    return () => {
      const inFlight = request.current;
      request.current = undefined;
      inFlight?.abort();
      active.current = false;
      cancelAnimationFrame(raf);
      observer.disconnect();
      changes.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      void listener.then((handle) => handle.remove()).catch(() => {});
      const resource = prepared.current;
      prepared.current = undefined;
      void Media.action({ action: "close", owner: id })
        .catch(() => {})
        .finally(() => resource?.close().catch(() => {}));
    };
  }, []);

  return (
    <div
      ref={frame}
      className={`fc-recording-player fc-native-recording-player ${
        video ? "fc-recording-video-pair" : ""
      }`}
      aria-label={t("fcboard.recording_playback")}
    >
      {!loaded && video && recording.thumbnail && (
        <img
          className="fc-recording-preview-poster"
          src={recording.thumbnail}
          alt=""
        />
      )}
      {!loaded && (
        <div className="fc-recording-native-placeholder">
          <div className="fc-recording-playback-buttons">
            <button
              type="button"
              disabled
              aria-label={t("fcboard.recordingRewind")}
            >
              <RecordingSkipIcon seconds={10} back />
            </button>
            <button
              type="button"
              data-playback-main
              disabled={busy}
              onClick={() => void open(true)}
              aria-label={t("fcboard.media_play")}
            >
              <RecordingPlayIcon />
            </button>
            <button
              type="button"
              disabled
              aria-label={t("fcboard.recordingForward")}
            >
              <RecordingSkipIcon seconds={10} />
            </button>
          </div>
          <div className="fc-recording-timeline">
            <time>{timestamp(0)}</time>
            <progress max={recording.duration || 1} value={0} />
            <time>−{timestamp(recording.duration)}</time>
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
};
