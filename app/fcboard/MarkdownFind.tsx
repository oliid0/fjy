import { useEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";

import { OfficeControlIcon } from "./OfficeControlIcon";

type Match = { range: Range; text: string };
type HighlightWindow = Window & {
  Highlight?: new (...ranges: Range[]) => unknown;
  CSS?: { highlights?: Map<string, unknown> };
};

const editableSelector = ".vditor-content [contenteditable='true']";

export const markdownMatches = (
  root: HTMLElement,
  pattern: RegExp,
): Match[] => {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4);
  const matches: Match[] = [];
  let block: Element | null = null;
  let runs: { node: Node; from: number; to: number }[] = [];
  let text = "";
  const collect = () => {
    for (const found of text.matchAll(pattern)) {
      const from = found.index ?? 0;
      const to = from + found[0].length;
      if (to === from) {
        continue;
      }
      const first = runs.find((item) => item.from <= from && item.to > from);
      const last = runs.find((item) => item.from < to && item.to >= to);
      if (first && last) {
        const range = doc.createRange();
        range.setStart(first.node, from - first.from);
        range.setEnd(last.node, to - last.from);
        matches.push({ range, text: found[0] });
      }
    }
    text = "";
    runs = [];
  };
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    const content = node.nodeValue;
    if (
      !content ||
      parent?.closest(
        "[hidden], [aria-hidden='true'], [contenteditable='false'], .vditor-ir__preview, .vditor-wysiwyg__preview",
      )
    ) {
      continue;
    }
    const group =
      parent?.closest(
        "p, h1, h2, h3, h4, h5, h6, li, td, th, pre, [data-block]",
      ) ?? root;
    if (block !== group) {
      collect();
      block = group;
    }
    const from = text.length;
    text += content;
    runs.push({ node, from, to: text.length });
  }
  collect();
  return matches;
};

