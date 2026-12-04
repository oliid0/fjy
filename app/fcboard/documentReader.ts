import { t } from "@fcboard/fcboard/i18n";

import { isNativeDocumentInput, nativeDocumentUrl } from "./documentInput";

import type { NativeSheetPage, OfficeSheet } from "./officeSheets";
import type { DocumentInput } from "./documentInput";

export type DocumentPage = {
  index: number;
  name: string;
  sheet?: { name: string; start: number; end: number };
};
export type DocumentMatch = {
  left: number;
  top: number;
  width: number;
  height: number;
};
export type DocumentSearchOptions = {
  matchCase?: boolean;
  wholeWords?: boolean;
};
export type DocumentSearchHit = DocumentMatch[];
export type DocumentAttachment = { id: string; file: File };
export type DocumentLayer = { id: string; title: string; visible: boolean };
export type DocumentOutline = {
  title: string;
  index?: number;
  anchor?: string;
  children: DocumentOutline[];
};
export type DocumentFrame = {
  ratio: number;
  naturalWidth?: number;
  text: string;
  image?: Blob;
  html?: string;
  word?: Blob;
  markdown?: string;
  sheet?: OfficeSheet;
  openDocument?: Blob;
};
export type EpubHit = {
  index: number;
  query: string;
  occurrence: number;
  excerpt: string;
  position: number;
};
export type EpubLocations = {
  total: number;
  chapters: { index: number; first: number; count: number }[];
};
export type EpubBook = {
  title: string;
  author: string;
  description: string;
  cover?: string;
  series?: string;
  seriesIndex?: string;
  locations: () => Promise<EpubLocations>;
  search: (query: string, signal: AbortSignal) => AsyncIterable<EpubHit[]>;
};
export type DocumentReader = {
  pages: DocumentPage[];
  showThumbnails: boolean;
  epub?: EpubBook;
  outline?: () => Promise<DocumentOutline[]>;
  attachments?: () => Promise<DocumentAttachment[]>;
  layers?: () => Promise<DocumentLayer[]>;
  setLayer?: (id: string, visible: boolean) => Promise<void>;
  find?: (
    index: number,
    query: string,
    signal: AbortSignal,
    options?: DocumentSearchOptions,
  ) => Promise<DocumentSearchHit[]>;
  render: (
    index: number,
    width?: number,
    signal?: AbortSignal,
  ) => Promise<DocumentFrame>;
  textLayer?: (
    index: number,
    width: number,
    container: HTMLElement,
    signal: AbortSignal,
  ) => Promise<void>;
  text?: (index: number) => Promise<string>;
  close: () => void;
};

const pagesOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    index,
    name: String(index + 1),
  }));

const unavailable = () => new Error(t("alerts.couldNotLoadInvalidFile"));

const request = async (url: string, signal?: AbortSignal) => {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw unavailable();
  }
  return response;
};

export const documentBlob = async (source: DocumentInput) =>
  isNativeDocumentInput(source)
    ? (await request(nativeDocumentUrl(source))).blob()
    : source;

export const documentMime = (source: DocumentInput) =>
  isNativeDocumentInput(source) ? source.mime : source.type;

export const documentCanvasBlob = (
  canvas: HTMLCanvasElement,
  mime = "image/png",
) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(unavailable())),
      mime,
    ),
  );

const canvasFor = (width: number, height: number) => {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width));
  canvas.height = Math.max(1, Math.ceil(height));
  return canvas;
};

