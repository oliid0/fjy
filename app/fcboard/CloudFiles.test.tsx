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
