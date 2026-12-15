import { readFileSync } from "node:fs";

import { t, languages, setLanguage } from "@fcboard/fcboard/i18n";
import { factoryResources as sourceResourceNames } from "@fcboard/fcboard/locales/zh-CN.json";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Fcboard } from "@fcboard/fcboard";

import { Capacitor } from "@capacitor/core";

import { Keyboard } from "@fcboard/fcboard/tests/helpers/ui";
import { render as renderEditor } from "@fcboard/fcboard/tests/test-utils";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { render } from "./test/render";
import { classroomCommands } from "./commands";
import { registerBoardAgents } from "./boardAgents";
import { TeachingResources, teachingResources } from "./TeachingResources";
import * as ai from "./ai";
import {
  deleteGeneratedResource,
  generatedResources,
} from "./generatedResources";
import * as resourceStorage from "./generatedResources";
import { interactiveResource } from "./test/interactiveResource";
import { comparisonVisualization } from "./test/comparisonVisualization";
import { Classroom } from "./native";
import { factoryResourceSubjects, resourceMenuTitle } from "./resourceMenus";

vi.mock("./native", () => ({
  Classroom: {
    openWebResource: vi.fn(),
    webResourceAction: vi.fn(),
    addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }),
  },
}));

const api = {} as FcboardImperativeAPI;
beforeEach(() => {
  vi.mocked(Classroom.addListener).mockResolvedValue({ remove: vi.fn() });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  await setLanguage(languages.find((lang) => lang.code === "en")!);
});

it("navigates every original subject submenu, tab and biological group through visible controls", async () => {
  const view = render(<TeachingResources api={api} />);
  await act(async () => {
    await classroomCommands.execute({ name: "resources.open" });
  });
  const nav = within(
    screen.getByRole("navigation", { name: t("fcboard.subject") }),
  );
  const gridCount = () =>
    document.querySelectorAll(".fc-resource-grid > button").length;
  for (const subject of factoryResourceSubjects.filter(
    (subject) => subject.sections,
  )) {
    fireEvent.click(
      nav.getByRole("button", { name: resourceMenuTitle(subject.titleKey) }),
    );
    for (const section of subject.sections!) {
      fireEvent.click(
        nav.getByRole("button", { name: resourceMenuTitle(section.titleKey) }),
      );
      expect(
        nav.getByRole("button", { name: resourceMenuTitle(section.titleKey) }),
      ).toHaveAttribute("aria-current", "page");
      if (section.tabs) {
        for (const tab of section.tabs) {
          fireEvent.click(
            screen.getByRole("tab", { name: resourceMenuTitle(tab.titleKey) }),
          );
          expect(gridCount()).toBe(tab.items!.length);
          expect(
            screen.getByRole("tab", { name: resourceMenuTitle(tab.titleKey) }),
          ).toHaveAttribute("aria-selected", "true");
        }
      } else if (section.groups) {
        expect(screen.queryByRole("tablist")).toBeNull();
        for (const group of section.groups) {
          const region = screen.getByRole("region", {
            name: resourceMenuTitle(group.titleKey),
          });
          expect(within(region).getAllByRole("button")).toHaveLength(
            group.items.length,
          );
        }
      } else {
        expect(gridCount()).toBe(section.items!.length);
        expect(screen.queryByRole("tablist")).toBeNull();
      }
    }
  }
  // Parent selection always returns to the first experiment and its first tab.
  fireEvent.click(
    nav.getByRole("button", { name: resourceMenuTitle("str_physics") }),
  );
  expect(gridCount()).toBe(10);
  const first = screen.getByRole("tab", {
    name: resourceMenuTitle("teach_res_tab_physics_electric_circuit"),
  });
  expect(first).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(first, { key: "End" });
  expect(gridCount()).toBe(12);
  expect(
    screen.getByRole("tab", {
      name: resourceMenuTitle("teach_res_tab_physics_motion"),
    }),
  ).toHaveFocus();
  expect(classroomCommands.read("resources")).toMatchObject({
    navigation: { category: "physics", section: "experiment", tab: "7" },
  });
  view.unmount();
});