const readPdf = async (source: DocumentInput): Promise<DocumentReader> => {
  const [pdf, worker, assets] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
    import("./documentPdfResources"),
  ]);
  pdf.GlobalWorkerOptions.workerSrc = worker.default;
  const rangeChunkSize = 262144;
  let transferError: unknown;
  let failTransfer!: (failure: unknown) => void;
  const transferFailed = new Promise<never>((_resolve, reject) => {
    failTransfer = reject;
  });
  void transferFailed.catch(() => {});
  let stop = () => {};
  let input:
    | { data: ArrayBuffer }
    | { range: InstanceType<typeof pdf.PDFDataRangeTransport> };
  if (isNativeDocumentInput(source)) {
    const url = nativeDocumentUrl(source);
    const { size } = source;
    const transfer = new AbortController();
    const part = async (begin: number, end: number) => {
      // WebView applies a Range header to intercepted streams a second time.
      // Native storage seeks once; keep the byte window out of that header.
      const reply = await fetch(`${url}?range=${begin}-${end - 1}`, {
        signal: transfer.signal,
      });
      if (
        reply.status !== 206 ||
        reply.headers.get("Content-Range") !==
          `bytes ${begin}-${end - 1}/${size}`
      ) {
        throw unavailable();
      }
      const received = new Uint8Array(await reply.arrayBuffer());
      if (received.length !== end - begin) {
        throw unavailable();
      }
      return received;
    };
    class NativePdfRange extends pdf.PDFDataRangeTransport {
      requestDataRange(begin: number, end: number) {
        void part(begin, end)
          .then((bytes) => {
            if (!transfer.signal.aborted) {
              this.onDataRange(begin, bytes);
            }
          })
          .catch((failure) => {
            if (!transfer.signal.aborted) {
              transferError = failure;
              failTransfer(failure);
              stop();
            }
          });
      }
      abort() {
        transfer.abort();
      }
    }
    const first = await part(0, Math.min(rangeChunkSize, size));
    input = { range: new NativePdfRange(size, first, true) };
  } else {
    input = { data: await source.arrayBuffer() };
  }
  const loading = pdf.getDocument({
    ...input,
    rangeChunkSize,
    disableStream: true,
    disableAutoFetch: true,
    isEvalSupported: false,
    useWorkerFetch: false,
    CMapReaderFactory: assets.DocumentCMapReader,
    StandardFontDataFactory: assets.DocumentStandardFontReader,
  });
  stop = () => void loading.destroy().catch(() => {});
  try {
    const document = await Promise.race([loading.promise, transferFailed]);
    const optionalContent = document.getOptionalContentConfig();
    void optionalContent.catch(() => {});
    let lastText: { index: number; result: Promise<string> } | undefined;
    const text = (index: number) => {
      if (lastText?.index === index) {
        return lastText.result;
      }
      const result = document
        .getPage(index + 1)
        .then((page) => page.getTextContent())
        .then((content) =>
          content.items
            .map((item) =>
              "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "",
            )
            .join("")
            .trim(),
        );
      lastText = { index, result };
      void result.catch(() => {
        if (lastText?.result === result) {
          lastText = undefined;
        }
      });
      return result;
    };
    return {
      pages: pagesOf(document.numPages),
      showThumbnails: true,
      textLayer: async (index, width, container, signal) => {
        const page = await document.getPage(index + 1);
        signal.throwIfAborted();
        const scale = width / page.getViewport({ scale: 1 }).width;
        const layer = new pdf.TextLayer({
          textContentSource: page.streamTextContent(),
          container,
          viewport: page.getViewport({ scale }),
        });
        container.style.setProperty("--scale-factor", String(scale));
        const cancel = () => layer.cancel();
        signal.addEventListener("abort", cancel, { once: true });
        try {
          await layer.render();
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      },
      text,
      attachments: async () => {
        const attachments = (await document.getAttachments()) as Record<
          string,
          {
            filename: string;
            content: Uint8Array;
          }
        > | null;
        return Object.entries(attachments || {}).map(
          ([id, { filename, content }]) => ({
            id,
            file: new File(
              [Uint8Array.from(content)],
              filename.split(/[\\/]/).pop() || id,
            ),
          }),
        );
      },
      layers: async () => {
        const config = await optionalContent;
        const groups = (config.getGroups() || {}) as Record<
          string,
          { name?: string; visible: boolean }
        >;
        return Object.entries(groups).map(([id, group]) => ({
          id,
          title: group.name || id,
          visible: group.visible,
        }));
      },
      setLayer: async (id, visible) => {
        const config = await optionalContent;
        if (!config.getGroup(id)) {
          throw unavailable();
        }
        config.setVisibility(id, visible);
      },
      find: async (index, query, signal, options = {}) => {
        signal.throwIfAborted();
        const page = await document.getPage(index + 1);
        const content = await page.getTextContent();
        signal.throwIfAborted();
        const viewport = page.getViewport({ scale: 1 });
        const positions: {
          start: number;
          end: number;
          position: DocumentMatch;
          rtl: boolean;
        }[] = [];
        let text = "";
        const normalized = (value: string) => {
          const text = value.normalize("NFKC").replace(/\s+/g, " ");
          return options.matchCase ? text : text.toLowerCase();
        };
        for (const item of content.items) {
          if (!("str" in item) || !item.str) {
            continue;
          }
          const itemText = normalized(item.str);
          const start = text.length;
          text += itemText + (item.hasEOL ? " " : "");
          const [a, b, , , x, y] = pdf.Util.transform(
            viewport.transform,
            item.transform,
          );
          const left = Math.min(x, x + (a < 0 ? -item.width : item.width));
          const height = Math.max(item.height, Math.abs(b), 1);
          positions.push({
            start,
            end: start + itemText.length,
            rtl: item.dir === "rtl",
            position: {
              left: (left / viewport.width) * 100,
              top: ((y - height) / viewport.height) * 100,
              width: (Math.max(item.width, 1) / viewport.width) * 100,
              height: (height / viewport.height) * 100,
            },
          });
        }
        const value = normalized(query.trim());
        const found: DocumentSearchHit[] = [];
        const word = /[\p{L}\p{N}\p{M}_]/u;
        for (
          let at = text.indexOf(value);
          value && at !== -1;
          at = text.indexOf(value, at + value.length)
        ) {
          const end = at + value.length;
          if (
            options.wholeWords &&
            (word.test(text[at - 1] || "") || word.test(text[end] || ""))
          ) {
            continue;
          }
          const boxes = positions
            .filter((item) => item.start < end && item.end > at)
            .map((item) => {
              const length = item.end - item.start;
              const start = (Math.max(at, item.start) - item.start) / length;
              const finish = (Math.min(end, item.end) - item.start) / length;
              const { left, width, ...box } = item.position;
              return {
                ...box,
                left: left + width * (item.rtl ? 1 - finish : start),
                width: width * (finish - start),
              };
            });
          if (boxes.length) {
            found.push(boxes);
          }
        }
        return found;
      },
      outline: async () => {
        type Nodes = NonNullable<
          Awaited<ReturnType<typeof document.getOutline>>
        >;
        const read = async (nodes: Nodes): Promise<DocumentOutline[]> => {
          const result: DocumentOutline[] = [];
          for (const node of nodes) {
            let index: number | undefined;
            try {
              const destination =
                typeof node.dest === "string"
                  ? await document.getDestination(node.dest)
                  : node.dest;
              const ref = destination?.[0];
              if (ref !== undefined && ref !== null) {
                index =
                  typeof ref === "number"
                    ? ref
                    : await document.getPageIndex(ref);
              }
            } catch {
              // The entry can still group valid child bookmarks.
            }
            const children = await read(node.items);
            if (index !== undefined || children.length) {
              result.push({ title: node.title, index, children });
            }
          }
          return result;
        };
        return read((await document.getOutline()) || []);
      },
      render: async (index, width = 1280, signal) => {
        signal?.throwIfAborted();
        const page = await document.getPage(index + 1);
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(
          width / base.width,
          4096 / Math.max(base.width, base.height),
          Math.sqrt(4_000_000 / (base.width * base.height)),
        );
        const viewport = page.getViewport({ scale });
        const canvas = canvasFor(viewport.width, viewport.height);
        const canvasContext = canvas.getContext("2d");
        if (!canvasContext) {
          throw unavailable();
        }
        const task = page.render({
          canvasContext,
          viewport,
          optionalContentConfigPromise: optionalContent,
        });
        const abort = () => task.cancel();
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) {
          abort();
        }
        try {
          await task.promise;
          signal?.throwIfAborted();
          return {
            ratio: base.width / base.height,
            naturalWidth: (base.width * 96) / 72,
            text: "",
            image: await documentCanvasBlob(canvas),
          };
        } finally {
          signal?.removeEventListener("abort", abort);
          page.cleanup();
          canvas.width = canvas.height = 1;
        }
      },
      close: stop,
    };
  } catch (error) {
    await loading.destroy().catch(() => {});
    throw transferError ?? error;
  }
};

