import { render, screen, waitFor } from "@testing-library/react";
import { t } from "@fcboard/fcboard/i18n";

import { NativeRecordingPlayback } from "./NativeRecordingPlayback";

import type { Recording } from "./recording";

const media = vi.hoisted(() => ({
  action: vi.fn(),
  activateRecording: vi.fn(),
  addListener: vi.fn(),
  place: vi.fn(),
  prepare: vi.fn(),
  release: vi.fn(),
}));
vi.mock("./builtinNative", () => ({ Media: media }));
vi.mock("./recordingExport", () => ({
  prepareRecordingPlayback: media.prepare,
}));

const recording: Recording = {
  id: "replay",
  created: 0,
  duration: 60,
  mode: "combined",
  blob: new Blob(["screen"], { type: "video/mp4" }),
  cameraBlob: new Blob(["camera"], { type: "video/mp4" }),
  transcript: [],
  summary: "",
};

beforeEach(() => {
  vi.clearAllMocks();
  media.prepare.mockResolvedValue({ id: "staged", close: media.release });
  media.release.mockResolvedValue(undefined);
  media.addListener.mockResolvedValue({ remove: vi.fn() });
  media.activateRecording.mockResolvedValue(undefined);
  media.place.mockResolvedValue(undefined);
  media.action.mockResolvedValue(undefined);
});

it("reveals the player when a transcript timestamp is clicked from outside its view", async () => {
  const content = (cue?: { time: number }) => (
    <div className="fc-recording-detail">
      <NativeRecordingPlayback recording={recording} cue={cue} />
    </div>
  );
  const view = render(content());
  const player = screen.getByLabelText(t("fcboard.recording_playback"));
  const viewport = player.parentElement!;
  let playerTop = 170;
  player.getBoundingClientRect = () => new DOMRect(20, playerTop, 400, 150);
  viewport.getBoundingClientRect = () => new DOMRect(0, 0, 450, 250);
  player.scrollIntoView = vi.fn(() => {
    playerTop = 75;
  });
  view.rerender(content({ time: 12 }));
  await waitFor(() =>
    expect(media.action).toHaveBeenCalledWith(
      expect.objectContaining({ action: "seek", seconds: 12 }),
    ),
  );
  expect(player.scrollIntoView).toHaveBeenCalledTimes(1);
  expect(media.activateRecording).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "staged",
      bounds: expect.objectContaining({ y: 75, width: 400, height: 150 }),
    }),
  );
  expect(media.action).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: "play" }),
  );
});
