import { fileTransferChannel, sameTransferFile } from "./fileTransferWire.js";
import { gatherPeerIce, hostPeer } from "./peerSignaling.js";

/** @param {import("./peerTypes").FileHostOptions} options */
export const hostFileTransfer = async (options) => {
  let release;
  const room = await hostPeer(
    options.origin,
    options.outgoing ? "download" : "upload",
    async (signal) => {
      if (signal.kind === "offline" || signal.kind === "left") {
        release?.();
        if (signal.kind === "offline" && !options.signal.aborted) {
          options.fail(true);
        }
        return;
      }
      if (signal.kind !== "offer") {
        return;
      }
      release?.();
      const peer = new RTCPeerConnection({ iceServers: [] });
      let id = "";
      let requested = [];
      let accepted = false;
      let count = 0;
      let offset = 0;
      let size = 0;
      let timeout;
      let closed = false;
      let lastProgress = 0;
      const releasePeer = () => {
        if (closed) {
          return;
        }
        closed = true;
        clearTimeout(timeout);
        peer.close();
        if (id) {
          options.event({ kind: "cancelled", id, count, offset, size });
        }
        release = undefined;
      };
      release = releasePeer;
      const disconnect = (error) => {
        releasePeer();
        room.disconnect();
        if (error && !options.signal.aborted) {
          options.fail(false);
        }
      };
      timeout = setTimeout(() => disconnect(true), 22000);
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === "failed") {
          disconnect(true);
        }
      };
      let opened = false;
      peer.ondatachannel = ({ channel }) => {
        if (opened || channel.label !== "files") {
          channel.close();
          return;
        }
        opened = true;
        channel.addEventListener("close", () => disconnect(!!id && accepted));
        let downloading = false;
        const wire = fileTransferChannel(channel, {
          manifest: options.outgoing
            ? undefined
            : (files) => {
                if (id) {
                  throw new Error("Transfer already requested");
                }
                id = crypto.randomUUID();
                requested = files.slice();
                count = files.length;
                offset = 0;
                size = files.reduce((sum, file) => sum + file.size, 0);
                const answer = (allow) => {
                  if (!id || closed || accepted) {
                    throw new Error("Transfer expired");
                  }
                  clearTimeout(timeout);
                  wire.decision(allow);
                  accepted = allow;
                  if (allow) {
                    options.event({
                      kind: "progress",
                      id,
                      count,
                      offset,
                      size,
                    });
                    timeout = setTimeout(() => disconnect(true), 30000);
                  } else {
                    options.event({
                      kind: "cancelled",
                      id,
                      count,
                      offset,
                      size,
                    });
                    id = "";
                  }
                };
                timeout = setTimeout(() => {
                  if (!closed && !accepted && id) {
                    answer(false);
                  }
                }, 60000);
                options.offer(
                  { kind: "offer", id, name: "", files, count, offset, size },
                  answer,
                );
              },
          receive: options.outgoing
            ? undefined
            : async (file) => {
                const expected = requested[0];
                if (
                  !accepted ||
                  !expected ||
                  !sameTransferFile(expected, file)
                ) {
                  throw new Error("File not accepted");
                }
                const writer = await options.writer(file, (completed) => {
                  if (!closed) {
                    options.event({
                      kind: "received",
                      id,
                      count,
                      offset,
                      size,
                      file: completed,
                    });
                    requested.shift();
                    if (!requested.length) {
                      options.event({ kind: "done", id, count, offset, size });
                      clearTimeout(timeout);
                      id = "";
                      accepted = false;
                    } else {
                      clearTimeout(timeout);
                      timeout = setTimeout(() => disconnect(true), 30000);
                    }
                  }
                });
                return {
                  ...writer,
                  async append(bytes) {
                    await writer.append(bytes);
                    offset += bytes.byteLength;
                    const now = Date.now();
                    if (now - lastProgress >= 100 || offset === size) {
                      lastProgress = now;
                      options.event({
                        kind: "progress",
                        id,
                        count,
                        offset,
                        size,
                      });
                      clearTimeout(timeout);
                      timeout = setTimeout(() => disconnect(true), 30000);
                    }
                  },
                };
              },
          download: options.outgoing
            ? (fileId) => {
                const source = options.outgoing?.find(
                  ({ file }) => file.id === fileId,
                );
                if (!source || downloading) {
                  throw new Error("File unavailable");
                }
                downloading = true;
                void wire.sendFile(source).then(
                  () => {
                    downloading = false;
                  },
                  () => disconnect(true),
                );
              }
            : undefined,
          error: () => disconnect(true),
        });
        const ready = () => {
          clearTimeout(timeout);
          if (options.outgoing) {
            try {
              wire.manifest(options.outgoing.map((source) => source.file));
            } catch {
              disconnect(true);
            }
          }
        };
        if (channel.readyState === "open") {
          ready();
        } else {
          channel.addEventListener("open", ready, { once: true });
        }
      };
      try {
        await peer.setRemoteDescription({ type: "offer", sdp: signal.sdp });
        await peer.setLocalDescription(await peer.createAnswer());
        await gatherPeerIce(peer);
        if (!closed && peer.localDescription) {
          room.send({ kind: "answer", sdp: peer.localDescription.sdp });
        }
      } catch {
        if (!closed) {
          disconnect(true);
        }
      }
    },
    options.signal,
  );
  options.signal.addEventListener("abort", () => release?.(), { once: true });
  if (options.signal.aborted) {
    release?.();
  }
  return room.url;
};