const readSlides = async (source: DocumentInput): Promise<DocumentReader> => {
  const [{ PPTXViewer }, { default: JSZip }] = await Promise.all([
    import("pptxviewjs"),
    import("jszip"),
  ]);
  const native = isNativeDocumentInput(source)
    ? nativeDocumentUrl(source)
    : undefined;
  // Each slide is captured once. A delayed redraw would target a released canvas.
  const viewerOptions = {
    slideSizeMode: "fit" as const,
    backgroundColor: "#fff",
    autoChartRerenderDelayMs: 0,
  };
  const deck = native ? undefined : new PPTXViewer(viewerOptions);
  let count: number;
  let ratio = 16 / 9;
  let presentation: Awaited<ReturnType<typeof JSZip.loadAsync>> | undefined;
  const xmlPart = async (
    zip: NonNullable<typeof presentation>,
    path: string,
  ) => {
    const xml = await zip.file(path)?.async("string");
    return xml
      ? new DOMParser().parseFromString(xml, "application/xml")
      : undefined;
  };
  const slideText = async (
    zip: NonNullable<typeof presentation>,
    index: number,
  ) => {
    const xml = await xmlPart(zip, "ppt/presentation.xml");
    const slide = xml?.getElementsByTagNameNS("*", "sldId")[index];
    if (!slide) {
      return "";
    }
    const relationships = await xmlPart(zip, "ppt/_rels/presentation.xml.rels");
    const relationship = Array.from(
      relationships?.getElementsByTagNameNS("*", "Relationship") || [],
    ).find((item) => item.getAttribute("Id") === slide.getAttribute("r:id"));
    const target = relationship?.getAttribute("Target");
    if (!target || relationship?.getAttribute("TargetMode") === "External") {
      return "";
    }
    const path = new URL(
      target,
      "https://slide.local/ppt/presentation.xml",
    ).pathname.slice(1);
    const content = await xmlPart(zip, path);
    return Array.from(
      content?.getElementsByTagNameNS("*", "t") || [],
      (text) => text.textContent,
    ).join(" ");
  };
  if (native) {
    ({ count, ratio } = await (await request(`${native}/slides`)).json());
  } else {
    try {
      const data = await (source as File).arrayBuffer();
      presentation = await JSZip.loadAsync(data);
      const size = (
        await xmlPart(presentation, "ppt/presentation.xml")
      )?.getElementsByTagNameNS("*", "sldSz")[0];
      const width = Number(size?.getAttribute("cx"));
      const height = Number(size?.getAttribute("cy"));
      if (width > 0 && height > 0) {
        ratio = width / height;
      }
      await deck!.loadFile(data);
      count = deck!.getSlideCount();
    } catch (error) {
      deck!.destroy();
      throw error;
    }
  }
  let pending = Promise.resolve();
  let closed = false;
  return {
    pages: pagesOf(count),
    showThumbnails: true,
    render(index, width = 1280, signal) {
      const draw = async () => {
        signal?.throwIfAborted();
        if (closed) {
          throw new DOMException("Document closed", "AbortError");
        }
        const viewer = deck ?? new PPTXViewer(viewerOptions);
        const canvas = canvasFor(width, width / ratio);
        try {
          let contents = presentation;
          if (native) {
            const data = await (
              await request(`${native}/slides/${index}`, signal)
            ).arrayBuffer();
            signal?.throwIfAborted();
            await viewer.loadFile(data);
            if (width >= 256) {
              contents = await JSZip.loadAsync(data);
            }
          }
          signal?.throwIfAborted();
          await viewer.renderSlide(native ? 0 : index, canvas);
          signal?.throwIfAborted();
          return {
            ratio,
            text:
              width >= 256 && contents
                ? await slideText(contents, native ? 0 : index)
                : "",
            image: await documentCanvasBlob(canvas),
          };
        } finally {
          if (!deck) {
            viewer.destroy();
          }
          canvas.width = canvas.height = 1;
        }
      };
      if (native && width >= 256) {
        return draw();
      }
      const work = pending.then(draw);
      pending = work.then(
        () => {},
        () => {},
      );
      return work;
    },
    close() {
      closed = true;
      void pending.then(() => deck?.destroy());
      presentation = undefined;
    },
  };
};

