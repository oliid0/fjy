import { markdownMatches } from "./MarkdownFind";

it("maps Markdown search across inline formatting while keeping blocks and rendered code separate", () => {
  const root = document.createElement("div");
  root.innerHTML =
    "<h1>Lesson <strong>one</strong></h1><p>lesson one</p><p>lesson</p><p>one</p><pre><code>lesson one</code></pre><div aria-hidden='true'>lesson one</div>";
  const hits = markdownMatches(root, /lesson one/gi);
  expect(hits.map((match) => match.text)).toEqual([
    "Lesson one",
    "lesson one",
    "lesson one",
  ]);
  expect(hits[0].range.startContainer.parentElement?.tagName).toBe("H1");
  expect(hits[0].range.endContainer.parentElement?.tagName).toBe("STRONG");
});
