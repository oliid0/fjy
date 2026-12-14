import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { t } from "@fcboard/fcboard/i18n";

import { CloudDrive } from "./CloudFiles";
import { boardDrive } from "./boardFile";
import { classroomCommands } from "./commands";
import { render } from "./test/render";

vi.mock("@capacitor/core", async (load) => {
  const actual = await load<typeof import("@capacitor/core")>();
  return {
    ...actual,
    Capacitor: { ...actual.Capacitor, getPlatform: () => "android" },
  };
});

it("browses cloud folders and imports an actual downloaded File through the board command", async () => {
  vi.spyOn(boardDrive, "status").mockResolvedValue({
    google: { available: true, connected: true },
    baidu: { available: false, connected: false },
    onedrive: { available: true, connected: false },
  });
  const file = new File(["<bzd />"], "Board.bzd");
  vi.spyOn(boardDrive, "list")
    .mockResolvedValueOnce({
      entries: [{ folder: true, id: "lesson", name: "Lesson" }],
    })
    .mockResolvedValueOnce({
      entries: [{ folder: false, id: "board", name: file.name }],
    });
  const download = vi.spyOn(boardDrive, "download").mockResolvedValue(file);
  const open = vi.fn().mockResolvedValue({ pages: 1 });
  const stop = classroomCommands.register("board.open", "@internal", open);
  const view = render(<CloudDrive />);
  try {
    await act(() => classroomCommands.execute({ name: "files.cloud" }));
    fireEvent.click(screen.getByRole("button", { name: "Google Drive" }));
    fireEvent.click(await screen.findByRole("button", { name: "Lesson /" }));
    fireEvent.click(await screen.findByRole("button", { name: file.name }));
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith(expect.objectContaining({ file })),
    );
    expect(download).toHaveBeenCalledWith(
      "google",
      { folder: false, id: "board", name: file.name },
      expect.any(AbortSignal),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    view.unmount();
    stop();
    vi.restoreAllMocks();
  }
});

it("allows system drive export without OAuth and respects picker cancellation", async () => {
  const unavailable = { available: false, connected: false };
  vi.spyOn(boardDrive, "status").mockResolvedValue({
    google: unavailable,
    baidu: unavailable,
    onedrive: unavailable,
  });
  const save = vi
    .fn()
    .mockResolvedValueOnce({ saved: false })
    .mockResolvedValueOnce({ saved: true });
  const stop = classroomCommands.register("board.export", "@internal", save);
  const view = render(<CloudDrive />);
  try {
    await act(() => classroomCommands.execute({ name: "files.cloud" }));
    const button = screen.getByRole("button", {
      name: t("fcboard.drive.system_save"),
    });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button).not.toBeDisabled());
    expect(screen.queryByText(t("fcboard.drive.saved"))).toBeNull();
    fireEvent.click(button);
    await screen.findByText(t("fcboard.drive.saved"));
  } finally {
    view.unmount();
    stop();
    vi.restoreAllMocks();
  }
});

it("aborts in-flight browsing when the cloud dialog closes", async () => {
  vi.spyOn(boardDrive, "status").mockResolvedValue({
    google: { available: true, connected: true },
    baidu: { available: false, connected: false },
    onedrive: { available: true, connected: false },
  });
  const list = vi
    .spyOn(boardDrive, "list")
    .mockImplementation(() => new Promise(() => {}));
  const view = render(<CloudDrive />);
  try {
    await act(() => classroomCommands.execute({ name: "files.cloud" }));
    fireEvent.click(screen.getByRole("button", { name: "Google Drive" }));
    const signal = list.mock.calls[0][3];
    fireEvent.click(screen.getByRole("button", { name: t("buttons.close") }));
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    view.unmount();
    vi.restoreAllMocks();
  }
});

it.each(["lesson.pdf", "lesson.mp4"])(
  "uploads to the selected directory and opens %s via native storage",
  async (name) => {
    vi.spyOn(boardDrive, "status").mockResolvedValue({
      google: { available: true, connected: true },
      baidu: { available: false, connected: false },
      onedrive: { available: false, connected: false },
    });
    const item = { folder: false, id: "asset", name };
    vi.spyOn(boardDrive, "list")
      .mockResolvedValueOnce({
        entries: [{ folder: true, id: "unit", name: "Unit" }],
      })
      .mockResolvedValue({ entries: [item] });
    const saveCopy = vi.spyOn(boardDrive, "saveCopy").mockResolvedValue({});
    const upload = vi
      .spyOn(boardDrive, "pickUpload")
      .mockResolvedValue({ cancelled: true });
    const source = {
      name,
      key: "9".repeat(36),
      fingerprint: "a".repeat(64),
      size: 10,
      mime: "application/pdf",
    };
    vi.spyOn(boardDrive, "document").mockResolvedValue(source);
    vi.spyOn(boardDrive, "play").mockResolvedValue({ playbackKey: "stream" });
    const download = vi.spyOn(boardDrive, "download");
    const open = vi.fn().mockResolvedValue({});
    const stop = classroomCommands.register(
      "files.openTransfer",
      "@internal",
      open,
    );
    const view = render(<CloudDrive />);
    try {
      await act(() => classroomCommands.execute({ name: "files.cloud" }));
      fireEvent.click(screen.getByRole("button", { name: "Google Drive" }));
      fireEvent.click(await screen.findByRole("button", { name: "Unit /" }));
      const file = await screen.findByRole("button", { name });
      fireEvent.click(
        screen.getByRole("button", { name: t("fcboard.drive.upload") }),
      );
      await waitFor(() =>
        expect(upload).toHaveBeenCalledWith(
          "google",
          "unit",
          expect.any(AbortSignal),
        ),
      );
      await waitFor(() => expect(file).not.toBeDisabled());
      fireEvent.click(
        screen.getByRole("button", {
          name: `${t("fcboard.languagePacks.download")} ${name}`,
        }),
      );
      await screen.findByText(t("fcboard.drive.saved"));
      expect(saveCopy).toHaveBeenCalledWith(
        "google",
        item,
        expect.any(AbortSignal),
      );
      expect(open).not.toHaveBeenCalled();
      fireEvent.click(file);
      await waitFor(() =>
        expect(open).toHaveBeenCalledWith(
          expect.objectContaining(
            name.endsWith(".pdf")
              ? { source }
              : { playbackKey: "stream", video: true, title: name },
          ),
        ),
      );
      expect(download).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      stop();
      vi.restoreAllMocks();
    }
  },
);
