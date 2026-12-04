package com.fcjy.fcboard;

import fi.iki.elonen.NanoWSD;
import fi.iki.elonen.NanoWSD.WebSocketFrame.CloseCode;
import fi.iki.elonen.NanoWSD.WebSocketFrame.OpCode;
import org.json.JSONObject;
import java.io.InputStream;
import java.io.IOException;
import java.net.Socket;
import java.net.SocketException;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;

/** One local server serves the bundled app and authenticated whiteboard rooms. */
final class LanServer extends NanoWSD {
    interface Assets { InputStream open(String path) throws IOException; }
    private final Assets assets;
    private final Consumer<JSONObject> host;
    private final Set<WebSocket> peers = ConcurrentHashMap.newKeySet();
    private final Map<WebSocket, java.util.concurrent.ThreadPoolExecutor> writers = new ConcurrentHashMap<>();
    private final Map<WebSocket, Runnable> waiting = new ConcurrentHashMap<>();
    private volatile LanRoom room;
    private volatile String roomToken;
    private byte[] passwordSalt;
    private byte[] passwordHash;
    LanServer(Assets assets, Consumer<JSONObject> host) {
        super("0.0.0.0", 0);
        this.assets = assets; this.host = host;
    }

    @Override protected ClientHandler createClientHandler(Socket socket, InputStream input) {
        try { socket.setTcpNoDelay(true); } catch (SocketException disconnected) { }
        return super.createClientHandler(socket, input);
    }

    synchronized String startRoom(JSONObject initial) throws Exception {
        stopRoom();
        room = new LanRoom(); room.merge(initial);
        roomToken = UUID.randomUUID().toString().replace("-", "");
        return roomToken;
    }

    /** QRHttpPopu.syncPhotoPwdIfReady / disablePhotoPwd; keep the existing room and QR. */
    synchronized void setPassword(String password) throws Exception {
        if (room == null) throw new IllegalStateException("Collaboration ended");
        if (password == null || (!password.isEmpty() && !password.matches("[0-9]{4}"))) {
            throw new IllegalArgumentException("The password must contain four digits");
        }
        if (password.isEmpty()) {
            passwordSalt = null; passwordHash = null;
            for (Runnable join : new java.util.ArrayList<>(waiting.values())) join.run();
        } else {
            passwordSalt = new byte[32]; new java.security.SecureRandom().nextBytes(passwordSalt);
            passwordHash = hash(password);
        }
    }

    synchronized void stopRoom() {
        roomToken = null; room = null; passwordSalt = null; passwordHash = null;
        for (WebSocket peer : peers) abortSocket(peer);
        for (WebSocket peer : waiting.keySet()) abortSocket(peer);
        waiting.clear();
        peers.clear();
    }
    synchronized JSONObject snapshotRoom() throws Exception {
        if (room == null) throw new IllegalStateException("Collaboration ended");
        return room.snapshot();
    }

    private byte[] hash(String password) throws Exception {
        java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
        digest.update(passwordSalt);
        return digest.digest(password.getBytes(StandardCharsets.UTF_8));
    }
    private static void closeSocket(WebSocket socket, String reason) {
        try { socket.close(CloseCode.NormalClosure, reason, false); } catch (IOException ignored) { }
    }
    private void abortSocket(WebSocket socket) {
        waiting.remove(socket);
        try { socket.getHandshakeRequest().getInputStream().close(); } catch (IOException ignored) { }
        java.util.concurrent.ThreadPoolExecutor writer = writers.remove(socket);
        if (writer != null) writer.shutdownNow();
        peers.remove(socket);
    }
    private void enqueue(WebSocket socket, String text) {
        java.util.concurrent.ThreadPoolExecutor writer = writers.get(socket);
        if (writer == null) return;
        try { writer.execute(() -> { try { socket.send(text); } catch (IOException error) { abortSocket(socket); } }); }
        catch (java.util.concurrent.RejectedExecutionException slow) { abortSocket(socket); }
    }

    private void notifyPeers() {
        try { host.accept(new JSONObject().put("kind", "peers").put("count", peers.size())); }
        catch (org.json.JSONException error) { throw new IllegalStateException(error); }
    }

    synchronized void publish(String text, WebSocket sender) throws Exception {
        if (text.length() > 20 * 1024 * 1024) throw new IllegalArgumentException("A synchronized image exceeds 20 MB; use a smaller image");
        LanRoom current = room;
        if (current == null) throw new IllegalStateException("Collaboration is not active");
        JSONObject value = new JSONObject(text);
        if (!"scene".equals(value.optString("kind"))) throw new IllegalArgumentException("Invalid synchronization message");
        JSONObject accepted = current.resolve(value, sender == null);
        if (!peers.isEmpty()) {
            String resolved = accepted.toString();
            for (WebSocket peer : peers) enqueue(peer, resolved);
        }
        host.accept(accepted);
    }

    private boolean sameOrigin(IHTTPSession request) {
        String origin = request.getHeaders().get("origin");
        return origin == null || origin.equals("http://" + request.getHeaders().get("host"));
    }

