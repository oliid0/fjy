import JSZip from "jszip";

import { epubDisplay, defaultEpubAppearance } from "./EpubReadingTools";
import { readEpub, readMarkdown } from "./extraDocumentReaders";

it("reads an EPUB chapter, searches across the book, and highlights the selected occurrence", async () => {
  const archive = new JSZip();
  archive.file("mimetype", "application/epub+zip");
  archive.file(
    "META-INF/container.xml",
    `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );
  archive.file(
    "book.opf",
    `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="source"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="source">lesson</dc:identifier><dc:title>Classroom book</dc:title><dc:creator>Teacher</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/><item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/><itemref idref="ch2"/></spine></package>`,
  );
  archive.file(
    "nav.xhtml",
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="chapter1.xhtml">First</a></li><li><a href="chapter2.xhtml#section">Second</a></li></ol></nav></body></html>`,
  );
  archive.file(
    "chapter1.xhtml",
    `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>First</title></head><body><p>Find here.</p><p>${"More text. ".repeat(
      160,
    )}</p><a href="chapter2.xhtml#section">See the next chapter</a></body></html>`,
  );
  archive.file(
    "chapter2.xhtml",
    `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Second</title></head><body><p id="section">Find first and find second.</p></body></html>`,
  );
  const bytes = await archive.generateAsync({ type: "arraybuffer" });
  const file = new File([bytes], "classroom.epub");
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes });
  const reader = await readEpub(file);
  try {
    const book = reader.epub!;
    expect(book.title).toBe("Classroom book");
    expect(book.author).toBe("Teacher");
    expect(await reader.outline?.()).toMatchObject([
      { index: 0 },
      { index: 1, anchor: "section" },
    ]);
    const first = await reader.render(0);
    expect(first.html).toContain(
      'data-fc-epub-index="1" data-fc-epub-anchor="section"',
    );
    expect(await book.locations()).toEqual({
      total: 3,
      chapters: [
        { index: 0, first: 0, count: 2 },
        { index: 1, first: 2, count: 1 },
      ],
    });
    expect(epubDisplay(first.html!, defaultEpubAppearance)).toContain(
      'data-fc-epub-location="1"',
    );
    const signal = new AbortController().signal;
    const hits = [];
    for await (const batch of book.search("FIND", signal)) {
      hits.push(...batch);
    }
    expect(hits.map(({ index, occurrence }) => [index, occurrence])).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
    expect(hits.map(({ position }) => position)).toEqual([0, 0, 15]);
    const { html } = await reader.render(1);
    expect(
      epubDisplay(html!, { ...defaultEpubAppearance, size: 16 }, hits[2]),
    ).toContain(
      'Find first and <mark data-fc-epub-hit="true">find</mark> second.',
    );
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(
      book.search("find", cancelled.signal)[Symbol.asyncIterator]().next(),
    ).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    reader.close();
  }
});

it("passes original Markdown source to the editable document frame", async () => {
  const file = new File([], "lesson.markdown");
  Object.defineProperty(file, "text", {
    value: async () => "# Topic\n\n**a**\n",
  });
  const reader = await readMarkdown(file);
  const frame = await reader.render(0);
  expect(frame.markdown).toBe("# Topic\n\n**a**\n");
  expect(frame.text).toBe(frame.markdown);
});
