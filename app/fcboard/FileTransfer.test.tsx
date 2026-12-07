import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { t } from "@fcboard/fcboard/i18n";

import { classroomCommands } from "./commands";
import { FileTransfer } from "./FileTransfer";
import { render } from "./test/render";

import type { TransferEvent } from "./fileTransferStorage";

const transfer = vi.hoisted(() => ({
  addListener: vi.fn(),
  answer: vi.fn().mockResolvedValue(undefined),
  bluetooth: vi.fn().mockResolvedValue({ granted: true }),
  peers: vi.fn(),
  send: vi.fn(),
  start: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn().mockResolvedValue(undefined),
  release: vi.fn().mockResolvedValue(undefined),
}));
const room = vi.hoisted(() => vi.fn());
const choose = vi.hoisted(() => vi.fn());
vi.mock("./fileTransferStorage", async (original) => ({
  ...(await original<typeof import("./fileTransferStorage")>()),
  chooseTransferFiles: choose,
  hasNearbyTransfer: () => true,
  quickTransfer: transfer,
}));
vi.mock("./fileTransferRoom", () => ({ openFileTransferRoom: room }));
vi.mock("../share/QRCode", () => ({
  QRCode: ({ value }: { value: string }) => <span>{value}</span>,
}));
beforeEach(() => vi.clearAllMocks());

it("keeps receiving and the same QR room after dismissing and reopening the window", async () => {
  const url = "http://192.168.0.2:53317/file";
  let signal!: AbortSignal;
  let notify!: (event: TransferEvent) => void;
  room.mockImplementation(async (options: { signal: AbortSignal }) => {
    signal = options.signal;
    return url;
  });
  transfer.addListener.mockImplementation(async (_event, callback) => {
    notify = callback;
    return { remove: vi.fn().mockResolvedValue(undefined) };
  });
  const { unmount } = render(<FileTransfer />);
  const open = async () => {
    await act(async () => {
      await classroomCommands.execute({ name: "files.transfer" });
    });
  };
  await open();
  fireEvent.click(screen.getByRole("switch"));
  await screen.findByText(url);
  await waitFor(() =>
    expect(transfer.start).toHaveBeenCalledWith({
      receiving: true,
      discovering: false,
    }),
  );
  transfer.stop.mockClear();
  fireEvent.click(screen.getByRole("button", { name: t("buttons.close") }));
  expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  expect(signal.aborted).toBe(false);
  expect(transfer.stop).not.toHaveBeenCalled();
  expect(transfer.release).not.toHaveBeenCalled();

  act(() =>
    notify({
      kind: "offer",
      id: "nearby",
      name: "Phone",
      size: 1,
      count: 1,
      offset: 0,
      files: [{ id: "file", name: "notes.txt", size: 1, type: "text/plain" }],
    }),
  );
  await open();
  expect(screen.getByRole("switch")).toBeChecked();
  expect(screen.getByText(url)).toBeVisible();
  expect(screen.getByText("notes.txt")).toBeVisible();
  expect(room).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("switch"));
  expect(signal.aborted).toBe(true);
  await waitFor(() => expect(transfer.stop).toHaveBeenCalledTimes(1));
  expect(transfer.answer).toHaveBeenCalledWith({ id: "nearby", accept: false });
  unmount();
});

it("allows an active nearby send to finish after closing its window", async () => {
  let finish!: () => void;
  room.mockResolvedValue("http://192.168.0.2:53317/download");
  transfer.peers.mockResolvedValue({
    peers: [{ id: "nearby", name: "Phone", protocol: "Huawei Share" }],
  });
  transfer.send.mockImplementation(
    () => new Promise<void>((resolve) => (finish = resolve)),
  );
  choose.mockResolvedValue([
    { file: { id: "file", name: "notes.txt", size: 1, type: "text/plain" } },
  ]);
  const { unmount } = render(<FileTransfer />);
  await act(async () => {
    await classroomCommands.execute({ name: "files.transfer" });
  });
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.transfer.send") }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.transfer.choose") }),
  );
  const phone = await screen.findByRole("button", { name: /Phone/ });
  await waitFor(() => expect(phone).toBeEnabled());
  fireEvent.click(phone);
  expect(transfer.send).toHaveBeenCalledTimes(1);
  transfer.stop.mockClear();
  fireEvent.click(screen.getByRole("button", { name: t("buttons.close") }));
  expect(transfer.stop).not.toHaveBeenCalled();
  expect(transfer.release).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(transfer.stop).toHaveBeenCalledTimes(1);
  unmount();
});
