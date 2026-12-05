import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { t, useI18n } from "@fcboard/fcboard/i18n";
import { playerStopFilledIcon } from "@fcboard/fcboard/components/icons";

import { SummaryText } from "./SummaryText";
import { NativeRecordingPreview } from "./NativeRecordingPreview";
import { NativeRecordingPlayback } from "./NativeRecordingPlayback";
import { RecordingChat } from "./RecordingChat";
import { RecordingActions } from "./RecordingActions";
import { RecordingPlayback, RecordingThumbnail } from "./RecordingPlayback";
import { MediaPanel } from "./MediaPanel";
import { timestamp } from "./recording";
import { transcriptText } from "./speech";

import type { NativeRecording } from "./nativeRecording";
import type { Recording, RecordingMode } from "./recording";
import type { TranscriptLine } from "./speech";

export type RecordingPhase =
  | "idle"
  | "starting"
  | "recording"
  | "paused"
  | "stopping"
  | "summarizing"
  | "ready";

const modes = ["audio", "screen", "camera", "combined"] as const;
const modeLabels = {
  audio: "fcboard.recordingModeAudio",
  camera: "fcboard.recordingModeCamera",
  screen: "fcboard.recordingModeScreen",
  combined: "fcboard.recordingModeCombined",
} as const;
const label = (mode: RecordingMode) => t(modeLabels[mode]);
type Sort = "date" | "name" | "type" | "size";
const sortLabels = {
  date: "fcboard.recordingSortDate",
  name: "labels.name",
  type: "fcboard.recordingSortType",
  size: "fcboard.size",
} as const;
const size = (item: Recording) => item.blob.size + (item.cameraBlob?.size || 0);
const name = (item: Recording) =>
  item.title || new Date(item.created).toLocaleString();
const sortIcon = (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 6h13M3 11h9M3 16h5m10-4v8l-3-3m3 3 3-3" />
  </svg>
);

