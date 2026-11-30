import { CFB } from "xlsx";
import JSZip from "jszip";
import { SaxesParser } from "saxes";

import type { WorkbookSheet } from "./workbookStructure";

const tableNamespace = "urn:oasis:names:tc:opendocument:xmlns:table:1.0";
type Protection = {
  protected: boolean;
  protectionCredentials: boolean;
  password?: number;
  key?: string;
  algorithm?: string;
};
const empty: Protection = { protected: false, protectionCredentials: false };

const biff = (buffer: ArrayBuffer) => {
  const data = new Uint8Array(buffer);
  if (
    data[0] !== 0xd0 ||
    data[1] !== 0xcf ||
    data[2] !== 0x11 ||
    data[3] !== 0xe0
  ) {
    return;
  }
  const archive = CFB.read(data, { type: "array" });
  const entry = CFB.find(archive, "Workbook") || CFB.find(archive, "Book");
  if (!entry?.content) {
    return;
  }
  const bytes = new Uint8Array(entry.content as Uint8Array);
  const view = new DataView(bytes.buffer);
  const offsets: { position: number; target: number }[] = [];
  for (let position = 0; position + 4 <= bytes.length; ) {
    const type = view.getUint16(position, true);
    const size = view.getUint16(position + 2, true);
    if (type === 0x85 && size >= 4) {
      offsets.push({
        position: position + 4,
        target: view.getUint32(position + 4, true),
      });
    }
    if (type === 0xa) {
      break;
    }
    position += size + 4;
  }
  return { archive, entry, offsets, bytes, view };
};

const readBiffProtection = (
  data: NonNullable<ReturnType<typeof biff>>,
  start: number,
): Protection => {
  const { bytes, view } = data;
  let locked = false;
  let password = 0;
  for (let position = start; position + 4 <= bytes.length; ) {
    const type = view.getUint16(position, true);
    const size = view.getUint16(position + 2, true);
    if (position + size + 4 > bytes.length || type === 0xa) {
      break;
    }
    if (size >= 2 && type === 0x12) {
      locked = view.getUint16(position + 4, true) !== 0;
    }
    if (size >= 2 && type === 0x13) {
      password = view.getUint16(position + 4, true);
    }
    position += size + 4;
  }
  return { protected: locked, protectionCredentials: password !== 0, password };
};

export const legacySheetProtection = async (buffer: ArrayBuffer) => {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    const data = biff(buffer);
    return (
      data?.offsets.map(({ target }) => readBiffProtection(data, target)) ?? []
    );
  }
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    return [];
  }
  const zip = await JSZip.loadAsync(buffer);
  const content = await zip.file("content.xml")?.async("string");
  if (!content) {
    return [];
  }
  const records: Protection[] = [];
  let depth = 0;
  let spreadsheet = -1;
  const parser = new SaxesParser({ xmlns: true });
  parser.on("opentag", (tag) => {
    depth++;
    if (tag.local === "spreadsheet") {
      spreadsheet = depth;
    }
    if (
      tag.uri === tableNamespace &&
      tag.local === "table" &&
      depth === spreadsheet + 1
    ) {
      const attrs = Object.values(tag.attributes);
      const get = (key: string) =>
        attrs.find(({ local, uri }) => uri === tableNamespace && local === key)
          ?.value;
      const key = get("protection-key");
      records.push({
        protected: get("protected") === "true",
        protectionCredentials: !!key,
        key,
        algorithm: get("protection-key-digest-algorithm"),
      });
    }
  });
  parser.on("closetag", () => {
    if (depth === spreadsheet) {
      spreadsheet = -1;
    }
    depth--;
  });
  parser.write(content).close();
  return records;
};

export const writeLegacyProtection = async (
  bytes: ArrayBuffer,
  original: ArrayBuffer,
  format: "xls" | "ods",
  sheets: WorkbookSheet[],
  names: string[],
) => {
  const states = await legacySheetProtection(original);
  const protections = sheets.map((sheet) => {
    const state =
      sheet.source === undefined
        ? empty
        : states[names.indexOf(sheet.source)] ?? empty;
    return sheet.protected === undefined || state.protectionCredentials
      ? state
      : { ...state, protected: sheet.protected };
  });
  if (!protections.some((state) => state.protected)) {
    return new Blob([bytes]);
  }
  if (format === "ods") {
    const zip = await JSZip.loadAsync(bytes);
    const part = zip.file("content.xml");
    if (!part) {
      throw new Error("Missing OpenDocument spreadsheet");
    }
    const doc = new DOMParser().parseFromString(
      await part.async("string"),
      "text/xml",
    );
    const tables = Array.from(
      doc.getElementsByTagNameNS(tableNamespace, "table"),
    ).filter((table) => table.parentElement?.localName === "spreadsheet");
    protections.forEach((state, index) => {
      if (state.protected && tables[index]) {
        tables[index].setAttributeNS(tableNamespace, "table:protected", "true");
        if (state.key) {
          tables[index].setAttributeNS(
            tableNamespace,
            "table:protection-key",
            state.key,
          );
        }
        if (state.algorithm) {
          tables[index].setAttributeNS(
            tableNamespace,
            "table:protection-key-digest-algorithm",
            state.algorithm,
          );
        }
      }
    });
    zip.file("content.xml", new XMLSerializer().serializeToString(doc));
    zip.file("mimetype", "application/vnd.oasis.opendocument.spreadsheet", {
      compression: "STORE",
    });
    return zip.generateAsync({ type: "blob", compression: "DEFLATE" });
  }
  const data = biff(bytes);
  if (!data) {
    throw new Error("Missing Excel worksheet stream");
  }
  const insertions = data.offsets
    .flatMap(({ target }, index) => {
      const state = protections[index];
      if (!state?.protected || target + 4 > data.bytes.length) {
        return [];
      }
      const first = target + 4 + data.view.getUint16(target + 2, true);
      const password = state.password ?? 0;
      return [
        {
          first,
          records: new Uint8Array([
            0x12,
            0,
            2,
            0,
            1,
            0,
            0x13,
            0,
            2,
            0,
            password & 255,
            password >> 8,
          ]),
        },
      ];
    })
    .sort((a, b) => a.first - b.first);
  const result = new Uint8Array(data.bytes.length + insertions.length * 12);
  let previous = 0;
  let shift = 0;
  for (const { first, records } of insertions) {
    result.set(data.bytes.subarray(previous, first), previous + shift);
    result.set(records, first + shift);
    shift += records.length;
    previous = first;
  }
  result.set(data.bytes.subarray(previous), previous + shift);
  const view = new DataView(result.buffer);
  for (const { position, target } of data.offsets) {
    view.setUint32(
      position,
      target + 12 * insertions.filter(({ first }) => first < target).length,
      true,
    );
  }
  CFB.utils.cfb_add(data.archive, data.entry.name, result);
  return new Blob([new Uint8Array(CFB.write(data.archive, { type: "array" }))]);
};
