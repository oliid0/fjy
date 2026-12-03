import JSZip from "jszip";

const main = "word/document.xml";
const types = "[Content_Types].xml";
const xml = (value: string) =>
  new DOMParser().parseFromString(value, "application/xml");
const serialize = (value: Document) =>
  new XMLSerializer().serializeToString(value);
const list = (value: Document | Element, name: string) =>
  Array.from(value.getElementsByTagNameNS("*", name));
const part = async (zip: JSZip, path: string) => {
  const value = await zip.file(path)?.async("string");
  if (!value) {
    throw new Error(`Missing Word package part ${path}`);
  }
  const root = xml(value);
  if (root.querySelector("parsererror")) {
    throw new Error(`Invalid Word package part ${path}`);
  }
  return root;
};
const textParts = async (input: Blob) => {
  const archive = await JSZip.loadAsync(input);
  return list(await part(archive, main), "t")
    .map((node) => node.textContent || "")
    .join(" ");
};
export const wordText = textParts;

export const wordTemplate = async (value: Blob) => {
  const archive = await JSZip.loadAsync(value);
  const content = await part(archive, types);
  const documentType = Array.from(
    content.getElementsByTagNameNS("*", "Override"),
  ).find((entry) => entry.getAttribute("PartName") === `/${main}`);
  if (!documentType) {
    throw new Error("Word template document part is missing");
  }
  documentType.setAttribute(
    "ContentType",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml",
  );
  archive.file(types, serialize(content));
  return archive.generateAsync({ type: "blob", compression: "DEFLATE" });
};
