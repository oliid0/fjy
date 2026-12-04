import { useEffect, useState, useRef } from "react";
import TextField from "@mui/material/TextField";
import Button from "@mui/material/Button";
import { t, useI18n } from "@fcboard/fcboard/i18n";

import { SummaryText } from "./SummaryText";
import { RecordingActions } from "./RecordingActions";
import { MediaPanel } from "./MediaPanel";
import { timestamp, type Recording, type RecordingMode } from "./recording";
import { transcriptText, type TranscriptLine } from "./speech";

function useMediaUrl(blob?: Blob) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) {
      setUrl(undefined);
      return;
    }
    const value = URL.createObjectURL(blob);
    setUrl(value);
    return () => URL.revokeObjectURL(value);
  }, [blob]);
  return url;
}

function Thumbnail({ blob }: { blob: Blob }) {
  const url = useMediaUrl(blob);
  return (
    <video src={url} preload="metadata" muted playsInline aria-hidden="true" />
  );
}
export type RecordingPhase =
  | "idle"
  | "starting"
  | "recording"
  | "paused"
  | "stopping"
  | "summarizing"
  | "ready";

export const RecordingPanel = (props: {
  phase: RecordingPhase;
  recording: boolean;
  paused: boolean;
  elapsed: number;
  mode: RecordingMode;
  onMode: (mode: RecordingMode) => void;
  records: Recording[];
  activeId: string;
  onSelect: (id: string) => void;
  transcript: TranscriptLine[];
  interim?: TranscriptLine | null;
  busy: boolean;
  controlBusy: boolean;
  manualStart: boolean;
  onStart: (mode?: RecordingMode) => void;
  preview?: MediaStream;
  onClose: () => void;
  onSwap: () => void;
  onStop: () => void;
  onPause: () => void;
  onTranscribe: () => void;
  onSummary: () => void;
  onDelete: (id?: string) => void;
  onNotes: (value: string) => void;
  onRead: () => void;
  onStopRead: () => void;
}) => {
  useI18n();
  const [history, setHistory] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [editing, setEditing] = useState(false);
  const [notes, setNotes] = useState("");
  const [playTime, setPlayTime] = useState(0);
  const player = useRef<HTMLVideoElement>(null);
  const livePlayer = useRef<HTMLVideoElement>(null);
  const active = props.records.find((item) => item.id === props.activeId);
  const busy =
    props.busy || ["starting", "stopping", "summarizing"].includes(props.phase);
  const live =
    props.recording || ["starting", "stopping"].includes(props.phase);
  const lines = live
    ? [...props.transcript, ...(props.interim ? [props.interim] : [])]
    : active?.transcript || [];
  const url = useMediaUrl(active?.blob);
  const video = live ? !!props.preview : active && active.mode !== "audio";
  let caption = lines.at(-1);
  if (!live) {
    let i = lines.length - 1;
    while (i >= 0 && lines[i].time > playTime) {
      i--;
    }
    caption = lines[i];
  }
  const latest = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (live) {
      latest.current?.lastElementChild?.scrollIntoView?.({ block: "nearest" });
    }
  }, [live, lines.length, props.interim]);
  useEffect(() => {
    const element = livePlayer.current;
    if (!element || !props.preview) {
      return;
    }
    element.srcObject = props.preview;
    return () => {
      element.srcObject = null;
    };
  }, [props.preview]);
  useEffect(() => {
    setShowSummary(false);
    setEditing(false);
    setPlayTime(0);
  }, [props.activeId]);
  const actions = (
    <button
      disabled={live || busy}
      aria-label={t("fcboard.local_recordings")}
      onClick={() => setHistory(!history)}
    >
      ☷
    </button>
  );
  return (
    <MediaPanel
      title={t("fcboard.recording")}
      actions={actions}
      onClose={props.onClose}
      width={live || active || history ? 660 : 430}
    >
      {history ? (
        <>
          <button
            onClick={() => {
              props.onSelect("");
              setHistory(false);
            }}
          >
            {t("fcboard.new_recording")}
          </button>
          <ul className="fc-record-library">
            {props.records.map((item) => (
              <li key={item.id}>
                {item.thumbnail ? (
                  <img
                    src={item.thumbnail}
                    width={72}
                    height={48}
                    alt=""
                    loading="lazy"
                    style={{ objectFit: "cover" }}
                  />
                ) : (
                  item.mode !== "audio" && <Thumbnail blob={item.blob} />
                )}
                <button
                  onClick={() => {
                    props.onSelect(item.id);
                    setHistory(false);
                  }}
                >
                  {t("fcboard.quizLibrary.open")} ·{" "}
                  {new Date(item.created).toLocaleString()} ·{" "}
                  {timestamp(item.duration)}
                </button>
                <RecordingActions recording={item} library />
                <button onClick={() => props.onDelete(item.id)}>
                  {t("fcboard.delete_recording")}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : !live && !active ? (
        <div className="fc-mode-grid">
          {(
            [
              ["audio", "microphone"],
              ["camera", "microphone_camera"],
              ["screen", "microphone_board"],
              ["combined", "microphone_camera_board"],
            ] as const
          ).map(([mode, key]) => (
            <button
              key={mode}
              disabled={busy}
              data-fcboard-manual-only={props.manualStart || undefined}
              onClick={() => {
                props.onMode(mode);
                props.onStart(mode);
              }}
            >
              {t(`fcboard.${key}`)}
            </button>
          ))}
        </div>
      ) : (
        <>
          {live ? (
            <div className="fc-recording-commandbar">
              <time>{timestamp(props.elapsed)}</time>
              <button
                disabled={busy || props.controlBusy}
                onClick={props.onPause}
              >
                {t(
                  props.paused
                    ? "fcboard.recording_resume"
                    : "fcboard.recording_pause",
                )}
              </button>
              <button disabled={busy} onClick={props.onStop}>
                {t("fcboard.stop_recording")}
              </button>
              {props.mode === "combined" && (
                <button onClick={props.onSwap}>
                  {t("fcboard.swap_recording_views")}
                </button>
              )}
            </div>
          ) : (
            active && (
              <>
                <button
                  disabled={busy || !lines.length}
                  onClick={() => {
                    setShowSummary(true);
                    if (!active.summary) {
                      props.onSummary();
                    }
                  }}
                >
                  {t("fcboard.ai_summary")}
                </button>
                {showSummary && (
                  <section className="fc-record-document">
                    <SummaryText
                      value={active.summary}
                      placeholder={busy ? t("fcboard.processing") : ""}
                    />
                    <button
                      disabled={busy || !lines.length}
                      onClick={props.onSummary}
                    >
                      {t("fcboard.generate_ai_summary")}
                    </button>
                    {active.summary && (
                      <>
                        <button onClick={props.onRead}>
                          {t("fcboard.read_summary_aloud")}
                        </button>
                        <button onClick={props.onStopRead}>
                          {t("fcboard.stop_playback")}
                        </button>
                      </>
                    )}
                  </section>
                )}
              </>
            )
          )}
          <div className="fc-record-media">
            {live && props.preview && (
              <video ref={livePlayer} playsInline muted autoPlay />
            )}
            {!live && active && (
              <video
                ref={player}
                controls
                src={url}
                aria-label={t("fcboard.recording_playback")}
                style={video ? undefined : { height: 48 }}
                onTimeUpdate={(e) => setPlayTime(e.currentTarget.currentTime)}
              />
            )}
            {video &&
              caption &&
              (live
                ? props.mode !== "combined"
                : !active?.embeddedCaptions) && (
                <div className="fc-record-caption">
                  {transcriptText(caption)}
                </div>
              )}
          </div>
          {(!video || !live) && (
            <div
              ref={latest}
              className="fc-record-document"
              role={live ? "log" : undefined}
            >
              {!lines.length && (
                <p>
                  {t(
                    live
                      ? "fcboard.listening"
                      : "fcboard.no_transcript_yet_use_a_custom_speech_service_or_add_notes_manually",
                  )}
                </p>
              )}
              {lines.map((line, i) =>
                live ? (
                  <p key={i}>{transcriptText(line)}</p>
                ) : (
                  <button
                    key={i}
                    onClick={() => {
                      if (player.current) {
                        player.current.currentTime = line.time;
                      }
                    }}
                  >
                    <time>{timestamp(line.time)}</time> {transcriptText(line)}
                  </button>
                ),
              )}
            </div>
          )}
          {!live && active && (
            <>
              <RecordingActions recording={active} />
              <button disabled={busy} onClick={props.onTranscribe}>
                {t("fcboard.transcribe_transcribe_again")}
              </button>
              <button
                onClick={() => {
                  setNotes(
                    lines
                      .map(
                        (line) =>
                          `${timestamp(line.time)} ${transcriptText(line)}`,
                      )
                      .join("\n"),
                  );
                  setEditing(true);
                }}
              >
                {t("buttons.edit")}
              </button>
            </>
          )}
          {editing && (
            <div className="fc-recording-notes">
              <TextField
                multiline
                minRows={3}
                maxRows={6}
                fullWidth
                label={t(
                  "fcboard.add_transcript_one_paragraph_per_line_optional_00_30_timestamp",
                )}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
              />
              <Button
                disabled={props.busy || !notes.trim()}
                onClick={() => {
                  props.onNotes(notes);
                  setEditing(false);
                }}
              >
                {t("fcboard.save_transcript_notes")}
              </Button>
              <Button onClick={() => setEditing(false)}>
                {t("buttons.cancel")}
              </Button>
            </div>
          )}
        </>
      )}
    </MediaPanel>
  );
};
