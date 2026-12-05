declare module "@turbodocx/html-to-docx/dist/html-to-docx.browser.esm.js" {
  export { default } from "@turbodocx/html-to-docx";
}

declare module "rtf.js" {
  export const RTFJS: {
    Document: new (input: ArrayBuffer) => { render(): Promise<HTMLElement[]> };
  };
}

declare module "xlsx/dist/cpexcel.full.mjs" {
  export const utils: {
    encode(codepage: number, text: string): Uint8Array | number[];
  };
}
