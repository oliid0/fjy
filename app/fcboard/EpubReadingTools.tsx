import { useEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";

import { OfficeControlIcon } from "./office/OfficeControlIcon";

import type { EpubBook, EpubHit, EpubLocations } from "./documentReader";

const themes = [
  ["#fff", "#000"],
  ["#000", "#fff"],
  ["#333", "#eee"],
  ["#f5deb3", "#000"],
  ["#111", "#f5deb3"],
  ["#111b21", "#e8e8e8"],
];
const fonts = [
  [
    "System",
    "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif",
  ],
  ["Arial", "Arial, Arimo, 'Liberation Sans', sans-serif"],
  ["Lato", "Lato, sans-serif"],
  ["Georgia", "Georgia, 'Liberation Serif', serif"],
  [
    "Times New Roman",
    "'Times New Roman', Tinos, 'Liberation Serif', Times, serif",
  ],
  ["Arbutus Slab", "'Arbutus Slab', serif"],
];
const sizes = [11, 12, 13, 14, 15, 16];
const spacing = [1, 1.2, 1.4, 1.6, 1.8, 2, 2.3, 2.6, 3];

export const defaultEpubAppearance = {
  theme: 0,
  font: 0,
  size: 13,
  spacing: 1.6,
};
export type EpubAppearance = typeof defaultEpubAppearance;
export const EPUB_LOCATION_LENGTH = 1650;
export type EpubResume = {
  chapter: number;
  spread: number;
  location: number;
  width: number;
};

export const loadEpubAppearance = (): EpubAppearance => {
  try {
    const value = JSON.parse(
      localStorage.getItem("fcboard-epub-appearance") || "null",
    );
    if (
      value &&
      Number.isInteger(value.theme) &&
      Number.isInteger(value.font) &&
      themes[value.theme] &&
      fonts[value.font] &&
      sizes.includes(value.size) &&
      spacing.includes(value.spacing)
    ) {
      return value;
    }
  } catch {}
  return defaultEpubAppearance;
};

export const saveEpubAppearance = (appearance: EpubAppearance) => {
  try {
    localStorage.setItem("fcboard-epub-appearance", JSON.stringify(appearance));
  } catch {}
};

export const loadEpubResume = (fingerprint: string): EpubResume | undefined => {
  try {
    const value = JSON.parse(
      localStorage.getItem(`fcboard-epub-location:${fingerprint}`) || "null",
    );
    if (
      value &&
      [value.chapter, value.spread, value.location, value.width].every(
        (entry) => Number.isSafeInteger(entry) && entry >= 0,
      )
    ) {
      return value;
    }
  } catch {}
};

export const saveEpubResume = (fingerprint: string, position: EpubResume) => {
  try {
    localStorage.setItem(
      `fcboard-epub-location:${fingerprint}`,
      JSON.stringify(position),
    );
  } catch {}
};

const pagination = `
  <style>
    html,body{width:100%;height:100%;margin:0;overflow:hidden}
    body{box-sizing:border-box}
    #fc-epub-pages{box-sizing:border-box;height:100%;width:100%;column-fill:auto;direction:ltr;overflow:visible}
    #fc-epub-pages :is(img,svg,video){max-width:100%;max-height:100%;object-fit:contain;break-inside:avoid}
  </style>`;

const readerEvents = `<script>(function(){
  const pages=document.getElementById('fc-epub-pages');
  const layout=document.body;
  let index=0, total=1, stride=1, lastWheel=-Infinity, touchStart, ready=false, marker, landmarks=[];
  function show(next,requested){
    index=Math.max(0,Math.min(total-1,next));
    marker=requested;
    layout.scrollLeft=index*stride;
    let location=0;
    for(const point of landmarks){
      if(point.page>index)break;
      location=point.location;
      if(point.page===index)break;
    }
    if(ready)parent.postMessage({fcDocumentScroll:index*1000,fcEpubPage:{index,total,location:requested??location}},'*');
  }
  function pageOf(hit){return Math.floor((hit.getBoundingClientRect().left+layout.scrollLeft)/stride)}
  function measure(){
    const width=pages.clientWidth;
    const gap=width>=600?36:24;
    pages.style.columnGap=gap+'px';
    pages.style.columnWidth=(width>=600?(width-gap)/2:width)+'px';
    stride=width+gap;
    total=1+Math.max(0,Math.ceil((layout.scrollWidth-layout.clientWidth-2)/stride));
    landmarks=Array.from(pages.querySelectorAll('[data-fc-epub-location]'))
      .filter(node=>node.getClientRects().length)
      .map(node=>({location:Number(node.dataset.fcEpubLocation),page:pageOf(node)}));
    show(landmarks.find(point=>point.location===marker)?.page??index,marker);
  }
  function step(delta){
    if(index+delta<0||index+delta>=total){
      parent.postMessage({fcEpubStep:delta},'*');
    }else{
      show(index+delta);
    }
  }
  function reveal(hit){
    show(pageOf(hit));
  }
  addEventListener('message',function(event){
    if(event.source!==parent)return;
    const data=event.data;
    if(data?.fcEpubStep===1||data?.fcEpubStep===-1)step(data.fcEpubStep);
    const anchor=typeof data?.fcEpubAnchor==='string'&&document.getElementById(data.fcEpubAnchor);
    if(Number.isFinite(data?.fcDocumentScrollTo)){
      ready=true;
      const point=Number.isInteger(data.fcEpubAnchor)&&landmarks.find(point=>point.location===data.fcEpubAnchor);
      const hit=data.fcEpubHit&&document.querySelector('[data-fc-epub-hit]');
      if(point){show(point.page,point.location)}else if(hit||anchor){reveal(hit||anchor)}else{show(data.fcEpubLast?total-1:Math.round(data.fcDocumentScrollTo/1000))}
    }
  });
  addEventListener('click',function(event){
    const link=event.target.closest?.('[data-fc-epub-index]');
    if(link){
      event.preventDefault();
      parent.postMessage({fcEpubLink:{index:Number(link.dataset.fcEpubIndex),anchor:link.dataset.fcEpubAnchor}},'*');
    }
  });
  addEventListener('keydown',function(event){
    if(event.ctrlKey||event.metaKey||event.altKey)return;
    if(['ArrowRight','ArrowDown','PageDown','ArrowLeft','ArrowUp','PageUp'].includes(event.key)){
      event.preventDefault();
      step(['ArrowRight','ArrowDown','PageDown'].includes(event.key)?1:-1);
    }
  });
  addEventListener('wheel',function(event){
    if(event.ctrlKey||event.metaKey||!event.deltaY)return;
    event.preventDefault();
    if(performance.now()-lastWheel<320)return;
    lastWheel=performance.now();
    step(event.deltaY>0?1:-1);
  },{passive:false});
  addEventListener('touchstart',function(event){touchStart=event.touches[0]},{passive:true});
  addEventListener('touchend',function(event){
    const end=event.changedTouches[0];
    if(touchStart&&end){
      const dx=end.clientX-touchStart.clientX;
      if(Math.abs(dx)>44&&Math.abs(dx)>Math.abs(end.clientY-touchStart.clientY)*1.4)step(dx<0?1:-1);
    }
    touchStart=undefined;
  });
  addEventListener('load',measure);
  addEventListener('resize',measure);
  document.fonts?.ready.then(measure);
  measure();
})()</script>`;

export function* epubTextNodes(root: Document) {
  const walker = root.createTreeWalker(root.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (
      node.textContent?.trim() &&
      !node.parentElement?.closest("style, script, [hidden], svg")
    ) {
      yield node as Text;
    }
  }
}

const markLocations = (doc: Document) => {
  let current = 0;
  let next = 0;
  for (const node of Array.from(epubTextNodes(doc))) {
    let tail = node;
    let start = current;
    current += node.length;
    while (next * EPUB_LOCATION_LENGTH < current) {
      const index = next * EPUB_LOCATION_LENGTH;
      tail = tail.splitText(index - start);
      const location = doc.createElement("span");
      location.setAttribute("aria-hidden", "true");
      location.dataset.fcEpubLocation = String(next++);
      tail.before(location);
      start = index;
    }
  }
};

export function* epubMatches(root: Document, query: string) {
  const pattern = new RegExp(
    query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    "giu",
  );
  let start = 0;
  for (const node of epubTextNodes(root)) {
    const text = node.data;
    for (const match of text.matchAll(pattern)) {
      const offset = match.index;
      if (offset !== undefined) {
        yield {
          node,
          text,
          offset,
          position: start + offset,
          length: match[0].length,
        };
      }
    }
    start += node.length;
  }
}

export const epubDisplay = (
  markup: string,
  appearance: EpubAppearance,
  hit?: EpubHit,
) => {
  const [background, foreground] = themes[appearance.theme];
  const style = `<style>html,body{background:${background}!important;color:${foreground}!important}body{padding:12px 18px;font-family:${
    fonts[appearance.font][1]
  };font-size:${appearance.size}pt;line-height:${
    appearance.spacing
  }}body :is(p,div,li,blockquote,span){font-family:inherit!important;font-size:inherit!important;line-height:inherit!important;color:inherit!important} [data-fc-epub-hit]{background:#ffe089;color:#211900}</style>`;
  const doc = new DOMParser().parseFromString(markup, "text/html");
  let matchRange: Range | undefined;
  if (hit) {
    const matches = epubMatches(doc, hit.query);
    let match = matches.next().value;
    for (let offset = 0; match && offset < hit.occurrence; offset++) {
      match = matches.next().value;
    }
    if (match) {
      matchRange = doc.createRange();
      matchRange.setStart(match.node, match.offset);
      matchRange.setEnd(match.node, match.offset + match.length);
    }
  }
  markLocations(doc);
  if (matchRange) {
    const highlight = doc.createElement("mark");
    highlight.dataset.fcEpubHit = "true";
    matchRange.surroundContents(highlight);
  }
  const content = `<!doctype html>${doc.documentElement.outerHTML}`;
  return content
    .replace("</head>", `${style}${pagination}</head>`)
    .replace("<body>", '<body><main id="fc-epub-pages">')
    .replace("</body>", `</main>${readerEvents}</body>`);
};

export const EpubReadingTools = ({
  book,
  locations,
  mode,
  appearance,
  onAppearance,
  select,
}: {
  book: EpubBook;
  locations?: EpubLocations;
  mode?: "search" | "book" | "appearance";
  appearance: EpubAppearance;
  onAppearance: (appearance: EpubAppearance) => void;
  select: (hit: EpubHit) => void;
}) => {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<EpubHit[]>();
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  const search = async () => {
    if (!query.trim()) {
      return;
    }
    request.current?.abort();
    const next = new AbortController();
    request.current = next;
    setHits([]);
    setFailed(false);
    setSearching(true);
    try {
      for await (const results of book.search(query.trim(), next.signal)) {
        next.signal.throwIfAborted();
        setHits((previous) => [...(previous || []), ...results]);
      }
    } catch {
      if (!next.signal.aborted) {
        setFailed(true);
      }
    } finally {
      if (!next.signal.aborted) {
        setSearching(false);
      }
    }
  };
  if (!mode) {
    return null;
  }
  if (mode === "book") {
    return (
      <div className="fc-epub-tools fc-epub-book">
        {book.cover && <img src={book.cover} alt={book.title} />}
        <strong>{book.title}</strong>
        {book.series && (
          <p>{[book.series, book.seriesIndex].filter(Boolean).join(" - ")}</p>
        )}
        {book.author && <p>{book.author}</p>}
        {book.description && (
          <p className="fc-epub-description">
            {
              new DOMParser().parseFromString(book.description, "text/html")
                .body.textContent
            }
          </p>
        )}
      </div>
    );
  }
  if (mode === "appearance") {
    return (
      <div className="fc-epub-tools fc-epub-appearance">
        <div
          className="fc-epub-options"
          role="group"
          aria-label={t("fcboard.document_reading_theme")}
        >
          <strong>{t("fcboard.document_reading_theme")}</strong>
          {themes.map(([background, color], theme) => (
            <button
              type="button"
              key={background}
              aria-label={`${t("fcboard.document_reading_theme")} ${theme + 1}`}
              aria-pressed={appearance.theme === theme}
              style={{ background, color }}
              onClick={() => onAppearance({ ...appearance, theme })}
            >
              A
            </button>
          ))}
        </div>
        <div
          className="fc-epub-options"
          role="group"
          aria-label={t("labels.fontFamily")}
        >
          <strong>{t("labels.fontFamily")}</strong>
          {fonts.map(([label, fontFamily], font) => (
            <button
              type="button"
              key={label}
              style={{ fontFamily }}
              aria-pressed={appearance.font === font}
              onClick={() => onAppearance({ ...appearance, font })}
            >
              {label}
            </button>
          ))}
        </div>
        <div
          className="fc-epub-options"
          role="group"
          aria-label={t("labels.fontSize")}
        >
          <strong>{t("labels.fontSize")}</strong>
          {sizes.map((size) => (
            <button
              type="button"
              key={size}
              style={{ fontSize: `${size}pt` }}
              aria-pressed={appearance.size === size}
              onClick={() => onAppearance({ ...appearance, size })}
            >
              {size}
            </button>
          ))}
        </div>
        <div
          className="fc-epub-options"
          role="group"
          aria-label={t("fcboard.document_line_spacing")}
        >
          <strong>{t("fcboard.document_line_spacing")}</strong>
          {spacing.map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={appearance.spacing === value}
              onClick={() => onAppearance({ ...appearance, spacing: value })}
            >
              {value}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => onAppearance(defaultEpubAppearance)}
        >
          {t("fcboard.reset")}
        </button>
      </div>
    );
  }
  return (
    <div className="fc-epub-tools">
      <form
        className="fc-epub-search-form"
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
      >
        <input
          type="search"
          aria-label={t("fcboard.search")}
          placeholder={t("fcboard.document_search_book")}
          value={query}
          onChange={(event) => {
            request.current?.abort();
            setSearching(false);
            setHits(undefined);
            setFailed(false);
            setQuery(event.target.value);
          }}
        />
        <button
          type="submit"
          aria-label={t("fcboard.search")}
          disabled={searching || !query.trim()}
        >
          <OfficeControlIcon name="search" />
        </button>
      </form>
      {searching && <p role="status">{t("fcboard.processing")}</p>}
      {failed && <p role="alert">{t("alerts.couldNotLoadInvalidFile")}</p>}
      {!searching && !failed && hits?.length === 0 && (
        <p role="status">{t("fcboard.document_no_match")}</p>
      )}
      {hits?.map((result) => {
        const chapter = locations?.chapters.find(
          ({ index }) => index === result.index,
        );
        const position =
          chapter && chapter.first + result.position / EPUB_LOCATION_LENGTH;
        return (
          <button
            type="button"
            className="fc-document-outline fc-epub-search-hit"
            key={`${result.index}:${result.occurrence}`}
            onClick={() => select(result)}
          >
            {result.excerpt.trim()}
            {position !== undefined && locations?.total ? (
              <progress
                aria-hidden="true"
                value={position}
                max={locations.total}
              />
            ) : null}
          </button>
        );
      })}
    </div>
  );
};
