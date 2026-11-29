import React from "react";

import { Scene } from "@fcboard/element";
import { cloneJSON, isPromiseLike } from "@fcboard/common";

import type {
  FcboardElement,
  OrderedFcboardElement,
} from "@fcboard/element/types";

import { trackEvent } from "../analytics";

import type { AppClassProperties, AppState } from "../types";
import type {
  Action,
  UpdaterFn,
  ActionName,
  ActionResult,
  PanelComponentProps,
  ActionSource,
} from "./types";

const trackAction = (
  action: Action,
  source: ActionSource,
  appState: Readonly<AppState>,
  elements: readonly FcboardElement[],
  app: AppClassProperties,
  value: any,
) => {
  if (action.trackEvent) {
    try {
      if (typeof action.trackEvent === "object") {
        const shouldTrack = action.trackEvent.predicate
          ? action.trackEvent.predicate(appState, elements, value)
          : true;
        if (shouldTrack) {
          trackEvent(
            action.trackEvent.category,
            action.trackEvent.action || action.name,
            `${source} (${
              app.editorInterface.formFactor === "phone" ? "mobile" : "desktop"
            })`,
          );
        }
      }
    } catch (error) {
      console.error("error while logging action:", error);
    }
  }
};

export class ActionManager {
  actions = {} as Record<ActionName, Action>;

  updater: (actionResult: ActionResult | Promise<ActionResult>) => void;

  getAppState: () => Readonly<AppState>;
  getElementsIncludingDeleted: () => readonly OrderedFcboardElement[];
  app: AppClassProperties;

  constructor(
    updater: UpdaterFn,
    getAppState: () => AppState,
    getElementsIncludingDeleted: () => readonly OrderedFcboardElement[],
    app: AppClassProperties,
  ) {
    this.updater = (actionResult) => {
      if (isPromiseLike(actionResult)) {
        actionResult.then((actionResult) => {
          return updater(actionResult);
        });
      } else {
        return updater(actionResult);
      }
    };
    this.getAppState = getAppState;
    this.getElementsIncludingDeleted = getElementsIncludingDeleted;
    this.app = app;
  }

  registerAction(action: Action) {
    this.actions[action.name] = action;
  }

  registerAll(actions: readonly Action[]) {
    actions.forEach((action) => this.registerAction(action));
  }

  handleKeyDown(event: React.KeyboardEvent | KeyboardEvent) {
    const canvasActions = this.app.props.UIOptions.canvasActions;
    const data = Object.values(this.actions)
      .sort((a, b) => (b.keyPriority || 0) - (a.keyPriority || 0))
      .filter(
        (action) =>
          (action.name in canvasActions
            ? canvasActions[action.name as keyof typeof canvasActions]
            : true) &&
          action.keyTest &&
          action.keyTest(
            event,
            this.getAppState(),
            this.getElementsIncludingDeleted(),
            this.app,
          ),
      );

    if (data.length !== 1) {
      if (data.length > 1) {
        console.warn("Canceling as multiple actions match this shortcut", data);
      }
      return false;
    }

    const action = data[0];

    if (this.getAppState().viewModeEnabled && action.viewMode !== true) {
      return false;
    }

    const elements = this.getElementsIncludingDeleted();
    const appState = this.getAppState();
    const value = null;

    trackAction(action, "keyboard", appState, elements, this.app, null);

    event.preventDefault();
    event.stopPropagation();
    this.updater(data[0].perform(elements, appState, value, this.app));
    return true;
  }