it("opens the chemistry quantum experiment at the actual native URL and rejects nonexistent menu IDs", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  vi.mocked(Classroom.openWebResource).mockResolvedValue(undefined);
  const view = render(<TeachingResources api={api} />);
  await act(async () => {
    await expect(
      classroomCommands.execute({
        name: "resources.open",
        args: { category: "chemistry", section: "missing" },
      }),
    ).rejects.toThrow("Unknown teaching resource menu");
    await classroomCommands.execute({
      name: "resources.open",
      args: { category: "chemistry", section: "experiment", tab: "2" },
    });
  });
  const card = document.querySelector<HTMLButtonElement>(
    ".fc-resource-grid > button",
  )!;
  expect(card).toHaveTextContent(
    t("factoryResources.teach_res_item_blackbody_radiation"),
  );
  fireEvent.click(card);
  await waitFor(() =>
    expect(Classroom.openWebResource).toHaveBeenCalledWith({
      url: "https://phet.colorado.edu/sims/html/blackbody-spectrum/latest/blackbody-spectrum_all.html?locale=en",
      language: "en",
      teaching: true,
    }),
  );
  expect(
    screen.queryByRole("dialog", { name: t("fcboard.teaching_resources") }),
  ).toBeNull();
  view.unmount();
});

it("keeps the network PhET home button and removes the redundant function menu entry", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  const view = render(<TeachingResources api={api} />);
  await act(async () => {
    await classroomCommands.execute({
      name: "resources.open",
      args: { category: "web" },
    });
  });
  expect(document.querySelectorAll(".fc-resource-grid > button")).toHaveLength(
    6,
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: new RegExp(t("factoryResources.str_geogebra_phet")),
    }),
  );
  await waitFor(() =>
    expect(Classroom.openWebResource).toHaveBeenCalledWith({
      url: "https://phet.colorado.edu/",
      language: "en",
      teaching: true,
    }),
  );
  await act(async () => {
    await classroomCommands.execute({ name: "resources.open" });
  });
  const nav = screen.getByRole("navigation", { name: t("fcboard.subject") });
  expect(
    within(nav).queryByRole("button", {
      name: resourceMenuTitle("str_function"),
    }),
  ).toBeNull();
  expect(classroomCommands.read("resources")).toMatchObject({
    menus: expect.not.arrayContaining([
      expect.objectContaining({ id: "function" }),
    ]),
  });
  view.unmount();
});

it("inserts the chosen biological stage's actual PNG as one saved, undoable board object", async () => {
  const bytes = readFileSync(
    "public/factory-resources/cell_division_meiosis2_prophase.png",
  );
  const fetchImage = vi.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true,
    blob: async () => new Blob([new Uint8Array(bytes)], { type: "image/png" }),
  } as Response);
  vi.stubGlobal(
    "Image",
    vi.fn(() => {
      const image = document.createElement("img");
      Object.defineProperties(image, {
        naturalWidth: { value: bytes.readUInt32BE(16) },
        naturalHeight: { value: bytes.readUInt32BE(20) },
      });
      Object.defineProperty(image, "src", {
        set: (value: string) => {
          image.setAttribute("src", value);
          queueMicrotask(() => image.dispatchEvent(new Event("load")));
        },
        get: () => image.getAttribute("src") || "",
      });
      return image;
    }),
  );
  let boardApi!: FcboardImperativeAPI;
  const editor = await renderEditor(
    <Fcboard
      handleKeyboardGlobally
      onMount={({ excalidrawAPI }) => {
        boardApi = excalidrawAPI;
      }}
    />,
  );
  const panel = render(<TeachingResources api={boardApi} />);
  try {
    await act(async () => {
      await classroomCommands.execute({
        name: "resources.open",
        args: { category: "biology", section: "division" },
      });
    });
    const group = screen.getByRole("region", {
      name: resourceMenuTitle("teach_res_group_meiosis_second_division"),
    });
    fireEvent.click(
      within(group).getByRole("button", {
        name: new RegExp(t("factoryResources.teach_res_item_prophase")),
      }),
    );
    await waitFor(() => expect(boardApi.getSceneElements()).toHaveLength(1));
    expect(fetchImage).toHaveBeenCalledWith(
      "/factory-resources/cell_division_meiosis2_prophase.png",
    );
    const image = boardApi.getSceneElements()[0];
    if (image.type !== "image" || !image.fileId) {
      throw new Error("Missing biological diagram");
    }
    const file = boardApi.getFiles()[image.fileId];
    expect(file.mimeType).toBe("image/png");
    expect(file.dataURL.split(",")[1]).toBe(bytes.toString("base64"));
    Keyboard.undo();
    expect(boardApi.getSceneElements()).toHaveLength(0);
    Keyboard.redo();
    expect(boardApi.getSceneElements()[0].id).toBe(image.id);
  } finally {
    panel.unmount();
    editor.unmount();
  }
});

