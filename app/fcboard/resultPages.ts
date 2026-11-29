import type { FcboardElement } from "@fcboard/element/types";
import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

type ResultPageWriter = <T>(
  source: readonly FcboardElement[],
  write: (target: FcboardImperativeAPI) => T,
) => T;

const writers = new WeakMap<FcboardImperativeAPI, ResultPageWriter>();

/** Each canvas owns its book; an overflow never changes the active page. */
export const registerResultPages = (
  api: FcboardImperativeAPI,
  write: ResultPageWriter,
) => {
  writers.set(api, write);
  return () => {
    if (writers.get(api) === write) {
      writers.delete(api);
    }
  };
};

export const hasResultPages = (api: FcboardImperativeAPI) => writers.has(api);

export const writeResultPage = <T>(
  api: FcboardImperativeAPI,
  source: readonly FcboardElement[],
  write: (target: FcboardImperativeAPI) => T,
) => writers.get(api)?.(source, write);
