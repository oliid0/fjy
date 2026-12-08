import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";
import { fullscreenIcon } from "@fcboard/fcboard/components/icons";

import { liveVideoSourceStyle, paintLiveVideo } from "./liveVideo";
import { timestamp } from "./recording";
import { isStoredRecordingTrack, recordingBridge } from "./recordingBridge";

import type { CSSProperties } from "react";
import type { Recording } from "./recording";
import type { RecordingTrack } from "./recordingBridge";

const useMediaUrl = (blob?: RecordingTrack) => {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) {
      setUrl(undefined);
      return;
    }
    if (isStoredRecordingTrack(blob)) {
      let active = true;
      void recordingBridge
        .storedUri({
          storedId: blob.storedId,
          size: blob.size,
          mime: blob.type,
        })
        .then(({ uri }) => {
          if (active) {
            setUrl(Capacitor.convertFileSrc(uri));
          }
        })
        .catch(() => {
          if (active) {
            setUrl(undefined);
          }
        });
      return () => {
        active = false;
      };
    }
    const value = URL.createObjectURL(blob);
    setUrl(value);
    return () => URL.revokeObjectURL(value);
  }, [blob]);
  return url;
};

export function RecordingThumbnail({ recording }: { recording: Recording }) {
  const url = useMediaUrl(recording.thumbnail ? undefined : recording.blob);
  return (
    <span className="fc-recording-thumbnail" aria-hidden="true">
      {recording.thumbnail ? (
        <img src={recording.thumbnail} alt="" />
      ) : (
        <video src={url} preload="metadata" muted playsInline />
      )}
      <time>{timestamp(recording.duration)}</time>
    </span>
  );
}

export const RecordingSkipIcon = ({
  seconds,
  back = false,
}: {
  seconds: number;
  back?: boolean;
}) => (
  <svg viewBox="0 0 32 32" aria-hidden="true">
    <g
      transform={back ? "translate(32) scale(-1 1)" : undefined}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M16 5a11 11 0 1 0 8 3.45M16 1.5l5 3.5-5 3.5" />
    </g>
    <text
      x="16"
      y="21"
      textAnchor="middle"
      fill="currentColor"
      fontSize="10"
      fontWeight="700"
    >
      {seconds}
    </text>
  </svg>
);
export const RecordingPlayIcon = ({
  playing = false,
}: {
  playing?: boolean;
}) => (
  <svg viewBox="0 0 32 32" aria-hidden="true">
    {playing ? (
      <path
        d="M12 7v18m8-18v18"
        fill="none"
        stroke="currentColor"
        strokeWidth="5"
        strokeLinecap="round"
      />
    ) : (
      <path
        d="M9 6a2 2 0 0 1 3-1.7l16 10a2 2 0 0 1 0 3.4l-16 10A2 2 0 0 1 9 26Z"
        fill="currentColor"
      />
    )}
  </svg>
);