export const RecordingPanel = (props: {
  phase: RecordingPhase;
  recording: boolean;
  paused: boolean;
  elapsed: number;
  mode: RecordingMode;
  records: Recording[];
  activeId: string;
  onSelect: (id: string) => void;
  transcript: TranscriptLine[];
  interim?: TranscriptLine | null;
  busy: boolean;
  controlBusy: boolean;
  manualStart: boolean;
  onStart: (mode: RecordingMode) => void;
  nativeCapture?: NativeRecording;
  preview?: MediaStream;
  camera?: MediaStream;
  hasKey: boolean;
  onClose: () => void;
  onRename: (title: string) => void;
  onStop: () => void;
  onPause: () => void;
  onTranscribe: () => void;
  onSummary: () => void;
  onDelete: (id: string) => void;
  onNotes: (value: string) => void;
  onRead: () => void;
  onStopRead: () => void;
}) => {
  useI18n();
  const [choosing, setChoosing] = useState(false);
  const [sort, setSort] = useState<Sort>("date");
  const [sortOpen, setSortOpen] = useState(false);
  const [title, setTitle] = useState<string>();
  const [notes, setNotes] = useState<string>();
  const [cue, setCue] = useState<{ time: number }>();
  const playerPosition = useRef<(() => Promise<number>) | undefined>(undefined);
  const latest = useRef<HTMLDivElement>(null);
  const active = props.records.find((item) => item.id === props.activeId);
  const live =
    props.recording || ["starting", "stopping"].includes(props.phase);
  const busy =
    props.busy || ["starting", "stopping", "summarizing"].includes(props.phase);
  const lines = live
    ? [...props.transcript, ...(props.interim ? [props.interim] : [])]
    : active?.transcript || [];
  const speakers = [...new Set(lines.map((line) => line.speaker || ""))];
  useEffect(() => {
    const frame = latest.current;
    if (live && frame) {
      frame.scrollTop = frame.scrollHeight;
    }
  }, [live, lines.length, props.interim]);
  useEffect(() => {
    setCue(undefined);
    setNotes(undefined);
    setTitle(undefined);
  }, [active?.id]);

  const sorted = [...props.records].sort((a, b) =>
    sort === "name"
      ? name(a).localeCompare(name(b))
      : sort === "type"
      ? label(a.mode).localeCompare(label(b.mode))
      : sort === "size"
      ? size(b) - size(a)
      : b.created - a.created,
  );
  const rename = () => {
    if (title?.trim()) {
      props.onRename(title.trim());
    }
    setTitle(undefined);
  };
  const header = live ? (
    <button
      type="button"
      className="fc-recording-header-button"
      disabled={props.phase !== "recording" && props.phase !== "paused"}
      onClick={props.onStop}
    >
      {playerStopFilledIcon} {t("fcboard.stop_recording")}
    </button>
  ) : active ? (
    <button
      type="button"
      className="fc-recording-header-button"
      onClick={() => props.onSelect("")}
    >
      <span aria-hidden="true">‹</span> {t("fcboard.back")}
    </button>
  ) : (
    <div className="fc-recording-sort">
      <button
        type="button"
        className="fc-recording-header-button"
        aria-label={t("fcboard.recordingSort")}
        aria-expanded={sortOpen}
        onClick={() => setSortOpen(!sortOpen)}
      >
        {sortIcon}
      </button>
      {sortOpen && (
        <div
          className="fc-recording-sort-menu"
          role="group"
          aria-label={t("fcboard.recordingSort")}
        >
          {(Object.keys(sortLabels) as Sort[]).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={sort === option}
              onClick={() => {
                setSort(option);
                setSortOpen(false);
              }}
            >
              {t(sortLabels[option])}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <MediaPanel
      title={active && !live ? name(active) : t("fcboard.recording")}
      titleContent={
        (active &&
          !live &&
          (title !== undefined ? (
            <input
              aria-label={t("labels.name")}
              value={title}
              maxLength={160}
              autoFocus
              onChange={(event) => setTitle(event.target.value)}
              onBlur={rename}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  rename();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setTitle(undefined);
                }
              }}
            />
          ) : (
            <button
              type="button"
              onDoubleClick={() => setTitle(name(active))}
              onClick={(event) => {
                if (event.detail === 0) {
                  setTitle(name(active));
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "F2") {
                  event.preventDefault();
                  setTitle(name(active));
                }
              }}
            >
              {name(active)}
            </button>
          ))) ||
        undefined
      }
      leadingActions={header}
      headerActions={
        live && (
          <button
            type="button"
            className="fc-floating-chrome"
            aria-label={t("fcboard.minimize_recording")}
            onClick={props.onClose}
          >
            −
          </button>
        )
      }
      onClose={props.onClose}
      width={720}
      height={620}
      className="fc-recordings"
    >
      {!active && !live ? (
        <div className="fc-recording-home">
          <ul
            className="fc-recording-list"
            aria-label={t("fcboard.local_recordings")}
          >
            {!sorted.length && (
              <li className="fc-recording-empty">
                {t("fcboard.recordingEmpty")}
              </li>
            )}
            {sorted.map((item) => (
              <li key={item.id} data-video={item.mode !== "audio" || undefined}>
                <button
                  type="button"
                  className="fc-recording-entry"
                  onClick={() => props.onSelect(item.id)}
                >
                  {item.mode !== "audio" && (
                    <RecordingThumbnail recording={item} />
                  )}
                  <div>
                    <strong>{name(item)}</strong>
                    <small>
                      <time dateTime={new Date(item.created).toISOString()}>
                        {new Date(item.created).toLocaleDateString()}
                      </time>
                      {item.transcript.length > 0 && (
                        <span
                          title={t("fcboard.recordingTranscript")}
                          aria-label={t("fcboard.recordingTranscript")}
                        >
                          ▤
                        </span>
                      )}
                      {item.mode !== "audio" && <span>{label(item.mode)}</span>}
                    </small>
                  </div>
                  {item.mode === "audio" && (
                    <time>{timestamp(item.duration)}</time>
                  )}
                </button>
                <button
                  type="button"
                  className="fc-recording-delete"
                  aria-label={t("fcboard.delete_recording")}
                  onClick={() => props.onDelete(item.id)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <div className="fc-recording-start-controls">
            {choosing ? (
              <div
                className="fc-recording-mode-list"
                role="group"
                aria-label={t("fcboard.recording_mode")}
              >
                {modes.map((mode) => (
                  <button
                    type="button"
                    key={mode}
                    disabled={busy}
                    data-fcboard-manual-only={props.manualStart || undefined}
                    onClick={() => {
                      setChoosing(false);
                      props.onStart(mode);
                    }}
                  >
                    {label(mode)}
                  </button>
                ))}
                <button type="button" onClick={() => setChoosing(false)}>
                  {t("buttons.cancel")}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="fc-recording-start"
                aria-label={t("fcboard.start_recording")}
                disabled={busy}
                onClick={() => setChoosing(true)}
              />
            )}
          </div>
        </div>
      ) : (
        <div
          className="fc-recording-detail"
          data-live={live || undefined}
          data-video={
            (live ? props.mode !== "audio" : active?.mode !== "audio") ||
            undefined
          }
        >
          <div
            className="fc-recording-transcript"
            aria-label={t("fcboard.recordingTranscript")}
            ref={latest}
            role={live ? "log" : "region"}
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
            {lines.map((line, index) => {
              const speaker = speakers.indexOf(line.speaker || "");
              const text = (
                <>
                  <time>
                    {timestamp(line.time)}
                    {line.speaker && ` · ${line.speaker}`}
                  </time>
                  {line.text}
                </>
              );
              return live ? (
                <div
                  key={index}
                  className="fc-recording-bubble"
                  data-speaker={speaker % 6}
                >
                  {text}
                </div>
              ) : (
                <button
                  key={index}
                  type="button"
                  className="fc-recording-bubble"
                  data-speaker={speaker % 6}
                  onClick={() => setCue({ time: line.time })}
                >
                  {text}
                </button>
              );
            })}
          </div>
          {live &&
          props.nativeCapture &&
          (props.mode === "camera" || props.mode === "combined") ? (
            <NativeRecordingPreview
              id={props.nativeCapture.id}
              elapsed={props.elapsed}
              paused={props.paused}
            />
          ) : !live && active && Capacitor.isNativePlatform() ? (
            <NativeRecordingPlayback
              key={active.id}
              recording={active}
              cue={cue}
              positionReader={playerPosition}
            />
          ) : (
            <RecordingPlayback
              key={live ? "live" : active?.id}
              recording={live ? undefined : active}
              preview={live ? props.preview : undefined}
              camera={live ? props.camera : undefined}
              paused={props.paused}
              elapsed={props.elapsed}
              cue={cue}
              positionReader={playerPosition}
            />
          )}
          {live ? (
            <button
              className="fc-recording-pause"
              type="button"
              disabled={props.controlBusy || !props.recording}
              onClick={props.onPause}
            >
              {t(
                props.paused
                  ? "fcboard.recording_resume"
                  : "fcboard.recording_pause",
              )}
            </button>
          ) : (
            active && (
              <>
                <section
                  className="fc-recording-summary"
                  aria-label={t("fcboard.ai_summary")}
                >
                  {active.summary ? (
                    <SummaryText value={active.summary} placeholder="" />
                  ) : (
                    <div className="fc-recording-summary-empty">
                      {!props.hasKey ? (
                        <p>{t("fcboard.recordingSummaryKey")}</p>
                      ) : props.phase === "summarizing" ? (
                        <p role="status">{t("fcboard.processing")}</p>
                      ) : (
                        <button
                          type="button"
                          disabled={busy || !lines.length}
                          onClick={props.onSummary}
                        >
                          {t("fcboard.recordingSummarize")}
                        </button>
                      )}
                    </div>
                  )}
                </section>
                <RecordingChat
                  key={active.id}
                  item={active}
                  hasKey={props.hasKey}
                  readPosition={() =>
                    playerPosition.current?.() ?? Promise.resolve(0)
                  }
                  seek={(time) => setCue({ time })}
                />
                <div className="fc-recording-detail-actions">
                  <RecordingActions recording={active} />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={props.onTranscribe}
                  >
                    {t("fcboard.transcribe_transcribe_again")}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setNotes(
                        lines
                          .map(
                            (line) =>
                              `${timestamp(line.time)} ${transcriptText(line)}`,
                          )
                          .join("\n"),
                      )
                    }
                  >
                    {t("buttons.edit")}
                  </button>
                  {active.summary && (
                    <>
                      <button type="button" onClick={props.onRead}>
                        {t("fcboard.read_summary_aloud")}
                      </button>
                      <button type="button" onClick={props.onStopRead}>
                        {t("fcboard.stop_playback")}
                      </button>
                    </>
                  )}
                </div>
                {notes !== undefined && (
                  <form
                    className="fc-recording-note-editor"
                    onSubmit={(event) => {
                      event.preventDefault();
                      props.onNotes(notes);
                      setNotes(undefined);
                    }}
                  >
                    <textarea
                      rows={4}
                      aria-label={t(
                        "fcboard.add_transcript_one_paragraph_per_line_optional_00_30_timestamp",
                      )}
                      value={notes}
                      onChange={(event) => setNotes(event.target.value)}
                    />
                    <button type="submit" disabled={busy || !notes.trim()}>
                      {t("fcboard.save_transcript_notes")}
                    </button>
                    <button type="button" onClick={() => setNotes(undefined)}>
                      {t("buttons.cancel")}
                    </button>
                  </form>
                )}
              </>
            )
          )}
        </div>
      )}
    </MediaPanel>
  );
};