export const MarkdownFind = ({
  frame,
  replaceOpen,
  toggleReplace,
  close,
  commit,
}: {
  frame: HTMLIFrameElement;
  replaceOpen: boolean;
  toggleReplace: () => void;
  close: () => void;
  commit: () => void;
}) => {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWords, setWholeWords] = useState(false);
  const [regex, setRegex] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [count, setCount] = useState(0);
  const [selected, setSelected] = useState(0);
  const matches = useRef<Match[]>([]);
  const index = useRef(0);
  const expression = useRef<RegExp | undefined>(undefined);
  const highlight = (scroll = false) => {
    const win = frame.contentWindow as HighlightWindow | null;
    const hit = matches.current[index.current];
    if (win?.CSS?.highlights && win.Highlight) {
      const registry = win.CSS.highlights;
      registry.set(
        "fc-markdown-find",
        new win.Highlight(...matches.current.map(({ range }) => range)),
      );
      registry.set(
        "fc-markdown-current",
        new win.Highlight(...(hit ? [hit.range] : [])),
      );
    } else if (hit && scroll) {
      const selection = win?.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(hit.range);
    }
    if (hit && scroll) {
      (hit.range.startContainer as Text).parentElement?.scrollIntoView?.({
        block: "nearest",
      });
    }
    setCount(matches.current.length);
    setSelected(hit ? index.current + 1 : 0);
  };
  const search = (reset: boolean, scroll = false) => {
    const doc = frame.contentDocument;
    const root = Array.from(
      doc?.querySelectorAll<HTMLElement>(editableSelector) || [],
    ).find((item) => item.getClientRects().length > 0);
    let problem = false;
    try {
      const literal = regex
        ? query
        : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      expression.current = query
        ? new RegExp(
            wholeWords ? `\\b(?:${literal})\\b` : literal,
            matchCase ? "g" : "gi",
          )
        : undefined;
      matches.current =
        root && expression.current
          ? markdownMatches(root, expression.current)
          : [];
    } catch {
      problem = true;
      expression.current = undefined;
      matches.current = [];
    }
    setInvalid(problem);
    index.current = reset
      ? 0
      : Math.min(index.current, Math.max(0, matches.current.length - 1));
    highlight(scroll);
  };
  const refresh = useRef(search);
  refresh.current = search;
  useEffect(() => {
    input.current?.focus();
    const doc = frame.contentDocument;
    const observer = new MutationObserver(() => refresh.current(false));
    const content = doc?.querySelector(".vditor-content");
    if (content) {
      observer.observe(content, {
        childList: true,
        subtree: true,
        characterData: true,
        attributeFilter: ["style", "class"],
      });
    }
    return () => {
      observer.disconnect();
      const registry = (frame.contentWindow as HighlightWindow | null)?.CSS
        ?.highlights;
      registry?.delete("fc-markdown-find");
      registry?.delete("fc-markdown-current");
    };
  }, [frame]);
  useEffect(() => {
    refresh.current(true, true);
  }, [query, matchCase, wholeWords, regex]);
  const navigate = (direction: number) => {
    if (!matches.current.length) {
      return;
    }
    index.current =
      (index.current + direction + matches.current.length) %
      matches.current.length;
    highlight(true);
  };
  const replace = (all: boolean) => {
    search(false);
    const hits = all
      ? [...matches.current].reverse()
      : [matches.current[index.current]];
    if (!hits[0]) {
      return;
    }
    const pattern = expression.current;
    for (const hit of hits) {
      const text =
        regex && pattern ? hit.text.replace(pattern, replacement) : replacement;
      hit.range.deleteContents();
      hit.range.insertNode(frame.contentDocument!.createTextNode(text));
    }
    commit();
    search(all, true);
  };
  return (
    <div
      className="fc-document-find fc-markdown-find"
      role="search"
      aria-label={t("fcboard.office_find_replace")}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="fc-markdown-find-row">
        <input
          type="search"
          ref={input}
          aria-label={t("fcboard.search")}
          value={query}
          aria-invalid={invalid}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              navigate(event.shiftKey ? -1 : 1);
            }
          }}
        />
        <output aria-live="polite">
          {invalid
            ? t("fcboard.markdown_invalid_pattern")
            : `${selected} / ${count}`}
        </output>
        <button
          type="button"
          aria-label={t("fcboard.document_previous_match")}
          disabled={!count}
          onClick={() => navigate(-1)}
        >
          <OfficeControlIcon name="findPrevious" />
        </button>
        <button
          type="button"
          aria-label={t("fcboard.document_next_match")}
          disabled={!count}
          onClick={() => navigate(1)}
        >
          <OfficeControlIcon name="findNext" />
        </button>
        <button type="button" aria-label={t("buttons.close")} onClick={close}>
          <OfficeControlIcon name="close" />
        </button>
      </div>
      <div className="fc-document-find-options">
        <label>
          <input
            type="checkbox"
            checked={matchCase}
            onChange={(event) => setMatchCase(event.target.checked)}
          />
          {t("fcboard.document_match_case")}
        </label>
        <label>
          <input
            type="checkbox"
            checked={wholeWords}
            onChange={(event) => setWholeWords(event.target.checked)}
          />
          {t("fcboard.document_whole_words")}
        </label>
        <label>
          <input
            type="checkbox"
            checked={regex}
            onChange={(event) => setRegex(event.target.checked)}
          />
          {t("fcboard.markdown_search_regex")}
        </label>
        <button
          type="button"
          aria-expanded={replaceOpen}
          onClick={toggleReplace}
        >
          {t("fcboard.office_replace")}
        </button>
      </div>
      {replaceOpen && (
        <div className="fc-markdown-find-row">
          <input
            aria-label={t("fcboard.office_replacement")}
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                replace(event.shiftKey);
              }
            }}
          />
          <button
            type="button"
            disabled={!count}
            onClick={() => replace(false)}
          >
            {t("fcboard.office_replace_current")}
          </button>
          <button type="button" disabled={!count} onClick={() => replace(true)}>
            {t("fcboard.office_replace_all")}
          </button>
        </div>
      )}
    </div>
  );
};