export const RecordingPlayback = ({
  recording,
  preview,
  camera,
  paused,
  elapsed,
  cue,
  positionReader,
}: {
  recording?: Recording;
  preview?: MediaStream;
  camera?: MediaStream;
  paused: boolean;
  elapsed: number;
  cue?: { time: number };
  positionReader?: React.MutableRefObject<(() => Promise<number>) | undefined>;
}) => {
  const primary = useRef<HTMLMediaElement | null>(null);
  useEffect(() => {
    if (!positionReader) {
      return;
    }
    positionReader.current = async () => primary.current?.currentTime || 0;
    return () => {
      positionReader.current = undefined;
    };
  }, [positionReader]);
  const secondary = useRef<HTMLVideoElement>(null);
  const mainCanvas = useRef<HTMLCanvasElement>(null);
  const cameraCanvas = useRef<HTMLCanvasElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [swapped, setSwapped] = useState(false);
  const [primaryRatio, setPrimaryRatio] = useState(16 / 9);
  const [secondaryRatio, setSecondaryRatio] = useState(16 / 9);
  const mainRatio = swapped ? secondaryRatio : primaryRatio;
  const insetRatio = swapped ? primaryRatio : secondaryRatio;
  const readRatio = (
    video: HTMLVideoElement,
    setRatio: (value: number) => void,
  ) => {
    if (video.videoWidth && video.videoHeight) {
      setRatio(video.videoWidth / video.videoHeight);
    }
  };
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [full, setFull] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const controlsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const [error, setError] = useState("");
  const url = useMediaUrl(recording?.blob);
  const cameraUrl = useMediaUrl(recording?.cameraBlob);
  const audio = recording?.mode === "audio" || (!recording && !preview);
  const pair = !!(camera || cameraUrl);
  const duration = recording?.duration || 0;
  const skip = audio ? 15 : 10;
  const showControls = (running: boolean) => {
    clearTimeout(controlsTimer.current);
    setControlsVisible(true);
    if (recording && !audio && running) {
      controlsTimer.current = setTimeout(() => setControlsVisible(false), 2800);
    }
  };
  useEffect(() => () => clearTimeout(controlsTimer.current), []);
  const seek = (time: number) => {
    const media = primary.current;
    if (!media || !recording) {
      return;
    }
    const next = Math.min(duration, Math.max(0, time));
    try {
      showControls(playing);
      media.currentTime = next;
      if (secondary.current && cameraUrl) {
        secondary.current.currentTime = next;
      }
      setPosition(next);
    } catch {
      setError(t("fcboard.recording_playback"));
    }
  };
  useEffect(() => {
    if (!preview || !primary.current) {
      return;
    }
    const media = primary.current;
    const inset = secondary.current;
    const surface = mainCanvas.current;
    const companion = cameraCanvas.current;
    media.srcObject = preview;
    const stopMain =
      surface && media instanceof HTMLVideoElement
        ? paintLiveVideo(media, surface)
        : undefined;
    if (inset && camera) {
      inset.srcObject = camera;
    }
    const stopCamera =
      inset && companion && camera
        ? paintLiveVideo(inset, companion)
        : undefined;
    return () => {
      stopMain?.();
      stopCamera?.();
      media.srcObject = null;
      if (inset) {
        inset.srcObject = null;
      }
    };
  }, [preview, camera]);
  useEffect(() => {
    if (cue) {
      seek(cue.time);
    }
    // A new cue object is emitted even when the user selects the same line.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cue]);
  useEffect(() => {
    const change = () => setFull(document.fullscreenElement === panel.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);

  const sync = (run?: boolean, forceSeek = false) => {
    const master = primary.current;
    const inset = secondary.current;
    if (!master) {
      return;
    }
    setPosition(master.currentTime);
    setPlaying(!master.paused && !master.ended);
    if (!inset || !recording || inset.readyState < 1) {
      return;
    }
    if (forceSeek || Math.abs(inset.currentTime - master.currentTime) > 0.3) {
      inset.currentTime = master.currentTime;
    }
    if (run && inset.paused) {
      void inset
        .play()
        .catch(() =>
          setError(t("fcboard.recording_failed_check_storage_and_permissions")),
        );
    } else if (run === false) {
      inset.pause();
    }
  };

  const toggle = () => {
    const media = primary.current;
    if (!media) {
      return;
    }
    if (media.paused) {
      if (media.ended) {
        seek(0);
      }
      void media
        .play()
        .catch(() =>
          setError(t("fcboard.recording_failed_check_storage_and_permissions")),
        );
    } else {
      media.pause();
    }
  };
  const toggleFullscreen = async () => {
    if (document.fullscreenElement === panel.current) {
      await document.exitFullscreen?.();
      return;
    }
    if (full) {
      setFull(false);
      return;
    }
    try {
      if (panel.current?.requestFullscreen) {
        await panel.current.requestFullscreen();
      } else {
        setFull(true);
      }
    } catch {
      setFull(true);
    }
  };
  const attributes = {
    ref: (node: HTMLMediaElement | null) => {
      primary.current = node;
    },
    src: url,
    preload: "metadata",
    onLoadedMetadata: () => {
      if (cue) {
        seek(cue.time);
      }
    },
    onPlaying: () => {
      sync(true);
      showControls(true);
    },
    onPause: () => {
      sync(false);
      showControls(false);
    },
    onEnded: () => {
      sync(false);
      showControls(false);
    },
    onWaiting: () => sync(false),
    onSeeked: () => sync(playing, true),
    onTimeUpdate: () => sync(),
    onError: () =>
      setError(t("fcboard.recording_failed_check_storage_and_permissions")),
  };
  const playbackButtons = (
    <div className="fc-recording-playback-buttons">
      <button
        type="button"
        onClick={() => seek(position - skip)}
        aria-label={t(
          audio ? "fcboard.recordingRewindAudio" : "fcboard.recordingRewind",
        )}
      >
        <RecordingSkipIcon seconds={skip} back />
      </button>
      <button
        type="button"
        data-playback-main
        onClick={toggle}
        aria-label={t(playing ? "fcboard.media_pause" : "fcboard.media_play")}
      >
        <RecordingPlayIcon playing={playing} />
      </button>
      <button
        type="button"
        onClick={() => seek(position + skip)}
        aria-label={t(
          audio ? "fcboard.recordingForwardAudio" : "fcboard.recordingForward",
        )}
      >
        <RecordingSkipIcon seconds={skip} />
      </button>
    </div>
  );
  return (
    <div
      ref={panel}
      className="fc-recording-player"
      data-audio={audio || undefined}
      data-video-controls={
        recording && !audio ? String(controlsVisible) : undefined
      }
      data-player-fullscreen={full || undefined}
      onKeyDown={(event) => {
        if (full && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          void toggleFullscreen();
        }
      }}
    >
      {audio ? (
        recording && <audio {...attributes} />
      ) : (
        <div
          className="fc-recording-video-pair"
          data-swapped={swapped || undefined}
          style={
            {
              "--fc-recording-ratio": mainRatio,
              "--fc-recording-inset-ratio": insetRatio,
              "--fc-recording-inset-width": `${Math.min(
                30,
                (36 * insetRatio) / mainRatio,
              )}%`,
            } as CSSProperties
          }
        >
          <video
            className={recording ? "fc-recording-primary" : undefined}
            {...attributes}
            onLoadedMetadata={(event) => {
              attributes.onLoadedMetadata();
              readRatio(event.currentTarget, setPrimaryRatio);
            }}
            onResize={(event) =>
              readRatio(event.currentTarget, setPrimaryRatio)
            }
            style={!recording ? liveVideoSourceStyle : undefined}
            poster={recording?.thumbnail}
            muted={!recording}
            autoPlay={!recording}
            playsInline
            onClick={
              recording
                ? () => {
                    if (playing && controlsVisible) {
                      clearTimeout(controlsTimer.current);
                      setControlsVisible(false);
                    } else {
                      showControls(playing);
                    }
                  }
                : undefined
            }
          />
          {!recording && (
            <canvas className="fc-recording-primary" ref={mainCanvas} />
          )}
          {pair && (
            <>
              <video
                className={recording ? "fc-recording-secondary" : undefined}
                ref={secondary}
                src={cameraUrl}
                muted
                autoPlay={!recording}
                playsInline
                preload="metadata"
                onLoadedMetadata={(event) => {
                  readRatio(event.currentTarget, setSecondaryRatio);
                  sync(playing, true);
                }}
                onResize={(event) =>
                  readRatio(event.currentTarget, setSecondaryRatio)
                }
                onError={attributes.onError}
                style={!recording ? liveVideoSourceStyle : undefined}
              />
              {!recording && (
                <canvas className="fc-recording-secondary" ref={cameraCanvas} />
              )}
              <button
                type="button"
                className="fc-recording-swap"
                aria-label={t("fcboard.swap_recording_views")}
                onClick={() => {
                  setSwapped(!swapped);
                  showControls(playing);
                }}
              />
            </>
          )}
        </div>
      )}
      {recording ? (
        <div
          className="fc-recording-transport"
          role="group"
          aria-label={t("fcboard.recording_playback")}
        >
          {!audio && (
            <>
              {playbackButtons}
              <button
                className="fc-recording-fullscreen"
                type="button"
                aria-label={t(
                  full ? "fcboard.media_exit_fullscreen" : "fcboard.fullscreen",
                )}
                onClick={() => void toggleFullscreen()}
              >
                {fullscreenIcon}
              </button>
            </>
          )}
          <div className="fc-recording-timeline">
            <time>{timestamp(position)}</time>
            <input
              aria-label={t("fcboard.media_seek")}
              type="range"
              min={0}
              max={duration}
              step="0.1"
              value={Math.min(position, duration)}
              onChange={(event) => seek(Number(event.target.value))}
            />
            <time>−{timestamp(Math.max(0, duration - position))}</time>
          </div>
          {audio && playbackButtons}
        </div>
      ) : (
        <output className="fc-recording-elapsed">
          <span className="fc-recording-indicator" data-paused={paused} />
          {timestamp(elapsed)}
        </output>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
};
