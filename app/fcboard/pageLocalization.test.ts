import { defaultLang, setLanguage, t } from "@fcboard/fcboard/i18n";

import votePage from "../vote.html?raw";

import transferPage from "../../android/app/src/main/assets/transfer.html?raw";

import { mountBallot } from "./voteBallot";

import { pageLocalization } from "./pageLocalization";
import { nativeErrorMessage } from "./nativeErrorMessage";

afterEach(async () => {
  await setLanguage(defaultLang);
});

const openPage = (html: string) => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const window = frame.contentWindow as Window & typeof globalThis;
  const doc = window.document;
  doc.open();
  doc.write(
    html.replace(
      "__FCBOARD_PAGE_LOCALIZATION__",
      JSON.stringify(pageLocalization()).replace(/</g, "\\u003c"),
    ),
  );
  doc.close();
  const script = [...doc.scripts].find(
    (node) => node.type !== "application/json",
  )!.textContent!;
  return { frame, window, doc, script };
};

it("renders the TypeScript ballot in Spanish and submits selected options", async () => {
  await setLanguage({ code: "es-ES", label: "Spanish" });
  const view = openPage(votePage);
  let selection: number[] = [];
  const fetcher = vi.fn(async (_url: string, options?: { body?: string }) => {
    if (options?.body) {
      selection = JSON.parse(options.body).choices;
    }
    return {
      ok: true,
      json: async () => ({
        topic: "English classroom topic",
        options: ["A", "B"],
        multiple: true,
        accepting: true,
        selection,
      }),
    };
  });
  try {
    mountBallot(
      view.doc,
      pageLocalization(),
      fetcher as unknown as typeof fetch,
      "/session/",
    );
    await vi.waitFor(() =>
      expect(view.doc.querySelectorAll("input[name=choice]")).toHaveLength(2),
    );
    expect(view.doc.documentElement.lang).toBe("es-ES");
    expect(view.doc.querySelector("button")?.textContent).toBe(
      t("fcboard.remotePages.submit"),
    );
    for (const input of view.doc.querySelectorAll("input")) {
      input.click();
    }
    view.doc
      .querySelector("form")!
      .dispatchEvent(new view.window.Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(selection).toEqual([0, 1]));
    await vi.waitFor(() =>
      expect(view.doc.querySelector('[role="status"]')?.textContent).toBe(
        t("fcboard.remotePages.submitted"),
      ),
    );
    expect(fetcher.mock.calls[1][0]).toBe("/session/vote");
  } finally {
    view.frame.remove();
  }
});

it("uses the actual Spanish transfer controls and real upload endpoint, preserving the filename", async () => {
  await setLanguage({ code: "es-ES", label: "Spanish" });
  const view = openPage(transferPage);
  const fetcher = vi.fn().mockResolvedValue({ ok: true });
  view.window.fetch = fetcher;
  try {
    view.window.eval(view.script);
    expect(view.doc.documentElement.lang).toBe("es-ES");
    expect(view.doc.getElementById("send")!.textContent).toBe(
      t("fcboard.remotePages.chooseFiles"),
    );
    const picker = view.doc.getElementById("files") as HTMLInputElement;
    const file = new view.window.File(["actual bytes"], "English lesson.pdf", {
      type: "application/pdf",
    });
    Object.defineProperty(picker, "files", {
      configurable: true,
      value: [file],
    });
    picker.dispatchEvent(new view.window.Event("change"));
    await vi.waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        "upload?name=English%20lesson.pdf",
        expect.objectContaining({ method: "POST", body: file }),
      ),
    );
    await vi.waitFor(() =>
      expect(view.doc.getElementById("status")!.textContent).toBe(
        t("fcboard.remotePages.sent"),
      ),
    );
  } finally {
    view.frame.remove();
  }
});

it("localizes native error feedback without changing its diagnostic source", async () => {
  const diagnostic = "Error: Cloud speech connection interrupted";
  await setLanguage({ code: "zh-CN", label: "Chinese" });
  expect(nativeErrorMessage(diagnostic)).not.toContain("Cloud speech");
  await setLanguage(defaultLang);
  expect(nativeErrorMessage(diagnostic)).toBe(
    "Cloud speech connection interrupted",
  );
  expect(diagnostic).toBe("Error: Cloud speech connection interrupted");
});