it("routes native web actions through inspected control IDs and reports actual browser state", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  const state = {
    open: true,
    loading: false,
    version: "page-one:2",
    canGoBack: false,
    canGoForward: false,
    message: "",
    title: "Force and acceleration",
    text: "6 m/s²",
    controls: [
      {
        id: "w1",
        role: "input",
        label: "Force",
        value: "12",
        disabled: false,
        readonly: false,
        bounds: { x: 0, y: 0, width: 120, height: 30 },
      },
    ],
  };
  vi.mocked(Classroom.webResourceAction).mockResolvedValue(state);
  const view = render(<TeachingResources api={api} />);
  await act(async () => {
    expect(await classroomCommands.execute({ name: "web.action" })).toEqual(
      state,
    );
    expect(
      await classroomCommands.execute({
        name: "web.action",
        args: {
          action: "set",
          version: state.version,
          control: "w1",
          value: 12,
        },
      }),
    ).toEqual(state);
  });
  expect(Classroom.webResourceAction).toHaveBeenLastCalledWith({
    action: "set",
    version: state.version,
    control: "w1",
    value: 12,
  });
  expect(classroomCommands.read("resources")).toMatchObject({ web: state });
  view.unmount();
});

it("rejects native web selectors, scripts, stale requests and missing inspected IDs before dispatch", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  const view = render(<TeachingResources api={api} />);
  const request = new AbortController();
  request.abort();
  await act(async () => {
    for (const args of [
      { action: "click", selector: "#force", version: "v1", control: "w1" },
      { action: "read", script: "document.body.remove()" },
      { action: "click", version: "v1" },
      { action: "set", control: "w1", value: 12 },
      { action: "run" },
      { action: "move", version: "v1", x: "bad", y: 20 },
      { action: "resize", version: "v1", width: 400 },
      { action: "read", signal: request.signal },
    ]) {
      await expect(
        classroomCommands.execute({ name: "web.action", args }),
      ).rejects.toThrow();
    }
  });
  expect(Classroom.webResourceAction).not.toHaveBeenCalled();
  view.unmount();
});

it("keeps the factory resource searchable by its original name when the interface is English", async () => {
  render(<TeachingResources api={api} />);
  const query = sourceResourceNames.teach_res_math_concept_number_compare;
  await act(async () => {
    await classroomCommands.execute({
      name: "resources.open",
      args: { query },
    });
  });
  expect(
    screen.getByRole("button", {
      name: (name) =>
        name.startsWith(
          t("factoryResources.teach_res_math_concept_number_compare"),
        ),
    }),
  ).toBeVisible();
  let result: unknown;
  await act(async () => {
    result = await classroomCommands.execute({
      name: "resources.list",
      args: { query },
    });
  });
  expect(result).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: teachingResources.find(
          (item) => item.titleKey === "teach_res_math_concept_number_compare",
        )!.id,
        category: "math",
      }),
    ]),
  );
});

