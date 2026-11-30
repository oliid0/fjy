import {
  EPUB_LOCATION_LENGTH,
  epubMatches,
  epubTextNodes,
} from "./EpubReadingTools";
import { documentBlob, documentMarkup } from "./documentReader";
import { isNativeDocumentInput, nativeDocumentUrl } from "./documentInput";

import type { DocumentInput } from "./documentInput";
import type {
  DocumentOutline,
  DocumentReader,
  EpubHit,
  EpubLocations,
} from "./documentReader";

const localContent = (
  markup: string,
  destination: (href: string) => { index: number; anchor: string } | undefined,
) => {
  const doc = new DOMParser().parseFromString(markup, "text/html");
  doc
    .querySelectorAll(
      "base, meta, script, iframe, video, audio, object, embed, form",
    )
    .forEach((item) => item.remove());
  for (const item of doc.querySelectorAll("*")) {
    const stylesheet =
      item.localName === "link" &&
      item.getAttribute("rel") === "stylesheet" &&
      /^data:text\/css[;,]/i.test(item.getAttribute("href") || "");
    if (item.localName === "link" && !stylesheet) {
      item.remove();
      continue;
    }
    const href = item.localName === "a" && item.getAttribute("href");
    const target = href ? destination(href) : undefined;
    for (const attribute of Array.from(item.attributes)) {
      if (
        /^on/i.test(attribute.name) ||
        (attribute.name === "href" && !stylesheet) ||
        attribute.name === "srcset" ||
        (attribute.name === "src" && !attribute.value.startsWith("data:"))
      ) {
        item.removeAttribute(attribute.name);
      }
    }
    if (target) {
      item.setAttribute("href", "#");
      item.setAttribute("data-fc-epub-index", String(target.index));
      item.setAttribute("data-fc-epub-anchor", target.anchor);
    }
  }
  return doc;
};

export const readEpub = async (
  source: DocumentInput,
): Promise<DocumentReader> => {
  const { default: epub } = await import("epubjs");
  const book = epub(await (await documentBlob(source)).arrayBuffer(), {
    replacements: "base64",
  });
  try {
    await book.ready;
    const [navigation, metadata, cover] = await Promise.all([
      book.loaded.navigation,
      book.loaded.metadata,
      book.coverUrl().catch(() => undefined),
    ]);
    const metadataFields = metadata as unknown as Record<
      string,
      string | undefined
    >;
    const names = new Map<number, string>();
    const bookOrigin = "https://book.local/";
    const destination = (href: string, base = bookOrigin) => {
      try {
        const url = new URL(href, base);
        if (`${url.origin}/` !== bookOrigin) {
          return;
        }
        const section = book.section(url.pathname.slice(1));
        if (section?.linear) {
          return {
            index: section.index,
            anchor: decodeURIComponent(url.hash.slice(1)),
          };
        }
      } catch {}
    };
    type Toc = typeof navigation.toc;
    const walk = (items: Toc): DocumentOutline[] =>
      items.flatMap((item) => {
        const target = destination(item.href);
        const title = item.label.trim();
        if (target && !names.has(target.index)) {
          names.set(target.index, title);
        }
        const children = walk(item.subitems || []);
        return target || children.length
          ? [{ title, ...target, children }]
          : [];
      });
    const outline = walk(navigation.toc);
    const pages: DocumentReader["pages"] = [];
    book.spine.each((section: ReturnType<typeof book.section>) => {
      if (!section.linear) {
        return;
      }
      pages.push({
        index: section.index,
        name: names.get(section.index) || String(pages.length + 1),
      });
    });
    const pending = new Map<number, Promise<Document>>();
    const chapterLengths = new Map<number, number>();
    const lifetime = new AbortController();
    const chapter = (index: number) => {
      const loading = pending.get(index);
      if (loading) {
        return loading;
      }
      const section = book.section(index);
      const next = Promise.resolve(section.render(book.load.bind(book)))
        .then((markup) =>
          localContent(markup, (href) =>
            destination(href, new URL(section.href, bookOrigin).href),
          ),
        )
        .then((doc) => {
          let length = 0;
          for (const node of epubTextNodes(doc)) {
            length += node.length;
          }
          chapterLengths.set(index, length);
          return doc;
        })
        .finally(() => {
          pending.delete(index);
          section.unload();
        });
      pending.set(index, next);
      return next;
    };
    let bookLocations: Promise<EpubLocations> | undefined;
    const locations = () =>
      (bookLocations ??= (async () => {
        let total = 0;
        const chapters: EpubLocations["chapters"] = [];
        for (const { index } of pages) {
          lifetime.signal.throwIfAborted();
          if (!chapterLengths.has(index)) {
            await chapter(index);
          }
          const count = Math.max(
            1,
            Math.ceil(chapterLengths.get(index)! / EPUB_LOCATION_LENGTH),
          );
          chapters.push({ index, first: total, count });
          total += count;
        }
        lifetime.signal.throwIfAborted();
        return { total, chapters };
      })());
    return {
      pages,
      showThumbnails: false,
      outline: async () => outline,
      epub: {
        title: metadata.title?.trim() || source.name,
        author: /^(unknown|n\/a|na|none|anonymous)$/i.test(
          metadata.creator?.trim(),
        )
          ? ""
          : metadata.creator?.trim() || "",
        description: metadata.description,
        cover: cover || undefined,
        series: metadataFields.series?.trim(),
        seriesIndex: metadataFields.seriesIndex?.trim(),
        locations,
        async *search(query, signal) {
          let left = 200;
          for (const { index } of pages) {
            signal.throwIfAborted();
            const doc = await chapter(index);
            signal.throwIfAborted();
            const hits: EpubHit[] = [];
            for (const { offset, length, text, position } of epubMatches(
              doc,
              query,
            )) {
              hits.push({
                index,
                query,
                occurrence: hits.length,
                position,
                excerpt: text.slice(
                  Math.max(0, offset - 48),
                  offset + length + 48,
                ),
              });
              if (--left === 0) {
                break;
              }
            }
            if (hits.length) {
              yield hits;
            }
            if (!left) {
              return;
            }
          }
        },
      },
      render: async (index, _width, signal) => {
        signal?.throwIfAborted();
        const page = await chapter(index);
        signal?.throwIfAborted();
        const styles = Array.from(
          page.querySelectorAll("style, link[rel='stylesheet']"),
          (style) => style.outerHTML,
        ).join("");
        return {
          ratio: 0,
          html: documentMarkup(page.body.innerHTML, styles),
          text: page.body.textContent || "",
        };
      },
      close: () => {
        lifetime.abort();
        book.destroy();
      },
    };
  } catch (error) {
    book.destroy();
    throw error;
  }
};

