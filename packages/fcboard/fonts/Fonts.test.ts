import { CJK_HAND_DRAWN_FALLBACK_FONT, FONT_FAMILY } from "@fcboard/common";

import type { FcboardTextElement } from "@fcboard/element/types";
import type { Scene } from "@fcboard/element";

import { textFixture } from "../tests/fixtures/elementFixture";

import { Fonts } from "./Fonts";
import { XiaolaiFontFaces } from "./Xiaolai";

afterEach(() => vi.unstubAllGlobals());

it("defers the CJK fallback on empty boards and finishes it before loading Chinese text", async () => {
  const idle: IdleRequestCallback[] = [];
  vi.stubGlobal("requestIdleCallback", (callback: IdleRequestCallback) =>
    idle.push(callback),
  );
  const has = vi.mocked(document.fonts.has);
  has.mockClear();
  const registered = () =>
    new Set(
      has.mock.calls
        .map(([face]) => face)
        .filter((face) => face.family === CJK_HAND_DRAWN_FALLBACK_FONT),
    ).size;

  const fonts = new Fonts({
    getNonDeletedElements: () => [],
  } as unknown as Scene);
  await fonts.loadSceneFonts(true);
  expect(idle).toHaveLength(0);
  Fonts.prepareFallbacks();
  Fonts.prepareFallbacks();
  expect(registered()).toBe(0);
  expect(idle).toHaveLength(1);
  const deadline = { didTimeout: false, timeRemaining: () => 0 };
  idle.shift()!(deadline);
  expect(registered()).toBe(1);
  expect(idle).toHaveLength(1);

  await Fonts.loadElementsFonts([
    {
      ...textFixture,
      fontFamily: FONT_FAMILY.Excalifont,
      text: "白板",
      originalText: "白板",
    } as FcboardTextElement,
  ]);
  expect(registered()).toBe(XiaolaiFontFaces.length);
  has.mockClear();
  idle.shift()!(deadline);
  expect(has).not.toHaveBeenCalled();
  expect(idle).toHaveLength(0);
});
