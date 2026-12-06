import {
  browserFileSource,
  fileTransferChannel,
  transferManifest,
} from "./fileTransferWire.js";
import { gatherPeerIce, joinPeer } from "./peerSignaling.js";

import { startProjectionPage } from "./projectionSender.js";

const casting = await fetch(
  new URL("./projectionMessages.json", import.meta.url),
).then((response) => response.json());

const keys = navigator.languages.length
  ? navigator.languages
  : [navigator.language];
const language = keys
  .flatMap((key) => {
    const tag = key.toLowerCase();
    if (tag in casting) {
      return [tag];
    }
    if (/^zh(-|$)/.test(tag)) {
      return [/hant|-(tw|hk|mo)$/.test(tag) ? "zh-tw" : "zh-cn"];
    }
    return [tag.split("-")[0]];
  })
  .find((key) => key in casting);
const locale = language || "en";
document.documentElement.lang = locale;
const title = document.getElementById("title");
const status = document.getElementById("status");
const action = document.getElementById("action");
const files = document.getElementById("files");
const pickers = document.getElementById("pickers");
const progress = document.getElementById("progress");
const messages = {
  en: {
    upload: "Upload",
    download: "Download",
    title: "File transfer",
    gallery: "Photo library",
    camera: "Camera",
    browse: "Choose files",
    connecting: "Connecting to the whiteboard…",
    waiting: "Waiting for the whiteboard to accept…",
    ready: "Choose files to send to the whiteboard.",
    done: "Files delivered.",
    rejected: "The whiteboard declined the transfer.",
    failed:
      "Connection ended. Check that both devices are on the same network and scan the code again.",
    receiving: "Receiving file…",
    choose: "Choose a file to download.",
  },
  "zh-cn": {
    upload: "上传",
    download: "下载",
    title: "文件快传",
    gallery: "图库",
    camera: "相机",
    browse: "选择文件",
    connecting: "正在连接白板…",
    waiting: "正在等待白板确认接收…",
    ready: "请选择要传到白板的文件。",
    done: "文件已送达。",
    rejected: "白板已拒绝本次传输。",
    failed: "连接已结束。请确认两台设备在同一网络后重新扫码。",
    receiving: "正在接收…",
    choose: "请选择要下载的文件。",
  },
  "zh-tw": {
    upload: "上傳",
    download: "下載",
    title: "檔案快傳",
    gallery: "圖庫",
    camera: "相機",
    browse: "選擇檔案",
    connecting: "正在連線至白板…",
    waiting: "正在等待白板確認接收…",
    ready: "請選擇要傳到白板的檔案。",
    done: "檔案已送達。",
    rejected: "白板已拒絕本次傳輸。",
    failed: "連線已結束。請確認兩部裝置在同一網路後重新掃碼。",
    receiving: "正在接收…",
    choose: "請選擇要下載的檔案。",
  },
};
const text =
  messages[locale === "zh-hk" ? "zh-tw" : locale in messages ? locale : "en"];

async function startFiles(mode, room) {
  document.title = title.textContent = text.title;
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
  document.title = title.textContent = casting[locale].title;
  startProjectionPage(match[2], casting[locale]);
} else if (match?.[1] === "upload" || match?.[1] === "download") {
  void startFiles(match[1], match[2]).catch(() => {
    status.textContent = text.failed;
  });
} else {
  status.textContent = text.failed;
}
