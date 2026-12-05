import { Capacitor } from "@capacitor/core";
import { getDataURL } from "@fcboard/fcboard/data/blob";
import { t } from "@fcboard/fcboard/i18n";

import {
  isStoredRecordingTrack,
  recordingBridge as engine,
  recordingTrackArgs,
} from "./recordingBridge";
import { timestamp } from "./recording";
import { transcriptText } from "./speech";

import type { Recording } from "./recording";
import type { RecordingTrack } from "./recordingBridge";

export const recordingFiles = (recording: Recording) => {
  if (
    isStoredRecordingTrack(recording.blob) ||
    (recording.cameraBlob && isStoredRecordingTrack(recording.cameraBlob))
  ) {
    throw new Error(
      t("fcboard.recording_failed_check_storage_and_permissions"),
    );
  }
  const name = `Fcboard-${recording.id}`;
  const transcript = recording.transcript
    .map((line) => `[${timestamp(line.time)}] ${transcriptText(line)}`)
    .join("\n");
  return [
    new File(
      [recording.blob],
      `${name}.${recording.blob.type.includes("mp4") ? "mp4" : "webm"}`,
      { type: recording.blob.type },
    ),
    ...(recording.cameraBlob
      ? [
          new File(
            [recording.cameraBlob],
            `${name}-camera.${
              recording.cameraBlob.type.includes("mp4") ? "mp4" : "webm"
            }`,
            { type: recording.cameraBlob.type },
          ),
        ]
      : []),
    new File([transcript], `${name}-transcript.txt`, {
      type: "text/plain;charset=utf-8",
    }),
    new File([recording.summary], `${name}-summary.md`, {
      type: "text/markdown;charset=utf-8",
    }),
  ];
};

const uploadRecording = async (
  recording: Pick<Recording, "blob" | "cameraBlob">,
  signal: AbortSignal,
  documents?: { transcript: string; summary: string },
) => {
  signal.throwIfAborted();
  const playback = !documents;
  const { id } = await engine.begin({
    ...recordingTrackArgs(recording.blob),
    transcript: documents?.transcript || "",
    summary: documents?.summary || "",
    ...(recording.cameraBlob && {
      camera: recordingTrackArgs(recording.cameraBlob),
    }),
  });
  try {
    const append = async (blob: RecordingTrack, camera?: true) => {
      if (isStoredRecordingTrack(blob)) {
        return;
      }
      for (let offset = 0; offset < blob.size; offset += 262144) {
        signal.throwIfAborted();
        const data = await getDataURL(blob.slice(offset, offset + 262144));
        signal.throwIfAborted();
        await engine.append({
          id,
          offset,
          ...(camera && { camera }),
          data: data.slice(data.indexOf(",") + 1),
        });
      }
    };
    await append(recording.blob);
    if (recording.cameraBlob) {
      await append(recording.cameraBlob, true);
    }
    signal.throwIfAborted();
    await engine.complete({ id, ...(playback && { playback: true }) });
    signal.throwIfAborted();
    return {
      id,
      save: (media = false) =>
        engine.save({ id, ...(media ? { media: true } : {}) }),
      saveDownloads: () => engine.saveDownloads({ id }),
      share: () => engine.share({ id }),
      close: () => engine.close({ id }),
    };
  } catch (error) {
    await engine.close({ id }).catch(() => {});
    throw error;
  }
};

export const prepareRecordingPackage = async (
  recording: Recording,
  signal: AbortSignal,
) => {
  const { save, saveDownloads, share, close } = await uploadRecording(
    recording,
    signal,
    {
      transcript: recording.transcript
        .map((line) => `[${timestamp(line.time)}] ${transcriptText(line)}`)
        .join("\n"),
      summary: recording.summary,
    },
  );
  return { save, saveDownloads, share, close };
};

export const prepareRecordingPlayback = (
  recording: Pick<Recording, "blob" | "cameraBlob">,
  signal: AbortSignal,
) => uploadRecording(recording, signal);

/** A single directory choice writes all three files; other browsers retain real download links. */
export const saveRecordingFiles = async (recording: Recording) => {
  const picker = (
    window as Window & {
      showDirectoryPicker?: (options: {
        mode: "readwrite";
        id: string;
      }) => Promise<FileSystemDirectoryHandle>;
    }
  ).showDirectoryPicker;
  const files = recordingFiles(recording);
  if (picker) {
    const directory = await picker.call(window, {
      mode: "readwrite",
      id: "fcboard-recordings",
    });
    for (const file of files) {
      const handle = await directory.getFileHandle(file.name, { create: true });
      const output = await handle.createWritable();
      try {
        await output.write(file);
        await output.close();
      } catch (error) {
        await output.abort().catch(() => {});
        throw error;
      }
    }
  } else {
    for (const file of files) {
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
};

/** Stop always produces a real file; internal history is an additional copy. */
export const autoSaveRecording = async (recording: Recording) => {
  if (Capacitor.isNativePlatform()) {
    const resource = await prepareRecordingPackage(
      recording,
      new AbortController().signal,
    );
    try {
      return await resource.saveDownloads();
    } finally {
      await resource.close();
    }
  }
  for (const file of recordingFiles(recording).filter((item) => item.size)) {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  return { saved: true };
};

/** A media download opens an actual file destination chooser when supported. */
export const saveRecordingMedia = async (recording: Recording) => {
  if (recording.cameraBlob) {
    return saveRecordingFiles(recording);
  }
  const file = recordingFiles(recording)[0];
  const picker = (
    window as Window & {
      showSaveFilePicker?: (options: {
        suggestedName: string;
      }) => Promise<FileSystemFileHandle>;
    }
  ).showSaveFilePicker;
  if (picker) {
    const handle = await picker.call(window, { suggestedName: file.name });
    const output = await handle.createWritable();
    try {
      await output.write(file);
      await output.close();
    } catch (error) {
      await output.abort().catch(() => {});
      throw error;
    }
  } else {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
};
