import { jsonTextPrefix } from "./streamingText";

it("does not expose a partial JSON escape or a lone surrogate to speech", () => {
  expect(jsonTextPrefix('{"text":"已\\u75')).toBe("已");
  expect(jsonTextPrefix(String.raw`{"text":"已\u753b\uD83D`)).toBe("已画");
  expect(
    jsonTextPrefix(String.raw`{"text":"已\u753b\uD83D\uDE00\n\"完成\""}`),
  ).toBe('已画😀\n"完成"');
});
it("ignores executable command JSON in a speech preview", () => {
  expect(
    jsonTextPrefix(
      '{"action":"commands","commands":[{"text":"do not speak"}]}',
    ),
  ).toBeUndefined();
});
