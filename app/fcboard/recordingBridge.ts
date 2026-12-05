import { registerPlugin } from "@capacitor/core";

export type StoredRecordingTrack = {
  storedId: string;
  size: number;
  type: string;
};
export type RecordingTrack = Blob | StoredRecordingTrack;
export const isStoredRecordingTrack = (
  track: RecordingTrack,
): track is StoredRecordingTrack => "storedId" in track;

export const recordingTrackArgs = (track: RecordingTrack) => ({
  size: track.size,
  mime: track.type,
  ...(isStoredRecordingTrack(track) && { storedId: track.storedId }),
});

type StoredTrackArgs = { storedId: string; size: number; mime: string };

export const recordingBridge = registerPlugin<{
  begin(options: {
    size: number;
    mime: string;
    storedId?: string;
    transcript: string;
    summary: string;
    camera?: { size: number; mime: string; storedId?: string };
  }): Promise<{ id: string }>;
  append(options: {
    id: string;
    offset: number;
    data: string;
    camera?: true;
  }): Promise<void>;
  complete(options: { id: string; playback?: true }): Promise<void>;
  saveDownloads(options: {
    id: string;
  }): Promise<{ saved: boolean; uri: string }>;
  save(options: { id: string; media?: boolean }): Promise<{ saved: boolean }>;
  share(options: { id: string }): Promise<{ urls: string[] }>;
  close(options: { id: string }): Promise<void>;
  deleteStored(args: { storedId: string; mime: string }): Promise<void>;
  storedUri(args: StoredTrackArgs): Promise<{ uri: string }>;
  extractFrame(
    args: (StoredTrackArgs | { id: string }) & { time: number },
  ): Promise<{ image: string }>;
  transcribeStored(
    args: StoredTrackArgs & { endpoint: string; key: string; model: string },
  ): Promise<{ status: number; data: string }>;
}>("FcboardRecordingExport");
