import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { t } from "@fcboard/fcboard/i18n";
import { Capacitor } from "@capacitor/core";

import { render } from "./test/render";
import { IntegratedSearch } from "./IntegratedSearch";
import { classroomCommands } from "./commands";
import { Classroom } from "./native";

vi.mock("./native", () => ({
  Classroom: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    searchBrowser: vi.fn(async () => {}),
  },
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
const button = (key: Parameters<typeof t>[0]) =>
  screen.getByRole("button", { name: t(key) });
it("keeps the same result frame and category while collapsed, restored and moved", async () => {
  render(<IntegratedSearch />);
  await act(async () =>
    classroomCommands.execute({
      name: "search.open",
      args: { keyword: "study" },
    }),
  );
  fireEvent.click(button("fcboard.search_images"));
  const frame = screen.getByTitle(t("fcboard.search_images"));
  expect(frame.getAttribute("src")).toContain("word=study");
  fireEvent.click(button("fcboard.search_hide"));
  expect(frame).not.toBeVisible();
  fireEvent.click(button("fcboard.search"));
  fireEvent.click(button("fcboard.search_switch_side"));
  expect(screen.getByTitle(t("fcboard.search_images"))).toBe(frame);
  expect(frame).toBeVisible();
  fireEvent.click(button("fcboard.search_videos"));
  expect(frame.getAttribute("src")).toContain("pd=video");
  fireEvent.click(button("buttons.close"));
  expect(frame).not.toBeInTheDocument();
});
it("reuses the Android WebView session for navigation and releases it on close", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(700, 80, 280, 500),
  );
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
  render(<IntegratedSearch />);
  await act(async () =>
    classroomCommands.execute({
      name: "search.open",
      args: { keyword: "study" },
    }),
  );
  const bridge = vi.mocked(Classroom.searchBrowser);
  await waitFor(() =>
    expect(bridge).toHaveBeenCalledWith(
      expect.objectContaining({ action: "navigate" }),
    ),
  );
  const id = bridge.mock.calls[0][0].id;
  await act(async () =>
    classroomCommands.execute({
      name: "search.open",
      args: { keyword: "second" },
    }),
  );
  expect(bridge).toHaveBeenCalledWith({
    id,
    action: "navigate",
    url: "https://www.baidu.com/s?wd=second",
  });
  expect(bridge).toHaveBeenCalledWith(
    expect.objectContaining({
      id,
      action: "layout",
      x: 700,
      y: 80,
      width: 280,
      height: 500,
    }),
  );
  expect(button("fcboard.search_back")).toBeDisabled();
  const listener = vi.mocked(Classroom.addListener).mock.calls[0][1] as (
    state: unknown,
  ) => void;
  act(() =>
    listener({ id, back: true, forward: true, loading: false, error: "" }),
  );
  for (const action of ["back", "forward", "reload"] as const) {
    fireEvent.click(button(`fcboard.search_${action}`));
    expect(bridge).toHaveBeenCalledWith({ id, action });
  }
  fireEvent.click(button("fcboard.search_hide"));
  expect(bridge).toHaveBeenCalledWith({ id, action: "hide" });
  fireEvent.click(button("fcboard.search"));
  expect(
    bridge.mock.calls.filter(([options]) => options.action === "open"),
  ).toHaveLength(1);
  fireEvent.click(button("buttons.close"));
  expect(bridge).toHaveBeenCalledWith({ id, action: "close" });
});