    @Override protected WebSocket openWebSocket(IHTTPSession request) {
        String path = request.getUri();
        boolean board = roomToken != null && path.equals("/board/" + roomToken);
        return new WebSocket(request) {
            private boolean joined;
            private void join() throws Exception {
                synchronized (LanServer.this) {
                    if (room == null || !path.equals("/board/" + roomToken) || peers.size() >= 32) {
                        closeSocket(this, "The session ended or reached its participant limit"); return;
                    }
                    if (joined) return;
                    writers.put(this, new java.util.concurrent.ThreadPoolExecutor(1, 1, 0, java.util.concurrent.TimeUnit.MILLISECONDS,
                        new java.util.concurrent.ArrayBlockingQueue<>(16), task -> {
                            Thread thread = new Thread(task, "Fcboard-peer"); thread.setDaemon(true); return thread;
                        }));
                    waiting.remove(this);
                    enqueue(this, room.snapshot().toString()); peers.add(this); joined = true;
                }
                notifyPeers();
            }
            private void requestPassword(boolean incorrect) throws IOException {
                try { send(new JSONObject().put("kind", "auth").put("required", true).put("incorrect", incorrect).toString()); }
                catch (org.json.JSONException error) { throw new IOException(error); }
            }
            @Override protected void onOpen() {
                if (!sameOrigin(request) || !board || !path.equals("/board/" + roomToken)) {
                    closeSocket(this, "The session is invalid or ended"); return;
                }
                try {
                    synchronized (LanServer.this) {
                        if (passwordHash == null) join();
                        else {
                            waiting.put(this, () -> {
                                try { join(); } catch (Exception error) { closeSocket(this, "Connection failed"); }
                            });
                            requestPassword(false);
                        }
                    }
                } catch (Exception error) { closeSocket(this, "Connection failed"); }
            }
            @Override protected void onMessage(WebSocketFrame message) {
                try {
                    if (message.getOpCode() != OpCode.Text) return;
                    if ("ping".equals(message.getTextPayload())) { send("pong"); return; }
                    if (!joined) {
                        JSONObject auth = new JSONObject(message.getTextPayload());
                        boolean accepted;
                        synchronized (LanServer.this) {
                            accepted = room != null && path.equals("/board/" + roomToken) && "join".equals(auth.optString("kind"))
                                && (passwordHash == null || java.security.MessageDigest.isEqual(passwordHash, hash(auth.optString("password"))));
                            if (accepted) join(); else requestPassword(true);
                        }
                        return;
                    }
                    if ("snapshot".equals(message.getTextPayload())) {
                        synchronized (LanServer.this) { enqueue(this, snapshotRoom().toString()); }
                        return;
                    }
                    if (board && path.equals("/board/" + roomToken)) publish(message.getTextPayload(), this);
                } catch (Exception error) {
                    try { send(new JSONObject().put("error", error.getMessage()).toString()); } catch (Exception ignored) { }
                }
            }
            @Override protected void onClose(CloseCode code, String reason, boolean initiatedByRemote) {
                if (board) { abortSocket(this); notifyPeers(); }
            }
            @Override protected void onPong(WebSocketFrame pong) { }
            @Override protected void onException(IOException error) { abortSocket(this); closeSocket(this, "Connection closed"); }
        };
    }

    private Response json(Response.Status status, JSONObject data) {
        Response result = newFixedLengthResponse(status, "application/json; charset=utf-8", data.toString());
        result.addHeader("Cache-Control", "no-store"); return result;
    }
    @Override protected Response serveHttp(IHTTPSession request) {
        try {
            String path = request.getUri();
            if (request.getMethod() != Method.GET || path.contains("..") || path.contains("\\")) return newFixedLengthResponse(Response.Status.FORBIDDEN, MIME_PLAINTEXT, "Forbidden");
            String name = path.equals("/") ? "index.html" : path.substring(1);
            InputStream stream = assets.open(name);
            String mime = name.endsWith(".wasm") ? "application/wasm" : name.endsWith(".mjs") || name.endsWith(".js") ? "text/javascript" : getMimeTypeForFile(name);
            Response result = newChunkedResponse(Response.Status.OK, mime, stream);
            result.addHeader("X-Content-Type-Options", "nosniff");
            result.addHeader("Referrer-Policy", "no-referrer");
            result.addHeader("Cache-Control", "no-cache");
            return result;
        } catch (IOException missing) {
            return newFixedLengthResponse(Response.Status.NOT_FOUND, MIME_PLAINTEXT, "Not found");
        } catch (Exception error) {
            try { return json(Response.Status.BAD_REQUEST, new JSONObject().put("error", error.getMessage())); }
            catch (Exception ignored) { return newFixedLengthResponse(Response.Status.BAD_REQUEST, MIME_PLAINTEXT, "Request failed"); }
        }
    }
    @Override public void stop() { stopRoom(); super.stop(); }
}
