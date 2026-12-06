import { useEffect } from "react";
import { Capacitor } from "@capacitor/core";
import { fileOpen } from "browser-fs-access";
import {
  normalizeFile,
  isSupportedImageFile,
} from "@fcboard/fcboard/data/blob";
import { t } from "@fcboard/fcboard/i18n";
import { mediaResourceId } from "@fcboard/fcboard/interactiveHtml";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { contentViewport } from "./board";
import { Media } from "./builtinNative";
import { isNativeDocumentInput } from "./documentInput";
import { classroomCommands } from "./commands";
import { pendingMediaPlayback, saveMediaFiles } from "./mediaPlaylist";
import {
  boardFileKind,
  imageFileType,
  mediaFileType,
  OPEN_ACCEPT,
  openFileTypes,
} from "./fileTypes";

import { toolWindows } from "./toolWindows";

import type { DocumentInput } from "./documentInput";

type ReceivedSelection =
  | { source: DocumentInput }
  | { playbackKey: string; title: string; video: boolean };

export const ToolMedia = ({ api }: { api: FcboardImperativeAPI }) => {
  useEffect(() => {
    const open = async (
      args: Record<string, unknown>,
      selection?: ReceivedSelection,
    ) => {
      const signal =
        args.signal instanceof AbortSignal
          ? args.signal
          : new AbortController().signal;
      signal.throwIfAborted();
      let images: File[] = [];
      let playlist: File[] = [];
      let documents: DocumentInput[] = [];
      let key: string | undefined;
      let title: string | undefined;
      let video = false;
      const source =
        selection && "source" in selection ? selection.source : undefined;
      if (selection && "playbackKey" in selection) {
        key = selection.playbackKey;
        title = selection.title;
        video = selection.video;
      } else if (source && isNativeDocumentInput(source)) {
        documents.push(source);
      } else if (source instanceof File || !Capacitor.isNativePlatform()) {
        let files: File[];
        try {
          files =
            source instanceof File
              ? [source]
              : await fileOpen({ multiple: true, extensions: OPEN_ACCEPT });
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") {
            return { cancelled: true };
          }
          throw error;
        }
        if (files.some((file) => !boardFileKind(file))) {
          throw new Error(t("errors.unsupportedFileType"));
        }
        images = files.filter((file) => boardFileKind(file) === "image");
        documents = files.filter((file) =>
          ["board", "document"].includes(boardFileKind(file)!),
        );
        playlist = files
          .filter((file) => boardFileKind(file) === "playback")
          .map(
            (file) =>
              new File([file], file.name, { type: mediaFileType(file) }),
          );
        if (playlist.length) {
          key = crypto.randomUUID();
          title = playlist[0].name;
          video = playlist[0].type.startsWith("video/");
        }
      } else {
        const result = await Media.open({ fileTypes: openFileTypes });
        signal.throwIfAborted();
        if (result.cancelled) {
          return { cancelled: true };
        }
        for (const item of result.images || []) {
          const response = await fetch(Capacitor.convertFileSrc(item.uri), {
            signal,
          });
          if (!response.ok) {
            throw new Error(t("errors.imageInsertError"));
          }
          images.push(
            new File([await response.blob()], item.name, { type: item.mime }),
          );
        }
        for (const item of result.documents || []) {
          if (isNativeDocumentInput(item)) {
            documents.push(item);
            continue;
          }
          if (!("uri" in item)) {
            throw new Error(t("alerts.couldNotLoadInvalidFile"));
          }
          const response = await fetch(Capacitor.convertFileSrc(item.uri), {
            signal,
          });
          if (!response.ok) {
            throw new Error(t("alerts.couldNotLoadInvalidFile"));
          }
          const blob = await response.blob();
          if (blob.size > 64 * 1024 * 1024) {
            throw new Error(t("errors.unsupportedFileType"));
          }
          documents.push(new File([blob], item.name, { type: item.mime }));
        }
        key = result.key;
        title = result.title;
        video = !!result.video;
      }
      signal.throwIfAborted();
      for (const file of documents) {
        await classroomCommands.execute({
          name:
            file instanceof File && boardFileKind(file) === "board"
              ? "board.open"
              : "document.share.open",
          args: { file, signal },
        });
      }
      signal.throwIfAborted();
      if (images.length) {
        const normalizedImages = await Promise.all(
          images.map(async (file) => {
            const type = imageFileType(file);
            const image = await normalizeFile(
              type === file.type ? file : new File([file], file.name, { type }),
            );
            if (!isSupportedImageFile(image)) {
              throw new Error(t("errors.imageInsertError"));
            }
            return image;
          }),
        );
        signal.throwIfAborted();
        const view = contentViewport(api);
        await api.insertImages(
          normalizedImages,
          (view.left + view.right) / 2,
          (view.top + view.bottom) / 2,
        );
      }
      if (!key) {
        return { images: images.length, documents: documents.length };
      }
      if (playlist.length) {
        await saveMediaFiles(key, playlist);
      }
      signal.throwIfAborted();
      pendingMediaPlayback.add(key);
      try {
        const result = await classroomCommands.execute({
          name: "canvas.resource",
          args: {
            signal,
            resource: {
              id: mediaResourceId,
              title: (title || t("fcboard.media")).slice(0, 160),
              html: "",
              media: { key, video },
            },
          },
        });
        return {
          open: true,
          images: images.length,
          ...(result as { ids: string[] }),
        };
      } catch (error) {
        pendingMediaPlayback.delete(key);
        throw error;
      }
    };
    const stopFiles = classroomCommands.register(
      "files.pick",
      "Open the system file picker and route BZD to the editable board importer, images to canvas, audio/video to a media window, and documents to the existing internal viewer.",
      (args) => open(args),
    );
    const stopTransfer = classroomCommands.register(
      "files.openTransfer",
      "@internal",
      (args) => {
        if (args.source instanceof File || isNativeDocumentInput(args.source)) {
          return open(args, { source: args.source });
        }
        if (
          typeof args.playbackKey === "string" &&
          typeof args.title === "string"
        ) {
          return open(args, {
            playbackKey: args.playbackKey,
            title: args.title,
            video: args.video === true,
          });
        }
        throw new Error(t("errors.unsupportedFileType"));
      },
    );
    const stopControl = classroomCommands.register(
      "media.control",
      "Control the media window, optionally by id. action=read|play|pause|seek|speed|next|previous|enhance|close. Seek uses seconds, speed uses 0.25..3 and Android enhancement uses level 0..3.",
      (args) => {
        if (
          ![
            "read",
            "play",
            "pause",
            "seek",
            "speed",
            "next",
            "previous",
            "enhance",
            "close",
          ].includes(String(args.action))
        ) {
          throw new Error(t("fcboard.invalid_style_parameters"));
        }
        const ids = toolWindows()
          .filter((item) => item.resource.id === mediaResourceId)
          .map((item) => item.id);
        const target =
          args.id === undefined ? ids.at(-1) : ids.find((id) => id === args.id);
        if (!target) {
          if (
            args.id === undefined &&
            (args.action === "read" || args.action === "close")
          ) {
            return { open: false };
          }
          throw new Error(t("fcboard.media_choose"));
        }
        return classroomCommands.execute({
          name: `media.object.${target}`,
          args,
        });
      },
    );
    return () => {
      stopFiles();
      stopTransfer();
      stopControl();
    };
  }, [api]);
  return null;
};
