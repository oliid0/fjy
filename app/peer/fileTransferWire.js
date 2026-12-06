export const MAX_TRANSFER_BYTES = 512 * 1024 * 1024;
export const MAX_TRANSFER_FILES = 50;
const CHUNK = 32 * 1024;
const WINDOW = 16;

/** @param {unknown} value @returns {import("./peerTypes").TransferFile[]} */
export const transferManifest = (value) => {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > MAX_TRANSFER_FILES
  ) {
    throw new Error("Invalid file list");
  }
  const ids = new Set();
  let total = 0;
  return value.map((item) => {
    if (
      !item ||
      typeof item.id !== "string" ||
      !/^[\w-]{1,80}$/.test(item.id) ||
      ids.has(item.id) ||
      typeof item.name !== "string" ||
      !item.name.trim() ||
      item.name.length > 255 ||
      /[/\\]/.test(item.name) ||
      Array.from(item.name).some((character) => character.charCodeAt(0) < 32) ||
      typeof item.type !== "string" ||
      item.type.length > 160 ||
      !Number.isSafeInteger(item.size) ||
      item.size < 0 ||
      item.size > MAX_TRANSFER_BYTES
    ) {
      throw new Error("Invalid file metadata");
    }
    total += item.size;
    if (total > MAX_TRANSFER_BYTES) {
      throw new Error("Transfer exceeds the file size limit");
    }
    ids.add(item.id);
    return { id: item.id, name: item.name, type: item.type, size: item.size };
  });
};

/** @param {File} file @returns {import("./peerTypes").TransferSource} */
export const browserFileSource = (file) => ({
  file: {
    id: crypto.randomUUID(),
    name: file.name,
    type: file.type,
    size: file.size,
  },
  read: (offset, length) => file.slice(offset, offset + length).arrayBuffer(),
});

/**
 * @param {RTCDataChannel} channel
 * @param {import("./peerTypes").TransferHandlers} handlers
 */
export const fileTransferChannel = (channel, handlers) => {
  channel.binaryType = "arraybuffer";
  let failed = false;
  let sending = false;
  let incoming;
  let waiter;
  let queue = Promise.resolve();
  const send = (message) => channel.send(JSON.stringify(message));
  const finish = () => {
    failed = true;
    waiter?.(new Error("The connection closed"));
    incoming?.writer.abort();
    incoming = undefined;
  };
  const fail = (error) => {
    if (!failed) {
      finish();
      channel.close();
      handlers.error?.(error);
    }
  };
  channel.addEventListener("close", finish);
  channel.addEventListener("error", () =>
    fail(new Error("The connection failed")),
  );
  channel.addEventListener("message", ({ data }) => {
    queue = queue
      .then(async () => {
        if (failed) {
          return;
        }
        if (data instanceof ArrayBuffer) {
          if (
            !incoming ||
            !data.byteLength ||
            data.byteLength > CHUNK ||
            incoming.offset + data.byteLength > incoming.file.size
          ) {
            throw new Error("Unexpected file content");
          }
          const current = incoming;
          await current.writer.append(data);
          if (failed) {
            return;
          }
          current.offset += data.byteLength;
          if (++current.chunks % WINDOW === 0) {
            send({ kind: "ack" });
          }
          return;
        }
        if (typeof data !== "string" || data.length > 65536) {
          throw new Error("Invalid transfer message");
        }
        const message = JSON.parse(data);
        if (message.kind === "ack" && waiter) {
          waiter();
        } else if (
          message.kind === "manifest" &&
          handlers.manifest &&
          !incoming
        ) {
          handlers.manifest(transferManifest(message.files));
        } else if (
          message.kind === "decision" &&
          handlers.decision &&
          typeof message.accepted === "boolean"
        ) {
          handlers.decision(message.accepted);
        } else if (
          message.kind === "download" &&
          handlers.download &&
          typeof message.id === "string"
        ) {
          handlers.download(message.id);
        } else if (message.kind === "begin" && handlers.receive && !incoming) {
          const [file] = transferManifest([message.file]);
          const writer = await handlers.receive(file);
          if (failed) {
            writer.abort();
            return;
          }
          incoming = { file, writer, offset: 0, chunks: 0 };
          send({ kind: "ack" });
        } else if (
          message.kind === "end" &&
          incoming &&
          incoming.offset === incoming.file.size
        ) {
          await incoming.writer.finish();
          incoming = undefined;
          if (!failed) {
            send({ kind: "ack" });
          }
        } else {
          throw new Error("Unexpected file transfer message");
        }
      })
      .catch(fail);
  });
  const acknowledged = (write) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => done(new Error("The transfer timed out")),
        30000,
      );
      function done(error) {
        clearTimeout(timer);
        waiter = undefined;
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      }
      waiter = done;
      try {
        write();
      } catch (error) {
        done(error instanceof Error ? error : new Error(String(error)));
      }
    });
  return {
    /** @param {import("./peerTypes").TransferFile[]} files */
    manifest(files) {
      send({ kind: "manifest", files: transferManifest(files) });
    },
    /** @param {boolean} accepted */
    decision(accepted) {
      send({ kind: "decision", accepted });
    },
    /** @param {string} id */
    download(id) {
      send({ kind: "download", id });
    },
    /** @param {import("./peerTypes").TransferSource} source @param {(sent: number) => void} [progress] */
    async sendFile(source, progress) {
      if (sending || failed) {
        throw new Error("The connection is busy or closed");
      }
      sending = true;
      try {
        await acknowledged(() => send({ kind: "begin", file: source.file }));
        let chunks = 0;
        for (let offset = 0; offset < source.file.size; ) {
          const length = Math.min(CHUNK, source.file.size - offset);
          const bytes = await source.read(offset, length);
          if (failed || bytes.byteLength !== length) {
            throw new Error("Incomplete file read");
          }
          if (++chunks % WINDOW === 0) {
            await acknowledged(() => channel.send(bytes));
          } else {
            channel.send(bytes);
          }
          offset += length;
          progress?.(offset);
        }
        await acknowledged(() => send({ kind: "end" }));
      } catch (error) {
        fail(error);
        throw error;
      } finally {
        sending = false;
      }
    },
  };
};

/** @param {import("./peerTypes").TransferFile} left @param {import("./peerTypes").TransferFile} right */
export const sameTransferFile = (left, right) =>
  left.id === right.id &&
  left.name === right.name &&
  left.type === right.type &&
  left.size === right.size;