export const readParquet = async (
  source: DocumentInput,
): Promise<DocumentReader> => {
  const {
    asyncBufferFromUrl,
    parquetMetadataAsync,
    parquetSchema,
    parquetReadObjects,
  } = await import("hyparquet");
  const file = isNativeDocumentInput(source)
    ? await asyncBufferFromUrl({
        url: nativeDocumentUrl(source),
        byteLength: source.size,
      })
    : {
        byteLength: source.size,
        slice: (start: number, end?: number) =>
          source.slice(start, end).arrayBuffer(),
      };
  const metadata = await parquetMetadataAsync(file);
  const columns = parquetSchema(metadata).children.map(
    ({ element }) => element.name,
  );
  const rows = Number(metadata.num_rows);
  const step = 80;
  return {
    pages: Array.from(
      { length: Math.max(1, Math.ceil(rows / step)) },
      (_, index) => ({
        index,
        name: String(index + 1),
      }),
    ),
    showThumbnails: false,
    render: async (index, _width, signal) => {
      signal?.throwIfAborted();
      const data = rows
        ? await parquetReadObjects({
            file,
            metadata,
            rowStart: index * step,
            rowEnd: Math.min(rows, (index + 1) * step),
          })
        : [];
      signal?.throwIfAborted();
      const text = (value: unknown) =>
        value == null
          ? ""
          : typeof value === "object"
          ? JSON.stringify(value, (_key, item) =>
              typeof item === "bigint" ? item.toString() : item,
            )
          : String(value);
      const table = document.createElement("table");
      const headers = table.createTHead().insertRow();
      for (const title of columns) {
        const cell = document.createElement("th");
        cell.textContent = title;
        headers.append(cell);
      }
      const body = table.createTBody();
      for (const row of data) {
        const cells = body.insertRow();
        for (const column of columns) {
          cells.insertCell().textContent = text(row[column]);
        }
      }
      return {
        ratio: 0,
        html: documentMarkup(table.outerHTML),
        text: table.textContent || "",
      };
    },
    close() {},
  };
};

export const readMarkdown = async (
  source: DocumentInput,
): Promise<DocumentReader> => {
  const text = await (await documentBlob(source)).text();
  return {
    pages: [{ index: 0, name: source.name }],
    showThumbnails: false,
    render: async () => ({
      ratio: 0,
      markdown: text,
      text,
    }),
    close() {},
  };
};