it("opens the source math tools submenu and the other-category scoreboard through their visible controls", async () => {
  render(<TeachingResources api={api} />);
  await act(async () => {
    await classroomCommands.execute({
      name: "resources.open",
      args: { category: "math", section: "tool" },
    });
  });
  expect(
    screen.queryByRole("tab", {
      name: t("fcboard.resourceMenu.teach_res_tab_math_concept"),
    }),
  ).toBeNull();
  expect(
    screen.getByRole("button", {
      name: new RegExp(
        t("factoryResources.teach_res_math_tool_statistics_chart"),
      ),
    }),
  ).toBeVisible();
  fireEvent.click(
    screen.getByRole("button", {
      name: t("fcboard.resourceMenu.teach_res_sub_math_experiment"),
    }),
  );
  expect(
    screen.getByRole("tab", {
      name: t("fcboard.resourceMenu.teach_res_tab_math_concept"),
    }),
  ).toBeVisible();
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.other_resources") }),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: new RegExp(t("factoryResources.teach_res_other_scoreboard")),
    }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("dialog", { name: t("fcboard.scoreBoard.title") }),
    ).toBeVisible(),
  );
  fireEvent.click(screen.getByRole("button", { name: t("buttons.close") }));
  expect(
    screen.getByRole("dialog", { name: t("fcboard.teaching_resources") }),
  ).toBeVisible();
});

it("discards a resource if the visible courseware closes while its catalogue is loading", async () => {
  let finish!: (items: []) => void;
  const loading = new Promise<[]>((resolve) => {
    finish = resolve;
  });
  const storage = vi
    .spyOn(resourceStorage, "generatedResources")
    .mockReturnValue(loading);
  let visible: { id: string; page: number; ink: [] } | undefined = {
    id: "document-one",
    page: 1,
    ink: [],
  };
  const context = classroomCommands.context("document", () => visible);
  const view = render(<TeachingResources api={api} />);
  const pending = classroomCommands.execute({
    name: "resources.use",
    args: { id: teachingResources.find((item) => item.asset)!.id },
  });
  try {
    await act(async () => {
      visible = undefined;
      finish([]);
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    });
  } finally {
    view.unmount();
    context();
    storage.mockRestore();
  }
});

it("uses original translated resource names for searching, display and the experiment language", async () => {
  await setLanguage(languages.find((lang) => lang.code === "de-DE")!);
  render(<TeachingResources api={api} />);
  await act(async () => {
    await classroomCommands.execute({ name: "resources.open" });
  });
  fireEvent.change(
    screen.getByRole("textbox", { name: t("fcboard.search_resources") }),
    { target: { value: "Zahlenvergleich" } },
  );
  const resource = screen.getByRole("button", { name: /Zahlenvergleich/ });
  fireEvent.click(resource);
  await waitFor(() =>
    expect(screen.getByTitle("Zahlenvergleich")).toBeVisible(),
  );
  expect(
    new URL(
      screen.getByTitle("Zahlenvergleich").getAttribute("src")!,
    ).searchParams.get("locale"),
  ).toBe("de");
});

it("retains the selected subject when the query is empty and keeps source IDs stable", async () => {
  await setLanguage(languages.find((lang) => lang.code === "en")!);
  render(<TeachingResources api={api} />);
  await act(async () => {
    await classroomCommands.execute({ name: "resources.open" });
  });
  fireEvent.click(
    screen.getByRole("button", {
      name: t("fcboard.resourceMenu.teach_res_menu_math"),
    }),
  );
  expect(document.querySelectorAll(".fc-resource-grid > button")).toHaveLength(
    teachingResources.filter(
      (item) =>
        item.category === "math" &&
        item.titleKey.startsWith("teach_res_math_concept_"),
    ).length,
  );
  expect(screen.getByRole("button", { name: /Number Compare/ })).toBeVisible();
  fireEvent.click(
    screen.getByRole("tab", {
      name: t("fcboard.resourceMenu.teach_res_tab_math_application"),
    }),
  );
  expect(screen.queryByRole("button", { name: /Number Compare/ })).toBeNull();
  expect(document.querySelectorAll(".fc-resource-grid > button")).toHaveLength(
    teachingResources.filter((item) =>
      item.titleKey.startsWith("teach_res_math_application_"),
    ).length,
  );
});

