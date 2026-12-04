import { exportToBlob } from "@fcboard/fcboard";

import { classroomSummaryInput } from "./classroomSummary";
import { classroomCommands } from "./commands";
import { sceneAPI } from "./test/scene";
import { rasterPagesPdf } from "./pagePdf";
import * as ai from "./ai";

vi.mock("@fcboard/fcboard", async (original) => ({
  ...(await original<typeof import("@fcboard/fcboard")>()),
  exportToBlob: vi.fn(),
}));
vi.mock("./pagePdf", () => ({ rasterPagesPdf: vi.fn() }));

const setup = (count: number) => {
  const api = sceneAPI();
  const pages = Array.from({ length: count }, (_, i) => ({
    id: `page-${i}`,
    name: `白板 ${i + 1}`,
    elements: api.getSceneElements(),
    files: {},
    view: { scrollX: i * 10, scrollY: 0, viewBackgroundColor: "#fff" },
  }));
  const stop = classroomCommands.register("board.pages", "@internal", () => ({
    active: pages.at(-1)?.id,
    boards: pages,
    canvasSize: { width: 1600, height: 900, pixelRatio: 1 },
  }));
  return { api, stop };
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(exportToBlob).mockResolvedValue(
    new Blob(["jpeg"], { type: "image/jpeg" }),
  );
  vi.mocked(rasterPagesPdf).mockResolvedValue(
    new Blob(["%PDF-1.4"], { type: "application/pdf" }),
  );
});
afterEach(() => vi.restoreAllMocks());

it("exports every page in order into a PDF without changing the active board", async () => {
  const host = setup(5);
  try {
    const input = await classroomSummaryInput(host.api);
    expect(exportToBlob).toHaveBeenCalledTimes(5);
    expect(
      vi
        .mocked(exportToBlob)
        .mock.calls.map(([options]) => Number(options.exportingFrame?.x) + 0),
    ).toEqual([0, -10, -20, -30, -40]);
    expect(input.messages[0].content).toContain("5. 白板 5");
    expect(input.pdf).toMatchObject({
      filename: "whiteboard-1-5.pdf",
      data: expect.stringMatching(/^data:application\/pdf;base64,/),
    });
    expect(host.api.updateScene).not.toHaveBeenCalled();
  } finally {
    host.stop();
  }
});

it("extracts notes for every PDF part when the native request limit would be exceeded", async () => {
  const host = setup(3);
  vi.mocked(exportToBlob).mockResolvedValue({ size: 5_000_000 } as Blob);
  const chat = vi
    .spyOn(ai, "chat")
    .mockResolvedValueOnce("前两页推导")
    .mockResolvedValueOnce("最后一页结论");
  try {
    const input = await classroomSummaryInput(host.api);
    expect(chat).toHaveBeenCalledTimes(2);
    expect(chat.mock.calls.map((call) => call[3]?.pdf?.filename)).toEqual([
      "whiteboard-1-2.pdf",
      "whiteboard-3-3.pdf",
    ]);
    expect(JSON.stringify(input.messages)).toContain("前两页推导");
    expect(JSON.stringify(input.messages)).toContain("最后一页结论");
  } finally {
    host.stop();
  }
});

it("stops an obsolete export on board navigation", async () => {
  const host = setup(3);
  vi.mocked(exportToBlob).mockImplementationOnce(async () => {
    classroomCommands.invalidate();
    return new Blob(["jpeg"]);
  });
  try {
    await expect(classroomSummaryInput(host.api)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(rasterPagesPdf).not.toHaveBeenCalled();
  } finally {
    host.stop();
  }
});
