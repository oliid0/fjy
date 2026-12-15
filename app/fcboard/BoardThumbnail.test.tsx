import { act, screen, waitFor } from "@testing-library/react";
import { exportToCanvas } from "@fcboard/fcboard";

import { BoardThumbnail, prepareBoardThumbnail } from "./BoardThumbnail";
import { render } from "./test/render";

import type { Board } from "./boards";

vi.mock("@fcboard/fcboard", async (original) => ({
  ...(await original<typeof import("@fcboard/fcboard")>()),
  exportToCanvas: vi.fn(),
}));
const page = (): Board => ({
  id: "one",
  name: "空白图案页",
  elements: [],
  files: {},
  view: {
    scrollX: 0,
    scrollY: 0,
    zoom: { value: 1 as Board["view"]["zoom"]["value"] },
    viewBackgroundColor: "#253a35",
    whiteboardBackground: { pattern: 3, width: 1280, height: 720 },
  },
  updated: 1,
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("renders the full background of an empty page instead of leaving its thumbnail blank", async () => {
  vi.mocked(exportToCanvas).mockResolvedValue(document.createElement("canvas"));
  const board = page();
  const view = render(
    <BoardThumbnail
      board={board}
      canvasSize={{ width: 1280, height: 720, pixelRatio: 1 }}
    />,
  );
  const bitmap = await screen.findByRole("img");
  const options = vi.mocked(exportToCanvas).mock.calls.at(-1)![0];
  expect(options.elements).toHaveLength(0);
  expect(options.appState?.whiteboardBackground).toEqual(
    board.view.whiteboardBackground,
  );
  expect(options.exportingFrame).toMatchObject({ width: 1280, height: 720 });
  view.unmount();
  const reopened = render(
    <BoardThumbnail
      board={board}
      canvasSize={{ width: 1280, height: 720, pixelRatio: 1 }}
    />,
  );
  expect(screen.getByRole("img")).toBe(bitmap);
  expect(exportToCanvas).toHaveBeenCalledTimes(1);
  reopened.unmount();
});

it("releases a stale render after changing page size and displays only the latest full-page preview", async () => {
  let old!: (canvas: HTMLCanvasElement) => void;
  let latest!: (canvas: HTMLCanvasElement) => void;
  vi.mocked(exportToCanvas)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          old = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          latest = resolve;
        }),
    );
  const board = page();
  const view = render(
    <BoardThumbnail
      board={board}
      canvasSize={{ width: 1280, height: 720, pixelRatio: 1 }}
    />,
  );
  await waitFor(() => expect(exportToCanvas).toHaveBeenCalledTimes(1));
  view.rerender(
    <BoardThumbnail
      board={board}
      canvasSize={{ width: 720, height: 1280, pixelRatio: 1 }}
    />,
  );
  expect(exportToCanvas).toHaveBeenCalledTimes(1);
  act(() => old(document.createElement("canvas")));
  await waitFor(() => expect(exportToCanvas).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("img")).toBeNull();
  const bitmap = document.createElement("canvas");
  act(() => latest(bitmap));
  expect(await screen.findByRole("img")).toBe(bitmap);
  view.unmount();
});

it("uses actual portrait canvas proportion and never exports invisible pages or overlaps preview canvases", async () => {
  const observed = new Map<
    Element,
    (entries: IntersectionObserverEntry[]) => void
  >();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private callback: (entries: IntersectionObserverEntry[]) => void,
      ) {}
      observe(element: Element) {
        observed.set(element, this.callback);
      }
      disconnect() {}
    },
  );
  let finish!: (canvas: HTMLCanvasElement) => void;
  vi.mocked(exportToCanvas)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(document.createElement("canvas"));
  const view = render(
    <div className="fc-board-list">
      <BoardThumbnail
        board={page()}
        canvasSize={{ width: 720, height: 1280, pixelRatio: 2 }}
      />
      <BoardThumbnail board={{ ...page(), id: "two" }} />
    </div>,
  );
  expect(exportToCanvas).not.toHaveBeenCalled();
  const nodes = Array.from(observed.keys());
  expect(parseFloat((nodes[0] as HTMLElement).style.paddingTop)).toBeCloseTo(
    (1280 / 720) * 100,
  );
  act(() =>
    observed.get(nodes[0])!([
      { isIntersecting: true } as IntersectionObserverEntry,
    ]),
  );
  await waitFor(() => expect(exportToCanvas).toHaveBeenCalledTimes(1));
  act(() =>
    observed.get(nodes[1])!([
      { isIntersecting: true } as IntersectionObserverEntry,
    ]),
  );
  expect(exportToCanvas).toHaveBeenCalledTimes(1);
  act(() => finish(document.createElement("canvas")));
  await waitFor(() => expect(exportToCanvas).toHaveBeenCalledTimes(2));
  expect(await screen.findAllByRole("img")).toHaveLength(2);
  act(() =>
    observed.get(nodes[0])!([
      { isIntersecting: false } as IntersectionObserverEntry,
    ]),
  );
  expect(screen.getAllByRole("img")).toHaveLength(1);
  view.unmount();
});

it("uses the prepared page on the first layout without waiting for intersection or showing a status", async () => {
  const board = page();
  const size = { width: 1280, height: 720, pixelRatio: 3 };
  vi.mocked(exportToCanvas).mockResolvedValue(document.createElement("canvas"));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const prepared = await prepareBoardThumbnail(board, size);
  const view = render(<BoardThumbnail board={board} canvasSize={size} />);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("img")).toBe(prepared);
  expect(exportToCanvas).toHaveBeenCalledTimes(1);
  view.unmount();
});