it("generates, discovers and reuses an interactive lesson through the same canvas insertion command", async () => {
  const chat = vi
    .spyOn(ai, "chat")
    .mockResolvedValue(JSON.stringify(interactiveResource));
  const insert = vi.fn().mockReturnValue({ ids: ["actual-lesson-object"] });
  const release = classroomCommands.register(
    "canvas.resource",
    "@internal",
    insert,
  );
  const view = render(<TeachingResources api={api} />);
  let id = "";
  try {
    await act(async () => {
      const result = (await classroomCommands.execute({
        name: "resources.generate",
        args: { prompt: "force" },
      })) as { id: string; ids: string[] };
      id = result.id;
      expect(result.ids).toEqual(["actual-lesson-object"]);
    });
    const listed = (await classroomCommands.execute({
      name: "resources.list",
      args: { query: "Force" },
    })) as { id: string; kind: string }[];
    expect(listed).toContainEqual(
      expect.objectContaining({ id, kind: "interactive" }),
    );
    await act(async () => {
      await expect(
        classroomCommands.execute({ name: "resources.use", args: { id } }),
      ).resolves.toMatchObject({ ids: ["actual-lesson-object"] });
    });
    expect(insert).toHaveBeenCalledTimes(2);
    expect(insert.mock.calls[0][0].resource).toEqual(
      insert.mock.calls[1][0].resource,
    );
  } finally {
    view.unmount();
    release();
    chat.mockRestore();
    if (id) {
      await deleteGeneratedResource(id);
    }
  }
});

it("opens the browser keyword in one results viewport and switches between real Baidu tabs", async () => {
  await setLanguage(languages.find((lang) => lang.code === "zh-CN")!);
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
  const view = render(<TeachingResources api={api} />);
  try {
    await act(async () => {
      await classroomCommands.execute({
        name: "web.open",
        args: { browserKeyword: "海粟" },
      });
    });
    const panel = screen.getByRole("dialog", { name: t("fcboard.website") });
    const content = within(panel);
    const address = () => new URL(panel.querySelector("iframe")!.src);
    expect(address().origin + address().pathname).toBe("https://m.baidu.com/s");
    expect(address().searchParams.get("wd")).toBe("海粟");
    fireEvent.click(
      content.getByRole("button", { name: t("fcboard.search_images") }),
    );
    expect(address().searchParams.get("pd")).toBe("image_content");
    expect(address().searchParams.get("word")).toBe("海粟");
    fireEvent.click(
      content.getByRole("button", { name: t("fcboard.search_videos") }),
    );
    expect(address().searchParams.get("pd")).toBe("video");
    const search = content.getByRole("textbox", { name: t("fcboard.search") });
    fireEvent.change(search, { target: { value: "刘海粟" } });
    fireEvent.click(content.getByRole("button", { name: t("fcboard.search") }));
    expect(address().searchParams.get("pd")).toBe("video");
    expect(address().searchParams.get("word")).toBe("刘海粟");
    expect(panel.querySelectorAll("iframe")).toHaveLength(1);
  } finally {
    view.unmount();
  }
});