const readBinarySlides = async (
  source: DocumentInput,
): Promise<DocumentReader> => {
  const [{ loadPptViewer }, worker] = await Promise.all([
    import("@file-viewer/ppt"),
    import("@file-viewer/ppt/worker.mjs?url"),
  ]);
  const runtime = await loadPptViewer({
    workerUrl: worker.default,
    transferInputOwnership: true,
  });
  try {
    const slides = await runtime.open(
      await (await documentBlob(source)).arrayBuffer(),
    );
    return {
      pages: pagesOf(slides.slideCount),
      showThumbnails: true,
      render: async (index, width = 1280, signal) => {
        signal?.throwIfAborted();
        const scale = width / slides.width;
        const canvas = canvasFor(width, slides.height * scale);
        try {
          await slides.renderSlide(index, canvas, { scale, pixelRatio: 1 });
          signal?.throwIfAborted();
          return {
            ratio: slides.width / slides.height,
            text: "",
            image: await documentCanvasBlob(canvas),
          };
        } finally {
          await slides.releaseSlide(index);
          canvas.width = canvas.height = 1;
        }
      },
      close: () => void runtime.close().catch(() => {}),
    };
  } catch (error) {
    await runtime.close().catch(() => {});
    throw error;
  }
};

const convertedWord = async (
  html: string,
  text: string,
  header?: string,
): Promise<DocumentReader> => {
  const { default: toDocx } = await import(
    "@turbodocx/html-to-docx/dist/html-to-docx.browser.esm.js"
  );
  const content = await toDocx(documentMarkup(html), header);
  const word =
    content instanceof Blob ? content : new Blob([new Uint8Array(content)]);
  return {
    pages: pagesOf(1),
    showThumbnails: false,
    render: async () => ({ ratio: 0, word, text }),
    close() {},
  };
};

