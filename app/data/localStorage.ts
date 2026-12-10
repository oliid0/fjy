import {
  clearAppStateForLocalStorage,
  getDefaultAppState,
} from "@fcboard/fcboard/appState";

import type { FcboardElement } from "@fcboard/element/types";
import type { AppState } from "@fcboard/fcboard/types";

import { STORAGE_KEYS } from "../app_constants";

import { shouldRestoreBoardSession } from "./boardSession";

export const importFromLocalStorage = () => {
  const restore = shouldRestoreBoardSession();
  let savedElements = null;
  let savedState = null;

  try {
    if (restore) {
      savedElements = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS);
    }
    savedState = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_APP_STATE);
  } catch (error: any) {
    // Unable to access localStorage
    console.error(error);
  }

  let elements: FcboardElement[] = [];
  if (savedElements) {
    try {
      elements = JSON.parse(savedElements);
    } catch (error: any) {
      console.error(error);
      // Do nothing because elements array is already empty
    }
  }

  let appState = null;
  if (savedState) {
    try {
      appState = {
        ...getDefaultAppState(),
        ...clearAppStateForLocalStorage(
          JSON.parse(savedState) as Partial<AppState>,
        ),
      };
      if (!restore) {
        const defaults = getDefaultAppState();
        appState.scrollX = defaults.scrollX;
        appState.scrollY = defaults.scrollY;
        appState.zoom = defaults.zoom;
      }
    } catch (error: any) {
      console.error(error);
      // Do nothing because appState is already null
    }
  }
  return { elements, appState };
};

export const getElementsStorageSize = () => {
  try {
    const elements = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS);
    const elementsSize = elements?.length || 0;
    return elementsSize;
  } catch (error: any) {
    console.error(error);
    return 0;
  }
};

export const getTotalStorageSize = () => {
  try {
    const appState = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_APP_STATE);
    const appStateSize = appState?.length || 0;

    return appStateSize + getElementsStorageSize();
  } catch (error: any) {
    console.error(error);
    return 0;
  }
};