it("uses Google for other languages and keeps the keyword across tabs", async () => {
  await setLanguage(languages.find((lang) => lang.code === "en")!);
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
  const view = render(<TeachingResources api={api} />);
  try {
    await act(async () => {
      await classroomCommands.execute({
        name: "web.open",
        args: { browserKeyword: "ww" },
      });
    });
    const panel = screen.getByRole("dialog", { name: t("fcboard.website") });
    const content = within(panel);
    const link = content.getByRole("link", {
      name: t("fcboard.open_in_browser"),
    });
    expect(link).toHaveAttribute("href", "https://www.google.com/search?q=ww");
    expect(panel.querySelector("iframe")).toBeNull();
    fireEvent.click(
      content.getByRole("button", { name: t("fcboard.search_images") }),
    );
    expect(link).toHaveAttribute(
      "href",
      "https://www.google.com/search?q=ww&udm=2",
    );
    fireEvent.click(
      content.getByRole("button", { name: t("fcboard.search_videos") }),
    );
    expect(link).toHaveAttribute(
      "href",
      "https://www.google.com/search?q=ww&udm=7",
    );
    fireEvent.change(
      content.getByRole("textbox", { name: t("fcboard.search") }),
      {
        target: { value: "waterfall & river" },
      },
    );
    fireEvent.click(content.getByRole("button", { name: t("fcboard.search") }));
    expect(link).toHaveAttribute(
      "href",
      "https://www.google.com/search?q=waterfall+%26+river&udm=7",
    );
  } finally {
    view.unmount();
  }
});

