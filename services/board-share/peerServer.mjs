import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { clearInterval, setInterval } from "node:timers";

import { WebSocketServer, WebSocket } from "ws";

/** Short-lived, two-party rooms relay SDP only. Media and file bytes stay on WebRTC. */
function peerSignaling(originAllowed) {
  const rooms = new Map();
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
    perMessageDeflate: false,
  });
  const deliver = (socket, message) => {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  };
  const heartbeat = setInterval(() => {
    for (const socket of sockets.clients) {
      if (!socket.alive) {
        socket.terminate();
      } else {
        socket.alive = false;
        socket.ping();
      }
    }
  }, 25000);
  heartbeat.unref();
  return {
    upgrade(request, socket, head, path) {
      const match = /^\/peer\/([a-f0-9]{32})(?:\/([a-f0-9]{64}))?$/.exec(path);
      const id = match?.[1];
      const secret = match?.[2];
      const existing = rooms.get(id);
      if (
        !id ||
        !originAllowed(request) ||
        (secret
          ? existing ||
            rooms.size >= 128 ||
            createHash("sha256").update(secret).digest("hex").slice(0, 32) !==
              id
          : !existing ||
            existing.guest ||
            existing.host.readyState !== WebSocket.OPEN)
      ) {
        socket.destroy();
        return;
      }
      sockets.handleUpgrade(request, socket, head, (connection) => {
        const room = existing || {
          host: connection,
          guest: undefined,
          offered: false,
          awaiting: false,
        };
        if (secret) {
          rooms.set(id, room);
        } else {
          room.guest = connection;
          room.offered = false;
          room.awaiting = false;
        }
        connection.alive = true;
        connection.on("pong", () => {
          connection.alive = true;
        });
        connection.on("error", () => connection.terminate());
        connection.on("close", () => {
          if (secret) {
            rooms.delete(id);
            room.guest?.close(1000);
          } else if (room.guest === connection) {
            room.guest = undefined;
            deliver(room.host, { kind: "left" });
          }
        });
        connection.on("message", (payload, binary) => {
          try {
            if (binary) {
              throw new Error("Unexpected binary data");
            }
            const message = JSON.parse(payload.toString());
            if (secret && message.kind === "disconnect") {
              room.guest?.close(1000);
              return;
            }
            const expected = secret
              ? "answer"
              : room.offered
              ? "restart"
              : "offer";
            if (
              !room.guest ||
              message.kind !== expected ||
              typeof message.sdp !== "string" ||
              !message.sdp.startsWith("v=0") ||
              room.awaiting !== Boolean(secret)
            ) {
              throw new Error("Unexpected signal");
            }
            room.offered = true;
            room.awaiting = !secret;
            deliver(secret ? room.guest : room.host, {
              kind: message.kind,
              sdp: message.sdp,
            });
          } catch {
            connection.close(1008);
          }
        });
        deliver(connection, { kind: "registered" });
        if (!secret) {
          deliver(room.host, { kind: "ready" });
        }
      });
    },
    close() {
      clearInterval(heartbeat);
      for (const socket of sockets.clients) {
        socket.terminate();
      }
      sockets.close();
    },
  };
}

const assets = new Map([
  ["index.html", "text/html; charset=utf-8"],
  ["peerPage.js", "text/javascript; charset=utf-8"],
  ["peerSignaling.js", "text/javascript; charset=utf-8"],
  ["fileTransferWire.js", "text/javascript; charset=utf-8"],
  ["projectionSender.js", "text/javascript; charset=utf-8"],
  ["projectionMessages.json", "application/json; charset=utf-8"],
]);

export function createPeerServer({ directory, origins = [] }) {
  const allowed = new Set([
    "https://localhost",
    "capacitor://localhost",
    "https://appassets.androidplatform.net",
    ...origins,
  ]);
  const signaling = peerSignaling(
    ({ headers }) =>
      !headers.origin ||
      headers.origin === `https://${headers.host}` ||
      allowed.has(headers.origin),
  );
  const server = createServer((request, response) => {
    const route = request.url?.split("?")[0];
    if (route === "/peer/health" && request.method === "GET") {
      response.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      response.end('{"service":"fcboard-peer","ready":true}');
      return;
    }
    const name = route?.startsWith("/peer/") && route.slice(6);
    const mime = assets.get(name);
    if (!mime || request.method !== "GET") {
      response.writeHead(404).end();
      return;
    }
    const stream = createReadStream(resolve(directory, name));
    stream.on("error", () => {
      if (!response.headersSent) {
        response.writeHead(404).end();
      } else {
        response.destroy();
      }
    });
    stream.on("open", () => {
      response.writeHead(200, {
        "Content-Type": mime,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' wss:; frame-ancestors 'none'; base-uri 'none'",
      });
      stream.pipe(response);
    });
  });
  server.on("upgrade", (request, socket, head) => {
    signaling.upgrade(request, socket, head, request.url?.split("?")[0]);
  });
  server.on("close", () => signaling.close());
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const server = createPeerServer({
    directory:
      process.env.FCBOARD_PEER_DIR ||
      resolve(import.meta.dirname, "../../app/peer"),
    origins: (process.env.FCBOARD_PEER_ORIGINS || "")
      .split(",")
      .filter(Boolean),
  });
  server.listen(Number(process.env.FCBOARD_PEER_PORT || 8081), "127.0.0.1");
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      server.close();
      process.exit(0);
    });
  }
}