  executeAction<T extends Action>(
    action: T,
    source: ActionSource = "api",
    value: Parameters<T["perform"]>[2] = null,
    ids?: readonly string[],
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const elements = this.getElementsIncludingDeleted();
    const state = this.getAppState();
    const appState = ids
      ? {
          ...state,
          selectedElementIds: Object.fromEntries(
            ids.map((id) => [id, true as const]),
          ),
          selectedGroupIds: {},
          selectedLinearElement: null,
          whiteboardSelection: undefined,
          editingGroupId: null,
        }
      : state;
    if (
      ids &&
      (!ids.length ||
        ids.some(
          (id) =>
            !elements.some(
              (element) => element.id === id && !element.isDeleted,
            ),
        ))
    ) {
      throw new Error("ACTION_TARGET_MISSING");
    }
    trackAction(action, source, appState, elements, this.app, value);
    if (!ids) {
      this.updater(action.perform(elements, appState, value, this.app));
      return;
    }
    const versions = new Map(
      elements.map((element) => [element.id, element.version]),
    );
    const staged = cloneJSON(elements);
    const originals = new Map(staged.map((element) => [element.id, element]));
    const scene = new Scene(staged, { skipValidation: true });
    const scopedApp = new Proxy(this.app, {
      get: (app, key) => (key === "scene" ? scene : Reflect.get(app, key, app)),
    });
    let result: ActionResult | Promise<ActionResult>;
    try {
      result = action.perform(staged, appState, value, scopedApp);
    } catch (failure) {
      scene.destroy();
      throw failure;
    }
    // Explicit object operations never borrow or replace the user's live selection.
    // Merge async font/style results into the latest scene, retaining unrelated work.
    const before = new Map(elements.map((element) => [element.id, element]));
    const commit = (result: ActionResult) => {
      signal?.throwIfAborted();
      if (!result || !result.elements) {
        throw new Error("ACTION_DID_NOT_RETURN_OBJECTS");
      }
      const latest = this.getElementsIncludingDeleted();
      const current = new Map(latest.map((element) => [element.id, element]));
      const changes = new Map(
        result.elements
          .filter(
            (element) =>
              originals.get(element.id) !== element ||
              element.version !== versions.get(element.id),
          )
          .map((element) => [element.id, element]),
      );
      const present = new Set(result.elements.map((element) => element.id));
      const removed = new Set(
        elements
          .filter((element) => !present.has(element.id))
          .map((element) => element.id),
      );
      if (
        [...changes.keys(), ...removed].some(
          (id) =>
            before.has(id) &&
            (current.get(id) !== before.get(id) ||
              current.get(id)?.version !== versions.get(id)),
        )
      ) {
        throw new DOMException("Action target changed", "AbortError");
      }
      const reordered = elements.some(
        (element, index) => result.elements![index]?.id !== element.id,
      );
      let next: readonly FcboardElement[];
      if (reordered) {
        if (
          latest.length !== elements.length ||
          latest.some((element, index) => element.id !== elements[index].id)
        ) {
          throw new DOMException("Object order changed", "AbortError");
        }
        next = result.elements.map(
          (element) =>
            changes.get(element.id) || current.get(element.id) || element,
        );
      } else {
        next = [
          ...latest
            .filter((element) => !removed.has(element.id))
            .map((element) => changes.get(element.id) || element),
          ...result.elements.filter((element) => !current.has(element.id)),
        ];
      }
      this.updater({ ...result, elements: next, appState: undefined });
    };
    if (isPromiseLike(result)) {
      return result.then(commit).finally(() => scene.destroy());
    }
    try {
      commit(result);
    } finally {
      scene.destroy();
    }
  }

  /**
   * @param data additional data sent to the PanelComponent
   */
  renderAction = (name: ActionName, data?: PanelComponentProps["data"]) => {
    const canvasActions = this.app.props.UIOptions.canvasActions;

    if (
      this.actions[name] &&
      "PanelComponent" in this.actions[name] &&
      (name in canvasActions
        ? canvasActions[name as keyof typeof canvasActions]
        : true)
    ) {
      const action = this.actions[name];
      const PanelComponent = action.PanelComponent!;
      PanelComponent.displayName = "PanelComponent";
      const elements = this.getElementsIncludingDeleted();
      const appState = this.getAppState();
      const updateData = (formState?: any) => {
        trackAction(action, "ui", appState, elements, this.app, formState);

        this.updater(
          action.perform(
            this.getElementsIncludingDeleted(),
            this.getAppState(),
            formState,
            this.app,
          ),
        );
      };

      return (
        <PanelComponent
          elements={this.getElementsIncludingDeleted()}
          appState={this.getAppState()}
          updateData={updateData}
          appProps={this.app.props}
          app={this.app}
          data={data}
          renderAction={this.renderAction}
        />
      );
    }

    return null;
  };

  isActionEnabled = (action: Action) => {
    const elements = this.getElementsIncludingDeleted();
    const appState = this.getAppState();

    return (
      !action.predicate ||
      action.predicate(elements, appState, this.app.props, this.app)
    );
  };
}
