import {
  browserFileSource,
  fileTransferChannel,
  transferManifest,
} from "./fileTransferWire.js";
import { gatherPeerIce, joinPeer } from "./peerSignaling.js";

import { startProjectionPage } from "./projectionSender.js";

import { fileTransferMessages, pageLanguage } from "./pageLanguage.js";

const title = document.getElementById("title");
const status = document.getElementById("status");
const action = document.getElementById("action");
const files = document.getElementById("files");
const pickers = document.getElementById("pickers");
const progress = document.getElementById("progress");
const text = pageLanguage(fileTransferMessages);

async function startFiles(mode, room) {
  status.textContent = text.connecting;
  const peer = new RTCPeerConnection({ iceServers: [] });
  const channel = peer.createDataChannel("files", { ordered: true });
  const urls = new Set();
  const labels = new Map();
  let sending;
  let downloading;
  let ended = false;
  let connected = false;
  const end = (message) => {
    if (ended) {
      return;
    }
    ended = true;
    clearTimeout(timeout);
    peer.close();
    socket.close();
    pickers.hidden = true;
    action.disabled = true;
    progress.hidden = true;
    for (const { button } of labels.values()) {
      button.disabled = true;
    }
    status.textContent = message;
  };
  const setProgress = (size, offset) => {
    progress.hidden = false;
    progress.max = Math.max(size, 1);
    progress.value = size ? offset : 1;
  };
  const updateDownloads = (disabled) => {
    for (const { button } of labels.values()) {
      button.disabled = disabled;
    }
  };
  const wire = fileTransferChannel(channel, {
    manifest:
      mode === "download"
        ? (manifest) => {
            if (labels.size) {
              throw new Error("The file list already exists");
            }
            status.textContent = text.choose;
            manifest.forEach((file) => {
              const row = document.createElement("li");
              const name = document.createElement("span");
              const button = document.createElement("button");
              button.type = "button";
              button.textContent = text.download;
              button.onclick = () => {
                downloading = file.id;
                updateDownloads(true);
                status.textContent = text.receiving;
                setProgress(file.size, 0);
                wire.download(file.id);
              };
              name.textContent = file.name;
              row.append(name, button);
              files.append(row);
              labels.set(file.id, { row, button, file });
            });
          }
        : undefined,
    receive:
      mode === "download"
        ? async (file) => {
            const item = labels.get(file.id);
            if (
              downloading !== file.id ||
              !item ||
              file.size !== item.file.size ||
              file.name !== item.file.name ||
              file.type !== item.file.type
            ) {
              throw new Error("File was not requested");
            }
            const chunks = [];
            let received = 0;
            return {
              async append(bytes) {
                chunks.push(bytes);
                received += bytes.byteLength;
                setProgress(file.size, received);
              },
              async finish() {
                const url = URL.createObjectURL(
                  new Blob(chunks, { type: "application/octet-stream" }),
                );
                urls.add(url);
                const link = document.createElement("a");
                link.href = url;
                link.download = file.name;
                link.textContent = text.download;
                item.button.replaceWith(link);
                link.click();
                downloading = undefined;
                progress.hidden = true;
                status.textContent = text.choose;
                updateDownloads(false);
              },
              abort() {
                chunks.length = 0;
              },
            };
          }
        : undefined,
    decision:
      mode === "upload"
        ? (accepted) => {
            const selection = sending;
            if (!selection) {
              throw new Error("No upload requested");
            }
            if (!accepted) {
              sending = undefined;
              action.disabled = false;
              status.textContent = text.rejected;
              return;
            }
            void (async () => {
              const size = selection.reduce(
                (sum, source) => sum + source.file.size,
                0,
              );
              let sent = 0;
              for (const source of selection) {
                const previous = sent;
                await wire.sendFile(source, (offset) =>
                  setProgress(size, previous + offset),
                );
                sent += source.file.size;
              }
              sending = undefined;
              progress.hidden = true;
              action.disabled = false;
              status.textContent = text.done;
            })().catch(() => end(text.failed));
          }
        : undefined,
    error: () => end(text.failed),
  });
  if (mode === "upload") {
    action.textContent = text.upload;
    action.onclick = () => {
      pickers.hidden = !pickers.hidden;
    };
    [
      [text.gallery, "image/*,video/*", ""],
      [text.camera, "image/*", "environment"],
      [text.browse, "", ""],
    ].forEach(([label, accept, capture]) => {
      const button = document.createElement("button");
      const input = document.createElement("input");
      input.type = "file";
      input.accept = accept;
      input.multiple = !capture;
      if (capture) {
        input.setAttribute("capture", capture);
      }
      input.hidden = true;
      input.onchange = () => {
        const selection = Array.from(input.files || [], browserFileSource);
        input.value = "";
        if (!selection.length || sending || ended) {
          return;
        }
        try {
          const manifest = transferManifest(
            selection.map((source) => source.file),
          );
          sending = selection;
          wire.manifest(manifest);
          action.disabled = true;
          pickers.hidden = true;
          status.textContent = text.waiting;
        } catch {
          sending = undefined;
          status.textContent = text.failed;
        }
      };
      button.type = "button";
      button.textContent = label;
      button.onclick = () => input.click();
      pickers.append(button, input);
    });
  }
  const socket = joinPeer(room, (signal) => {
    if (signal.kind === "answer") {
      void peer
        .setRemoteDescription({ type: "answer", sdp: signal.sdp })
        .catch(() => end(text.failed));
    } else if (signal.kind === "offline") {
      end(text.failed);
    }
  });
  const timeout = setTimeout(() => end(text.failed), 22000);
  channel.onopen = () => {
    connected = true;
    clearTimeout(timeout);
    if (mode === "upload") {
      status.textContent = text.ready;
      action.hidden = false;
    }
  };
  channel.onclose = () => end(text.failed);
  peer.onconnectionstatechange = () => {
    if (
      peer.connectionState === "failed" ||
      (connected && peer.connectionState === "closed")
    ) {
      end(text.failed);
    }
  };
  window.addEventListener(
    "pagehide",
    () => {
      end("");
      for (const url of urls) {
        URL.revokeObjectURL(url);
      }
    },
    { once: true },
  );
  try {
    await socket.ready;
    await peer.setLocalDescription(await peer.createOffer());
    await gatherPeerIce(peer);
    if (!ended && peer.localDescription) {
      socket.send({ kind: "offer", sdp: peer.localDescription.sdp });
    }
  } catch {
    end(text.failed);
  }
}

// Scanning another board code can change the fragment in this same browser tab.
window.addEventListener("hashchange", () => location.reload());

const match = /^#(cast|upload|download)\/([a-f0-9]{32})$/.exec(location.hash);
if (match?.[1] === "cast") {
  document.body.dataset.mode = "cast";
  try {
    const response = await fetch(
      new URL("./projectionMessages.json", import.meta.url),
    );
    if (!response.ok) {
      throw new Error("Projection languages are unavailable");
    }
    const strings = pageLanguage(await response.json());
    document.title = title.textContent = strings.title;
    startProjectionPage(match[2], strings);
  } catch {
    status.textContent = text.failed;
  }
} else if (match?.[1] === "upload" || match?.[1] === "download") {
  document.title = title.textContent = text.title;
  void startFiles(match[1], match[2]).catch(() => {
    status.textContent = text.failed;
  });
} else {
  document.title = title.textContent = text.title;
  status.textContent = text.failed;
}