const readBinaryWord = async (
  source: DocumentInput,
): Promise<DocumentReader> => {
  const [{ parseMsDoc, renderMsDoc, sanitizeMsDocHtml }, blob] =
    await Promise.all([import("@file-viewer/doc"), documentBlob(source)]);
  const parsed = parseMsDoc(await blob.arrayBuffer());
  const { html } = renderMsDoc(parsed, {
    externalLinkPolicy: "block",
    externalResourcePolicy: "block",
  });
  const content = document.createElement("div");
  content.append(sanitizeMsDocHtml(html, window));
  const text = Array.from(content.querySelectorAll("p, h1, h2, h3, li"))
    .map((element) => element.textContent)
    .join("\n");
  return convertedWord(content.innerHTML, text || content.textContent || "");
};

const readRichText = async (source: DocumentInput): Promise<DocumentReader> => {
  const [{ RTFJS }, blob] = await Promise.all([
    import("rtf.js"),
    documentBlob(source),
  ]);
  const records = await new RTFJS.Document(await blob.arrayBuffer()).render();
  return convertedWord(
    records.map((node) => node.outerHTML).join(""),
    records.map((node) => node.textContent || "").join("\n"),
  );
};

export const documentMarkup = (content: string, styles = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' data:; img-src data:; font-src data:; script-src 'unsafe-inline'"><style>html,body{margin:0;background:white;color:#222;font:16px system-ui,sans-serif}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:4px 8px}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>${styles}</head><body>${content}</body></html>`;

const readWord = async (source: DocumentInput): Promise<DocumentReader> => {
  const [{ wordText }, word] = await Promise.all([
    import("./officeWord"),
    documentBlob(source),
  ]);
  return {
    pages: pagesOf(1),
    showThumbnails: false,
    render: async () => ({ ratio: 0, text: await wordText(word), word }),
    close() {},
  };
};

const readSheets = async (source: DocumentInput): Promise<DocumentReader> => {
  const { sheetRows, sheetStyles } = await import("./officeSheets");
  const nativeFormat = source.name.split(".").at(-1)?.toLowerCase();
  const tabularPath =
    nativeFormat === "csv" || nativeFormat === "tsv" ? nativeFormat : "sheets";
  if (
    isNativeDocumentInput(source) &&
    /\.(?:xls[xm]|csv|tsv)$/i.test(source.name)
  ) {
    const url = `${nativeDocumentUrl(source)}/${tabularPath}`;
    const [pages, styles] = await Promise.all([
      request(url).then((reply) => reply.json() as Promise<DocumentPage[]>),
      tabularPath === "sheets"
        ? Promise.all([
            request(`${url}/styles`).then((reply) => reply.text()),
            request(`${url}/theme`)
              .then((reply) => reply.text())
              .catch(() => undefined),
          ])
            .then(([style, theme]) => sheetStyles(style, theme))
            .catch(() => [])
        : Promise.resolve([]),
    ]);
    return {
      pages,
      showThumbnails: false,
      render: async (index, _width, signal) => {
        const section = pages[index].sheet;
        if (!section) {
          throw unavailable();
        }
        const data = (await (
          await request(`${url}/${index}`, signal)
        ).json()) as NativeSheetPage;
        const visuals =
          data.graphics &&
          (await import("./officeSheetMedia").then(({ readSheetVisuals }) => {
            const part = (path: string) =>
              `${url}/media/${path
                .split("/")
                .map(encodeURIComponent)
                .join("/")}`;
            return readSheetVisuals(
              data.graphics!,
              section.start,
              section.end,
              async (path) => {
                const response = await fetch(part(path), { signal });
                return response.ok ? response.text() : undefined;
              },
              async (path) => part(path),
            );
          }));
        signal?.throwIfAborted();
        return {
          ratio: 0,
          sheet: sheetRows(
            section.name,
            section.start,
            section.end,
            data.rows,
            styles,
            { ...data, visuals },
          ),
          text: data.rows
            .map((row) => row.cells.map((cell) => cell.value).join("\t"))
            .join("\n"),
        };
      },
      close() {},
    };
  }
  const native = isNativeDocumentInput(source);
  const buffer = native
    ? undefined
    : await (await documentBlob(source)).arrayBuffer();
  const workbook = native
    ? await import("./nativeWorkbook").then(({ openNativeWorkbook }) =>
        openNativeWorkbook(source),
      )
    : await import("./sheetJsWorkbook").then(async ({ sheetJsWorkbook }) => {
        const loaded = await sheetJsWorkbook(buffer!, nativeFormat);
        return { pages: loaded.pages, page: loaded.rowsForPage, close() {} };
      });
  const layouts =
    buffer && /\.xls[xm]$/i.test(source.name)
      ? await import("./officeXlsx").then(({ openXlsxLayouts }) =>
          openXlsxLayouts(buffer),
        )
      : undefined;
  return {
    pages: workbook.pages,
    showThumbnails: false,
    render: async (index, _width, signal) => {
      signal?.throwIfAborted();
      const section = workbook.pages[index]?.sheet;
      if (!section) {
        throw unavailable();
      }
      const data = await workbook.page(index, signal);
      const layout = await layouts?.(section.name);
      const visuals = await layout?.readVisuals(section.start, section.end);
      signal?.throwIfAborted();
      return {
        ratio: 0,
        sheet: sheetRows(
          section.name,
          section.start,
          section.end,
          layout
            ? data.rows.map(({ cells, ...row }) => ({
                ...row,
                cells: cells.map((cell) => ({
                  ...cell,
                  style:
                    layout.styleIndices.get(`${row.row}:${cell.column}`) ??
                    cell.style,
                })),
              }))
            : data.rows,
          layout?.styles,
          {
            ...data,
            ...layout,
            visuals,
            freezeRows: layout?.freezeRows
              ? Math.max(
                  0,
                  Math.min(section.end + 1, layout.freezeRows) - section.start,
                )
              : data.freezeRows,
          },
        ),
        text: data.rows
          .map((row) => row.cells.map((cell) => cell.value).join("\t"))
          .join("\n"),
      };
    },
    close: workbook.close,
  };
};

export const openDocumentReader = async (
  source: DocumentInput,
): Promise<DocumentReader> => {
  const extension = source.name.split(".").at(-1)?.toLowerCase();
  switch (extension) {
    case "pdf":
      return readPdf(source);
    case "ppt":
    case "pps":
      return readBinarySlides(source);
    case "doc":
      return readBinaryWord(source);
    case "rtf":
      return readRichText(source);
    case "odt":
    case "odp": {
      const openDocument = await documentBlob(source);
      return {
        pages: pagesOf(1),
        showThumbnails: false,
        render: async () => ({ ratio: 0, text: "", openDocument }),
        close() {},
      };
    }
    case "epub":
      return (await import("./extraDocumentReaders")).readEpub(source);
    case "parquet":
      return (await import("./extraDocumentReaders")).readParquet(source);
    case "md":
    case "markdown":
      return (await import("./extraDocumentReaders")).readMarkdown(source);
    case "pptx":
    case "ppsx":
    case "pptm":
      return readSlides(source);
    case "docx":
    case "dotx":
      return readWord(source);
    case "xlsx":
    case "xls":
    case "xlsm":
    case "csv":
    case "tsv":
    case "ods":
      return readSheets(source);
    case "txt": {
      const pageBytes = 64 * 1024;
      const count = Math.max(1, Math.ceil(source.size / pageBytes));
      const readPage = async (index: number, signal?: AbortSignal) => {
        if (!Number.isInteger(index) || index < 0 || index >= count) {
          throw unavailable();
        }
        const start = index * pageBytes;
        const end = Math.min(source.size, start + pageBytes);
        const through = Math.min(source.size, end + 3);
        if (!through) {
          return "";
        }
        const buffer = isNativeDocumentInput(source)
          ? await (
              await request(
                `${nativeDocumentUrl(source)}?range=${start}-${through - 1}`,
                signal,
              )
            ).arrayBuffer()
          : await source.slice(start, through).arrayBuffer();
        const bytes = new Uint8Array(buffer);
        // A code point split at a page boundary belongs to the preceding page.
        let first = 0;
        let last = end - start;
        if (start) {
          while (first < 3 && (bytes[first] & 0xc0) === 0x80) {
            first++;
          }
        }
        while (last < bytes.length && (bytes[last] & 0xc0) === 0x80) {
          last++;
        }
        return new TextDecoder("utf-8", { ignoreBOM: index > 0 }).decode(
          bytes.subarray(first, last),
        );
      };
      return {
        pages: pagesOf(count),
        showThumbnails: false,
        text: readPage,
        render: async (index, _width, signal) => {
          const text = await readPage(index, signal);
          const pre = document.createElement("pre");
          pre.textContent = text;
          return { html: documentMarkup(pre.outerHTML), ratio: 0, text };
        },
        close() {},
      };
    }
    case "png":
    case "jpeg":
    case "jpg":
    case "bmp":
    case "webp":
      return {
        pages: pagesOf(1),
        showThumbnails: false,
        render: async () => ({
          ratio: 0,
          text: "",
          image: await documentBlob(source),
        }),
        close() {},
      };
    default:
      throw new Error(t("errors.unsupportedFileType"));
  }
};
