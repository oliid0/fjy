package com.fcjy.fcboard;

import android.content.res.AssetManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import fi.iki.elonen.NanoHTTPD;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONObject;

/** An expiring, private-address QR link. HTTP bodies stream after on-board consent. */
final class LanFileTransfer extends NanoHTTPD {
    static final String REQUEST = "qr-request:";
    private final String address;
    private final String root = "/" + UUID.randomUUID() + "/";
    private final AssetManager assets;
    private final QuickTransferStore store;
    private final Consumer<JSObject> events;
    private final List<QuickTransferStore.Item> outgoing;
    private final boolean receive;
    private boolean closed;
    private Batch batch;

    private static final class Batch {
        final String id = REQUEST + UUID.randomUUID();
        final List<JSONObject> files;
        final long size;
        long expires = System.nanoTime() + TimeUnit.SECONDS.toNanos(90);
        final List<QuickTransferStore.Pending> pending = new ArrayList<>();
        Boolean accepted;
        boolean writing;
        long offset;

        Batch(List<JSONObject> files, long size) {
            this.files = files;
            this.size = size;
        }

        void abort() {
            for (QuickTransferStore.Pending file : pending) file.abort();
            pending.clear();
        }
    }

    LanFileTransfer(String address, AssetManager assets, QuickTransferStore store, boolean receive,
                    List<QuickTransferStore.Item> outgoing, Consumer<JSObject> events) {
        super(address, 0);
        this.address = address;
        this.assets = assets;
        this.store = store;
        this.receive = receive;
        this.outgoing = outgoing;
        this.events = events;
    }

    String url() {
        return "http://" + address + ":" + getListeningPort() + root;
    }

    synchronized boolean answer(String request, boolean accept) {
        Batch current = active(request);
        if (current == null || current.accepted != null) return false;
        current.accepted = accept;
        current.expires = System.nanoTime() + TimeUnit.SECONDS.toNanos(90);
        if (!accept) events.accept(event("cancelled", current));
        return true;
    }

    synchronized void close() {
        if (closed) return;
        closed = true;
        if (batch != null) {
            batch.abort();
            if (batch.accepted == null || batch.accepted) events.accept(event("cancelled", batch));
            batch = null;
        }
        stop();
    }

    private synchronized Batch active(String request) {
        if (batch != null && !batch.writing && System.nanoTime() > batch.expires) {
            batch.abort();
            if (batch.accepted == null || batch.accepted) events.accept(event("cancelled", batch));
            batch = null;
        }
        return batch != null && batch.id.equals(request) ? batch : null;
    }

    @Override public Response serve(IHTTPSession session) {
        String path = session.getUri();
        if (!path.startsWith(root)) return response(Response.Status.NOT_FOUND, "Not found");
        try {
            String route = path.substring(root.length());
            Response result;
            if (session.getMethod() == Method.GET &&
                    (route.isEmpty() || route.equals("page.js") || route.equals("pageLanguage.js"))) {
                String source = route.isEmpty() ? "transfer/index.html" :
                    route.equals("page.js") ? "transfer/page.js" : route;
                result = newChunkedResponse(Response.Status.OK,
                    route.isEmpty() ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8",
                    assets.open(source));
            } else if (session.getMethod() == Method.GET && route.equals("files")) {
                JSArray files = new JSArray();
                for (QuickTransferStore.Item file : outgoing) files.put(new JSObject().put("name", file.name).put("size", file.size));
                result = json(new JSObject().put("receive", receive).put("files", files));
            } else if (!receive && session.getMethod() == Method.GET && route.matches("download/[0-9]{1,2}")) {
                int index = Integer.parseInt(route.substring(9));
                if (index >= outgoing.size()) return response(Response.Status.NOT_FOUND, "File not found");
                QuickTransferStore.Item file = outgoing.get(index);
                result = newFixedLengthResponse(Response.Status.OK, "application/octet-stream",
                    new FileInputStream(file.content), file.size);
                result.addHeader("Content-Disposition", "attachment; filename*=UTF-8''" +
                    URLEncoder.encode(file.name, "UTF-8").replace("+", "%20"));
            } else if (receive && session.getMethod() == Method.POST && route.equals("offer")) {
                result = json(offer(session));
            } else if (receive && session.getMethod() == Method.GET && route.startsWith("status/")) {
                synchronized (this) {
                    Batch current = active(route.substring(7));
                    result = json(new JSObject().put("status", current == null || Boolean.FALSE.equals(current.accepted)
                        ? "cancelled" : Boolean.TRUE.equals(current.accepted) ? "accepted" : "waiting"));
                }
            } else if (receive && session.getMethod() == Method.PUT && route.matches("upload/qr-request:[a-f0-9-]+/[0-9]{1,2}")) {
                String[] parts = route.split("/");
                upload(session, parts[1], Integer.parseInt(parts[2]));
                result = json(new JSObject());
            } else {
                return response(Response.Status.NOT_FOUND, "Not found");
            }
            secureHeaders(result);
            return result;
        } catch (Exception failure) {
            return response(Response.Status.BAD_REQUEST, "Transfer could not complete");
        }
    }

