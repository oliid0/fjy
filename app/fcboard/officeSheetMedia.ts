export type SheetAnchorPoint = {
  row: number;
  column: number;
  dx: number;
  dy: number;
};
export type SheetPictureAnchor =
  | { from: SheetAnchorPoint; to: SheetAnchorPoint }
  | { from: SheetAnchorPoint; width: number; height: number };
export type SheetGraphicRefs = {
  part: string;
  drawing?: string;
  background?: string;
};
export type SheetPicture = {
  id: number;
  part: string;
  alt: string;
  anchor: SheetPictureAnchor;
  src: string;
};
export type SheetVisuals = { background?: string; pictures: SheetPicture[] };

const imageTypes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp",
};
const origin = "https://sheet.local/";
const relationshipsNamespace =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const nodes = (root: Document | Element, name: string) =>
  Array.from(root.getElementsByTagNameNS("*", name));
const parse = (source: string) =>
  new DOMParser().parseFromString(source, "application/xml");

export const sheetMediaType = (path: string) =>
  imageTypes[path.split(".").pop()?.toLowerCase() || ""];
export const sheetRelatedPart = (path: string) =>
  path.replace(/([^/]+)$/, "_rels/$1.rels");
export const resolveSheetPart = (part: string, target: string) => {
  const url = new URL(target, origin + part);
  if (`${url.origin}/` !== origin) {
    return;
  }
  const result = decodeURIComponent(url.pathname.slice(1));
  if (
    /^xl\/[^\\?#]+$/.test(result) &&
    Array.from(result).every((character) => character.charCodeAt(0) >= 32) &&
    result.split("/").every((step) => step && step !== "." && step !== "..")
  ) {
    return result;
  }
};

const internalLinks = (source: string, part: string) =>
  new Map(
    nodes(parse(source), "Relationship").flatMap((entry) => {
      const id = entry.getAttribute("Id");
      const target = entry.getAttribute("Target");
      const type = entry.getAttribute("Type");
      if (
        !id ||
        !target ||
        !type ||
        entry.getAttribute("TargetMode")?.toLowerCase() === "external"
      ) {
        return [];
      }
      try {
        const path = resolveSheetPart(part, target);
        return path ? ([[id, { path, type }]] as const) : [];
      } catch {
        return [];
      }
    }),
  );

const relationshipAttribute = (node: Element | undefined, attribute: string) =>
  node?.getAttributeNS(relationshipsNamespace, attribute) ||
  node?.getAttribute(`r:${attribute}`) ||
  undefined;

export const sheetGraphicRefs = (
  doc: Document,
  part: string,
): SheetGraphicRefs => ({
  part,
  drawing: relationshipAttribute(nodes(doc, "drawing")[0], "id"),
  background: relationshipAttribute(nodes(doc, "picture")[0], "id"),
});

const child = (node: Element, name: string) =>
  Array.from(node.children).find((element) => element.localName === name);
const metric = (node: Element, name: string) =>
  Number(child(node, name)?.textContent || 0);
const emu = 9525;

export const sheetDrawingPart = (source: string, refs: SheetGraphicRefs) => {
  const relationship =
    refs.drawing && internalLinks(source, refs.part).get(refs.drawing);
  return relationship && relationship.type.endsWith("/drawing")
    ? relationship.path
    : undefined;
};

export const writeSheetAnchor = (
  element: Element,
  anchor: SheetPictureAnchor,
) => {
  const writePoint = (name: string, position: SheetAnchorPoint) => {
    const point = child(element, name);
    if (point) {
      for (const [field, value] of Object.entries({
        row: position.row,
        col: position.column,
        rowOff: position.dy * emu,
        colOff: position.dx * emu,
      })) {
        const node = child(point, field);
        if (node) {
          node.textContent = String(Math.round(value));
        }
      }
    }
  };
  writePoint("from", anchor.from);
  if ("to" in anchor) {
    writePoint("to", anchor.to);
  } else {
    const ext = child(element, "ext");
    ext?.setAttribute("cx", String(Math.round(anchor.width * emu)));
    ext?.setAttribute("cy", String(Math.round(anchor.height * emu)));
  }
};

const readPoint = (node?: Element): SheetAnchorPoint | undefined => {
  if (!node) {
    return;
  }
  const row = metric(node, "row");
  const column = metric(node, "col");
  const dx = metric(node, "colOff") / emu;
  const dy = metric(node, "rowOff") / emu;
  if (
    Number.isInteger(row) &&
    row >= 0 &&
    row < 1048576 &&
    Number.isInteger(column) &&
    column >= 0 &&
    column < 16384 &&
    Number.isFinite(dx) &&
    Number.isFinite(dy)
  ) {
    return { row, column, dx, dy };
  }
};

export const readSheetVisuals = async (
  refs: SheetGraphicRefs,
  start: number,
  end: number,
  readXml: (path: string) => Promise<string | undefined>,
  image: (path: string, type: string) => Promise<string | undefined>,
): Promise<SheetVisuals | undefined> => {
  if (!refs.drawing && !refs.background) {
    return;
  }
  const relationships = await readXml(sheetRelatedPart(refs.part));
  if (!relationships) {
    return;
  }
  const targets = internalLinks(relationships, refs.part);
  const media = (entry?: { path: string; type: string }) => {
    const type = entry?.type.endsWith("/image") && sheetMediaType(entry.path);
    return entry && type ? image(entry.path, type) : undefined;
  };
  const background = refs.background
    ? media(targets.get(refs.background))
    : undefined;
  const drawing = refs.drawing ? targets.get(refs.drawing) : undefined;
  const pictures: SheetPicture[] = [];
  if (drawing?.type.endsWith("/drawing")) {
    const [content, relations] = await Promise.all([
      readXml(drawing.path),
      readXml(sheetRelatedPart(drawing.path)),
    ]);
    if (content && relations) {
      const images = internalLinks(relations, drawing.path);
      const anchors = Array.from(parse(content).documentElement.children);
      for (const [id, element] of anchors.entries()) {
        const from = readPoint(child(element, "from"));
        const to = readPoint(child(element, "to"));
        const ext = child(element, "ext");
        const picture = child(element, "pic");
        const span = Number(ext?.getAttribute("cy")) / emu;
        if (
          !from ||
          !picture ||
          from.row > end ||
          (to ? to.row < start : from.row + Math.ceil(span / 25) < start)
        ) {
          continue;
        }
        const embed = relationshipAttribute(nodes(picture, "blip")[0], "embed");
        const src = embed && (await media(images.get(embed)));
        if (!src) {
          continue;
        }
        const width = Number(ext?.getAttribute("cx")) / emu;
        const anchor = to ? { from, to } : { from, width, height: span };
        const properties = nodes(picture, "cNvPr")[0];
        pictures.push({
          id,
          part: drawing.path,
          alt:
            properties?.getAttribute("descr") ||
            properties?.getAttribute("name") ||
            "",
          anchor,
          src,
        });
      }
    }
  }
  return { background: await background, pictures };
};