it("opens Insert Website at the original right-hand margin and vertical center while leaving the board available", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
  const view = render(<TeachingResources api={api} />);
  try {
    await act(async () => {
      await classroomCommands.execute({
        name: "web.open",
        args: { url: "https://example.test/" },
      });
    });
    const panel = document.querySelector<HTMLElement>(".fc-web-resource")!;
    const width = Math.min(400, innerWidth - 32);
    const height = Math.min(600, innerHeight - 24);
    expect(panel).toHaveStyle({
      left: `${innerWidth - width - 12}px`,
      top: `${(innerHeight - height) / 2}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
    expect(panel).not.toHaveAttribute("aria-modal", "true");
    expect(panel.querySelector("iframe")).toHaveAttribute(
      "src",
      "https://example.test/",
    );
    const board = document.createElement("canvas");
    board.className = "interactive";
    document.body.append(board);
    const draw = vi.fn();
    board.addEventListener("pointerdown", draw);
    try {
      fireEvent.pointerDown(board);
      expect(document.querySelector(".fc-web-resource")).toBeNull();
      expect(draw).toHaveBeenCalledTimes(1);
    } finally {
      board.remove();
    }
  } finally {
    view.unmount();
  }
});

it("opens an online teaching experiment in a centered window separate from ordinary website placement", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
  const view = render(<TeachingResources api={api} />);
  try {
    await act(async () => {
      await classroomCommands.execute({
        name: "resources.open",
        args: { category: "web" },
      });
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: new RegExp(t("factoryResources.str_geogebra_phet")),
      }),
    );
    await waitFor(() =>
      expect(document.querySelector(".fc-web-resource")).not.toBeNull(),
    );
    const width = Math.min(900, innerWidth - 32);
    expect(document.querySelector(".fc-web-resource")).toHaveStyle({
      left: `${(innerWidth - width) / 2}px`,
      width: `${width}px`,
    });
  } finally {
    view.unmount();
  }
});

it("generates independent teaching resources concurrently from the actual visible page image", async () => {
  const finishes: ((value: string) => void)[] = [];
  const chat = vi
    .spyOn(ai, "chat")
    .mockImplementation(() => new Promise((resolve) => finishes.push(resolve)));
  const insert = vi.fn().mockReturnValue({ ids: ["actual-resource"] });
  const releases = [
    classroomCommands.register("canvas.resource", "@internal", insert),
    classroomCommands.register("canvas.snapshot", "@internal", () => ({
      text: "Newton second law",
      image: "data:image/png;base64,current-page",
      name: "forces.pdf",
      page: 2,
    })),
  ];
  const view = render(<TeachingResources api={api} />);
  const ids: string[] = [];
  try {
    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    act(() => {
      first = classroomCommands.execute({
        name: "resources.generate",
        args: { prompt: "first force demonstration" },
      });
      second = classroomCommands.execute({
        name: "resources.generate",
        args: { prompt: "second acceleration demonstration" },
      });
    });
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(chat.mock.calls[0][1]?.aborted).toBe(false);
    for (const call of chat.mock.calls) {
      expect(JSON.stringify(call[0][1].content)).toContain(
        "data:image/png;base64,current-page",
      );
      expect(JSON.stringify(call[0][1].content)).toContain("forces.pdf");
    }
    await act(async () => {
      finishes[1](JSON.stringify(interactiveResource));
      const result = (await second) as { id: string };
      ids.push(result.id);
    });
    expect(chat.mock.calls[0][1]?.aborted).toBe(false);
    expect(insert).toHaveBeenCalledTimes(1);
    await act(async () => {
      finishes[0](JSON.stringify(interactiveResource));
      const result = (await first) as { id: string };
      ids.push(result.id);
    });
    expect(new Set(ids).size).toBe(2);
    expect(insert).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    releases.forEach((release) => release());
    await Promise.all(ids.map(deleteGeneratedResource));
  }
});

it("prepares a reusable resource without drawing and waits for its actual task before use", async () => {
  let finish!: (value: string) => void;
  const chat = vi.spyOn(ai, "chat").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const insert = vi.fn().mockReturnValue({ ids: ["prepared-resource-object"] });
  const stopAgents = registerBoardAgents();
  const releases = [
    classroomCommands.register("canvas.resource", "@internal", insert),
    classroomCommands.register("canvas.snapshot", "@internal", () => ({
      text: "current actual physics notes",
      image: "data:image/png;base64,prepare-source",
    })),
  ];
  const view = render(<TeachingResources api={api} />);
  let id = "";
  try {
    let task!: { id: string };
    await act(async () => {
      task = (await classroomCommands.execute({
        name: "agent.start",
        args: {
          role: "resource",
          prompt: "prepare force animation",
          command: {
            name: "resources.prepare",
            args: { prompt: "force animation" },
          },
        },
      })) as { id: string };
    });
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    expect(insert).not.toHaveBeenCalled();
    expect(JSON.stringify(chat.mock.calls[0][0][1].content)).toContain(
      "data:image/png;base64,prepare-source",
    );
    let use!: Promise<unknown>;
    let finished = false;
    act(() => {
      use = classroomCommands
        .execute({ name: "resources.use", args: { taskId: task.id } })
        .then((value) => {
          finished = true;
          return value;
        });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(finished).toBe(false);
    expect(insert).not.toHaveBeenCalled();
    await act(async () => {
      finish(JSON.stringify(interactiveResource));
      const result = (await use) as { inserted: string; ids: string[] };
      id = result.inserted;
      expect(result.ids).toEqual(["prepared-resource-object"]);
    });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert.mock.calls[0][0].resource.id).toBe(id);
    expect(
      await classroomCommands.execute({
        name: "agent.inspect",
        args: { id: task.id },
      }),
    ).toMatchObject({ state: "completed", result: { id } });
  } finally {
    view.unmount();
    stopAgents();
    releases.forEach((release) => release());
    if (id) {
      await deleteGeneratedResource(id);
    }
  }
});

it("uses Vega from the visible AI teaching-resource button and reuses the saved comparison", async () => {
  const chat = vi
    .spyOn(ai, "chat")
    .mockResolvedValue(
      JSON.stringify({ ...comparisonVisualization, title: "函数比较" }),
    );
  const insert = vi.fn().mockReturnValue({ ids: ["actual-chart-object"] });
  const release = classroomCommands.register(
    "canvas.resource",
    "@internal",
    insert,
  );
  const view = render(<TeachingResources api={api} />);
  let id = "";
  try {
    await act(async () => {
      await classroomCommands.execute({ name: "resources.open" });
    });
    fireEvent.change(
      screen.getByRole("textbox", { name: t("fcboard.search_resources") }),
      { target: { value: "可视化比较 y=x+1 和 y=1/x" } },
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: t("fcboard.generate_teaching_resource_with_ai"),
      }),
    );
    expect(
      screen.getByRole("button", {
        name: t("fcboard.generate_teaching_resource_with_ai"),
      }),
    ).toBeEnabled();
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.my_resources") }),
    );
    const card = await screen.findByRole("button", { name: "函数比较" });
    expect(insert).not.toHaveBeenCalled();
    fireEvent.click(card);
    await waitFor(() => expect(insert).toHaveBeenCalledTimes(1));
    const resource = insert.mock.calls[0][0].resource;
    id = resource.id;
    expect(resource.visualization).toEqual(comparisonVisualization);
    expect(resource.html).toContain("A (0.62, 1.62)");
    expect(chat).toHaveBeenCalledTimes(1);
    const guidance = chat.mock.calls[0][0][0].content;
    expect(guidance).toContain("branch_id");
    expect(guidance).toContain("(-1+sqrt(5))/2");
    await act(async () => {
      await classroomCommands.execute({ name: "resources.use", args: { id } });
    });
    expect(insert).toHaveBeenCalledTimes(2);
    expect(insert.mock.calls[1][0].resource).toEqual(resource);
    expect(chat).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    release();
    if (id) {
      await deleteGeneratedResource(id);
    }
  }
});

it("prepares a chart topic through the same generator without inserting it", async () => {
  const chat = vi
    .spyOn(ai, "chat")
    .mockResolvedValue(
      JSON.stringify({ ...comparisonVisualization, title: "Function plots" }),
    );
  const insert = vi.fn();
  const release = classroomCommands.register(
    "canvas.resource",
    "@internal",
    insert,
  );
  const view = render(<TeachingResources api={api} />);
  let id = "";
  try {
    await act(async () => {
      const result = (await classroomCommands.execute({
        name: "resources.prepare",
        args: { prompt: "Function plots comparing y=x+1 and y=1/x" },
      })) as { id: string };
      id = result.id;
    });
    expect(insert).not.toHaveBeenCalled();
    expect(
      (await resourceStorage.generatedResources()).find(
        (item) => item.id === id,
      )?.visualization,
    ).toEqual(comparisonVisualization);
    expect(chat.mock.calls[0][0][0].content).toContain("geoshape");
  } finally {
    view.unmount();
    release();
    if (id) {
      await deleteGeneratedResource(id);
    }
  }
});

it("queues repeated gallery requests and deletes selected results without inserting", async () => {
  const finish: ((value: string) => void)[] = [];
  const chat = vi
    .spyOn(ai, "chat")
    .mockImplementation(() => new Promise((resolve) => finish.push(resolve)));
  const view = render(<TeachingResources api={api} />);
  const titles = ["Gallery experiment A", "Gallery experiment B"];
  try {
    await act(async () => {
      await classroomCommands.execute({ name: "resources.open" });
    });
    const button = screen.getByRole("button", {
      name: t("fcboard.generate_teaching_resource_with_ai"),
    });
    expect(button.textContent).toBe("");
    fireEvent.change(
      screen.getByRole("textbox", { name: t("fcboard.search_resources") }),
      { target: { value: "force and acceleration" } },
    );
    expect(chat).not.toHaveBeenCalled();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(finish).toHaveLength(2));
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.my_resources") }),
    );
    expect(
      screen.getAllByText(t("fcboard.generating_teaching_resource")),
    ).toHaveLength(2);
    await act(async () => {
      for (const i of [1, 0]) {
        finish[i](JSON.stringify({ ...interactiveResource, title: titles[i] }));
      }
    });
    const first = await screen.findByRole("button", { name: titles[0] });
    const second = await screen.findByRole("button", { name: titles[1] });
    expect(screen.queryByText(t("labels.delete"), { exact: false })).toBeNull();
    fireEvent.contextMenu(first);
    expect(first).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(second);
    fireEvent.click(
      screen.getByRole("button", { name: `${t("labels.delete")} (2)` }),
    );
    await waitFor(() => expect(first).not.toBeInTheDocument());
    expect(second).not.toBeInTheDocument();
    expect(
      (await generatedResources()).some((item) => titles.includes(item.title)),
    ).toBe(false);
  } finally {
    view.unmount();
    for (const item of await generatedResources()) {
      if (titles.includes(item.title)) {
        await deleteGeneratedResource(item.id);
      }
    }
  }
});