    private synchronized JSObject offer(IHTTPSession session) throws Exception {
        active("");
        if (closed || batch != null && !Boolean.FALSE.equals(batch.accepted)) throw new IOException("File offer pending");
        long length = length(session, 24000);
        byte[] body = new byte[(int) length];
        new java.io.DataInputStream(session.getInputStream()).readFully(body);
        JSONArray raw = new JSONArray(new String(body, StandardCharsets.UTF_8));
        if (raw.length() < 1 || raw.length() > QuickTransferStore.MAX_FILES) throw new IOException("Invalid file count");
        List<JSONObject> metadata = new ArrayList<>();
        JSArray display = new JSArray();
        long total = 0;
        for (int index = 0; index < raw.length(); index++) {
            JSONObject file = raw.getJSONObject(index);
            long size = file.getLong("size");
            if (size < 0 || size > QuickTransferStore.MAX_BYTES - total) throw new IOException("Invalid transfer size");
            total += size;
            JSObject item = new JSObject().put("name", QuickTransferStore.name(file.getString("name")))
                .put("type", QuickTransferStore.type(file.optString("type"))).put("size", size);
            metadata.add(item);
            display.put(item);
        }
        batch = new Batch(metadata, total);
        events.accept(event("offer", batch).put("files", display).put("name", session.getRemoteIpAddress()));
        return new JSObject().put("id", batch.id);
    }

    private void upload(IHTTPSession session, String request, int index) throws Exception {
        Batch current;
        JSONObject metadata;
        synchronized (this) {
            current = active(request);
            if (closed || current == null || !Boolean.TRUE.equals(current.accepted) || current.writing
                    || index != current.pending.size() || index >= current.files.size()) throw new IOException("Invalid upload request");
            metadata = current.files.get(index);
            if (length(session, QuickTransferStore.MAX_BYTES) != metadata.getLong("size")) throw new IOException("Size differs from offer");
            current.writing = true;
        }
        QuickTransferStore.Pending file = null;
        List<QuickTransferStore.Item> committed = new ArrayList<>();
        try {
            file = store.new Pending(metadata.getString("name"), metadata.getString("type"), metadata.getLong("size"));
            InputStream input = session.getInputStream();
            byte[] buffer = new byte[65536];
            long remaining = metadata.getLong("size");
            long last = 0;
            while (remaining > 0) {
                int count = input.read(buffer, 0, (int) Math.min(remaining, buffer.length));
                if (count < 0) throw new IOException("Incomplete upload");
                file.append(buffer, count);
                remaining -= count;
                synchronized (this) {
                    if (closed || batch != current) throw new IOException("Transfer closed");
                    current.offset += count;
                    long now = System.nanoTime();
                    if (now - last >= 150_000_000) {
                        events.accept(event("progress", current));
                        last = now;
                    }
                }
            }
            synchronized (this) {
                if (closed || batch != current) throw new IOException("Transfer closed");
                current.pending.add(file);
                current.writing = false;
                current.expires = System.nanoTime() + TimeUnit.SECONDS.toNanos(90);
                file = null;
                if (current.pending.size() == current.files.size()) {
                    for (QuickTransferStore.Pending pending : current.pending) committed.add(pending.finish());
                    for (QuickTransferStore.Item completed : committed) events.accept(event("received", current).put("file", completed.info()));
                    events.accept(event("done", current));
                    current.abort();
                    batch = null;
                }
            }
        } catch (Exception failure) {
            for (QuickTransferStore.Item saved : committed) try { store.delete(saved.id); } catch (IOException ignored) { }
            synchronized (this) {
                current.abort();
                if (batch == current) {
                    events.accept(event("error", current));
                    batch = null;
                }
            }
            throw failure;
        } finally {
            if (file != null) file.abort();
        }
    }

    private static long length(IHTTPSession request, long maximum) throws IOException {
        String header = request.getHeaders().get("content-length");
        if (header == null || !header.matches("[0-9]{1,10}")) throw new IOException("Missing transfer size");
        long size = Long.parseLong(header);
        if (size > maximum) throw new IOException("Transfer exceeds its limit");
        return size;
    }

    private static JSObject event(String kind, Batch batch) {
        return new JSObject().put("kind", kind).put("id", batch.id).put("count", batch.files.size())
            .put("size", batch.size).put("offset", batch.offset);
    }
    private static Response json(JSObject value) {
        return newFixedLengthResponse(Response.Status.OK, "application/json; charset=utf-8", value.toString());
    }
    private static Response response(Response.Status status, String text) {
        Response response = newFixedLengthResponse(status, "text/plain; charset=utf-8", text);
        secureHeaders(response);
        return response;
    }
    private static void secureHeaders(Response response) {
        response.addHeader("Connection", "close");
        response.addHeader("Cache-Control", "no-store");
        response.addHeader("Referrer-Policy", "no-referrer");
        response.addHeader("X-Content-Type-Options", "nosniff");
        response.addHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    }
}
