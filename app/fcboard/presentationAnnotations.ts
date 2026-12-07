import JSZip from "jszip";

import { t } from "@fcboard/fcboard/i18n";

import type { InkStroke } from "./documents";

const extensions =
  "http://schemas.openxmlformats.org/package/2006/content-types";
const packageRelationships =
  "http://schemas.openxmlformats.org/package/2006/relationships";
const presentationPath = "ppt/presentation.xml";
const mime =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

const invalidPresentation = () =>
  new Error(t("alerts.couldNotLoadInvalidFile"));

const parseXml = (xml: string) => {
  const document = new DOMParser().parseFromString(xml, "application/xml");
  if (document.getElementsByTagName("parsererror").length) {
    throw invalidPresentation();
  }
  return document;
};

const readXml = async (zip: JSZip, path: string) => {
  const part = zip.file(path);
  if (!part) {
    throw invalidPresentation();
  }
  return parseXml(await part.async("string"));
};

export const annotatePresentation = async (
  bytes: ArrayBuffer,
  annotations: [string, InkStroke[]][],
  overlay: (strokes: InkStroke[], ratio: number) => Promise<Blob>,
  signal: AbortSignal,
) => {
  const zip = await JSZip.loadAsync(bytes);
  const [presentation, relationships, types] = await Promise.all([
    readXml(zip, presentationPath),
    readXml(zip, "ppt/_rels/presentation.xml.rels"),
    readXml(zip, "[Content_Types].xml"),
  ]);
  const list = presentation.getElementsByTagNameNS("*", "sldIdLst")[0];
  const slides = list?.getElementsByTagNameNS(list.namespaceURI, "sldId");
  const dimensions = presentation.getElementsByTagNameNS("*", "sldSz")[0];
  const width = Number(dimensions?.getAttribute("cx"));
  const height = Number(dimensions?.getAttribute("cy"));
  const targets = new Map(
    Array.from(
      relationships.getElementsByTagNameNS(
        packageRelationships,
        "Relationship",
      ),
    )
      .filter((entry) => entry.getAttribute("TargetMode") !== "External")
      .map((entry) => [entry.getAttribute("Id"), entry.getAttribute("Target")]),
  );
  if (!slides || !(width > 0 && height > 0)) {
    throw invalidPresentation();
  }
  const serializer = new XMLSerializer();
  for (const [index, strokes] of annotations) {
    signal.throwIfAborted();
    const entry = slides[Number(index)];
    const id =
      entry &&
      Array.from(entry.attributes).find(
        (attribute) => attribute.localName === "id" && attribute.namespaceURI,
      );
    const target = id && targets.get(id.value);
    if (!target || !id?.namespaceURI) {
      throw invalidPresentation();
    }
    const part = new URL(
      target,
      `https://presentation.invalid/${presentationPath}`,
    ).pathname.slice(1);
    const split = part.lastIndexOf("/");
    const rels = `${part.slice(0, split + 1)}_rels/${part.slice(
      split + 1,
    )}.rels`;
    const [slide, slideRels, bitmap] = await Promise.all([
      readXml(zip, part),
      zip.file(rels)
        ? readXml(zip, rels)
        : parseXml(`<Relationships xmlns="${packageRelationships}"/>`),
      overlay(strokes, width / height),
    ]);
    signal.throwIfAborted();
    const ns = slide.documentElement.namespaceURI;
    const drawing = ns?.replace(/presentationml(?=\/)/, "drawingml");
    const shapes = slide.getElementsByTagNameNS(ns, "spTree")[0];
    if (!shapes || !ns || !drawing) {
      throw invalidPresentation();
    }
    // The new foreground picture contains only the transparent handwriting.
    const shapeId =
      Array.from(slide.getElementsByTagNameNS(ns, "cNvPr")).reduce(
        (maximum, shape) =>
          Math.max(maximum, Number(shape.getAttribute("id")) || 0),
        0,
      ) + 1;
    const suffix = crypto.randomUUID();
    const pictureId = `rId${suffix.replaceAll("-", "")}`;
    const imagePath = `/ppt/media/fcboard-ink-${suffix}.png`;
    const relation = slideRels.createElementNS(
      packageRelationships,
      "Relationship",
    );
    relation.setAttribute("Id", pictureId);
    relation.setAttribute("Type", `${id.namespaceURI}/image`);
    relation.setAttribute("Target", imagePath);
    slideRels.documentElement.append(relation);
    const contentType = types.createElementNS(extensions, "Override");
    contentType.setAttribute("PartName", imagePath);
    contentType.setAttribute("ContentType", "image/png");
    types.documentElement.append(contentType);
    const picture = parseXml(
      `<p:pic xmlns:p="${ns}" xmlns:a="${drawing}" xmlns:r="${id.namespaceURI}">
        <p:nvPicPr><p:cNvPr id="${shapeId}" name="Ink"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="${pictureId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width}" cy="${height}"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>`,
    );
    shapes.insertBefore(
      slide.importNode(picture.documentElement, true),
      Array.from(shapes.children).find(
        (child) => child.localName === "extLst",
      ) ?? null,
    );
    zip.file(part, serializer.serializeToString(slide));
    zip.file(rels, serializer.serializeToString(slideRels));
    zip.file(imagePath.slice(1), await bitmap.arrayBuffer());
  }
  zip.file("[Content_Types].xml", serializer.serializeToString(types));
  signal.throwIfAborted();
  return zip.generateAsync(
    { type: "blob", mimeType: mime, compression: "DEFLATE" },
    () => signal.throwIfAborted(),
  );
};
