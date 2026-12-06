package com.fcjy.fcboard;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.EOFException;
import java.io.FileInputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/** Binds the Nearby TCP protocol to the existing receive confirmation, progress and history. */
final class QuickShareSocketTransfer {
    private static final int CHUNK = 64 * 1024;
    private static final byte[] SERVICE_HASH = {(byte) 0xfc, (byte) 0x9f, 0x5e};
    private final InetAddress address;
    private final QuickTransferStore store;
    private final Consumer<JSObject> events;
    private final byte[] endpoint;
    private final byte[] info;
    private final ExecutorService io = Executors.newFixedThreadPool(5);
    private final List<Socket> incoming = new ArrayList<>();
    private ServerSocket listener;
    private Socket outgoing;
    private Offer waiting;
    private boolean closed;

    QuickShareSocketTransfer(String address, String name, QuickTransferStore store, Consumer<JSObject> events) throws IOException {
        this.address = InetAddress.getByName(address);
        this.store = store;
        this.events = events;
        this.endpoint = Base64.getUrlEncoder().withoutPadding().encode(QuickShareKeys.random(3));
        this.info = QuickShareSession.endpointInfo(QuickTransferStore.name(name));
    }

    String instanceName() {
        byte[] advertisement = new byte[10];
        advertisement[0] = 0x23;
        System.arraycopy(endpoint, 0, advertisement, 1, endpoint.length);
        System.arraycopy(SERVICE_HASH, 0, advertisement, 5, SERVICE_HASH.length);
        return encode(advertisement);
    }

    String endpointInfo() {
        return encode(info);
    }

    static String peerId(String instance) throws IOException {
        byte[] data = Base64.getUrlDecoder().decode(instance);
        if (data.length < 8 || ((data[0] & 0xff) >> 5) != 1
                || !Arrays.equals(SERVICE_HASH, Arrays.copyOfRange(data, 5, 8))) {
            throw new IOException("Invalid Quick Share discovery message");
        }
        return encode(Arrays.copyOfRange(data, 1, 5));
    }

    static String peerName(byte[] attribute) throws IOException {
        String name = QuickShareSession.endpointName(Base64.getUrlDecoder().decode(
            new String(attribute, StandardCharsets.US_ASCII)));
        if (name.trim().isEmpty()) throw new IOException("Peer is not visible to everyone");
        return name;
    }

    private static String encode(byte[] data) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(data);
    }

    synchronized int listen() throws IOException {
        if (closed) throw new IOException("Quick Share stopped");
        if (listener == null) {
            ServerSocket socket = new ServerSocket();
            try {
                socket.bind(new InetSocketAddress(address, 0), 4);
            } catch (IOException failure) {
                socket.close();
                throw failure;
            }
            listener = socket;
            Thread thread = new Thread(() -> accept(socket), "FcboardQuickShareListen");
            thread.start();
        }
        return listener.getLocalPort();
    }

    private void accept(ServerSocket server) {
        while (!server.isClosed()) {
            Socket socket;
            try {
                socket = server.accept();
            } catch (IOException ended) {
                return;
            }
            synchronized (this) {
                if (listener != server || incoming.size() >= 4) {
                    close(socket);
                    continue;
                }
                incoming.add(socket);
                io.execute(() -> receive(socket));
            }
        }
    }

    synchronized boolean answer(String id, boolean accepted) {
        if (waiting == null || !waiting.id.equals(id)) return false;
        waiting.accepted = accepted;
        waiting.decision.countDown();
        waiting = null;
        return true;
    }

    private void receive(Socket socket) {
        String id = AndroidQuickShare.REQUEST + UUID.randomUUID();
        Map<Long, IncomingFile> files = new LinkedHashMap<>();
        List<QuickTransferStore.Item> committed = new ArrayList<>();
        boolean offered = false, accepted = false, success = false;
        long size = 0, offset = 0, lastUpdate = 0;
        try (Socket ignored = socket) {
            socket.setSoTimeout(8000);
            QuickShareSession session = new QuickShareSession(socket, null, null);
            session.verifyPair();
            QuickShareWire.Message introduction = session.readShare();
            if (introduction.number(1, 0) != QuickShareSession.INTRODUCTION) throw new IOException("Expected Quick Share files");
            QuickShareWire.Message batch = introduction.nested(2);
            List<byte[]> descriptors = batch.all(1);
            if (descriptors.isEmpty() || descriptors.size() > QuickTransferStore.MAX_FILES || !batch.all(2).isEmpty()
                    || !batch.all(4).isEmpty() || !batch.all(5).isEmpty() || !batch.all(7).isEmpty()) {
                session.share(QuickShareSession.RESPONSE, 3, new QuickShareWire.Builder().number(1, 4).data());
                return;
            }
            JSArray preview = new JSArray();
            for (byte[] wire : descriptors) {
                QuickShareWire.Message item = QuickShareWire.message(wire);
                IncomingFile file = new IncomingFile(item);
                long payload = item.number(3, -1);
                if (payload == -1 || file.size < 0 || file.size > QuickTransferStore.MAX_BYTES - size
                        || files.putIfAbsent(payload, file) != null) throw new IOException("Invalid Quick Share offer");
                size += file.size;
                preview.put(new JSObject().put("id", Long.toString(payload)).put("name", file.name)
                    .put("size", file.size).put("type", file.mime));
            }
            Offer offer = new Offer(id);
            synchronized (this) {
                if (listener != null && waiting == null) {
                    offered = true;
                    waiting = offer;
                }
            }
            if (offered) {
                events.accept(offerEvent(id, files.size(), size, session, preview));
                accepted = offer.decision.await(32, TimeUnit.SECONDS) && offer.accepted && !socket.isClosed();
                synchronized (this) {
                    if (waiting == offer) waiting = null;
                }
            }
            if (!accepted) {
                session.share(QuickShareSession.RESPONSE, 3, new QuickShareWire.Builder().number(1, 2).data());
                return;
            }
            for (IncomingFile file : files.values()) file.pending = store.new Pending(file.name, file.mime, file.size);
            session.share(QuickShareSession.RESPONSE, 3, new QuickShareWire.Builder().number(1, 1).data());
            int remaining = files.size();
            long lastId = 0, lastLength = 0;
            while (remaining > 0) {
                QuickShareSession.Payload payload = session.readPayload();
                if (payload.packet != 1 || payload.kind != QuickShareSession.FILE) throw new IOException("Quick Share sender interrupted");
                IncomingFile file = files.get(payload.id);
                if (file == null || file.last || payload.offset != file.offset || (payload.size >= 0 && payload.size != file.size)
                        || payload.bytes.length > file.size - file.offset || (payload.bytes.length == 0 && !payload.last)) {
                    throw new IOException("Invalid Quick Share file range");
                }
                if (payload.bytes.length != 0) file.pending.append(payload.bytes, payload.bytes.length);
                file.offset += payload.bytes.length;
                offset += payload.bytes.length;
                if (payload.last) {
                    if (file.offset != file.size) throw new IOException("Quick Share file is incomplete");
                    file.last = true;
                    remaining--;
                    lastId = payload.id;
                    lastLength = file.offset;
                }
                long now = System.nanoTime();
                if (now - lastUpdate >= 150_000_000 || remaining == 0) {
                    lastUpdate = now;
                    events.accept(emit("progress", id, files.size(), size, offset, file.name));
                }
            }
            for (IncomingFile file : files.values()) committed.add(file.pending.finish());
            success = true;
            for (QuickTransferStore.Item file : committed) {
                events.accept(new JSObject().put("kind", "received").put("id", id).put("file", file.info()));
            }
            try { session.acknowledge(lastId, lastLength); } catch (IOException ended) { /* Already committed. */ }
        } catch (Exception failure) {
            if (!success) for (QuickTransferStore.Item file : committed) {
                try { store.delete(file.id); } catch (IOException ignored) { }
            }
            if (accepted && !success) android.util.Log.d("FcboardQuickShare", "Quick Share receive ended", failure);
        } finally {
            for (IncomingFile file : files.values()) if (file.pending != null) file.pending.abort();
            synchronized (this) {
                incoming.remove(socket);
                if (waiting != null && waiting.id.equals(id)) waiting = null;
            }
            if (offered) events.accept(emit(success ? "done" : accepted ? "error" : "cancelled", id, files.size(), size, offset, ""));
        }
    }

    private static JSObject offerEvent(String id, int count, long size, QuickShareSession session, JSArray files) {
        String name = session.sender.trim().isEmpty() ? "Quick Share" : QuickTransferStore.name(session.sender);
        return emit("offer", id, count, size, 0, name).put("pin", session.pin()).put("files", files);
    }

    synchronized void send(String id, String host, int port, List<QuickTransferStore.Item> files,
                           Consumer<Exception> finish) throws IOException {
        if (closed || outgoing != null) throw new IOException("Quick Share transfer already active");
        Socket socket = new Socket();
        outgoing = socket;
        io.execute(() -> {
            Exception error = null;
            try (Socket ignored = socket) {
                send(socket, id, host, port, files);
            } catch (Exception failure) {
                error = failure;
            } finally {
                synchronized (this) {
                    if (outgoing == socket) outgoing = null;
                }
                finish.accept(error);
            }
        });
    }

    private void send(Socket socket, String id, String host, int port, List<QuickTransferStore.Item> files) throws Exception {
        socket.bind(new InetSocketAddress(address, 0));
        socket.connect(new InetSocketAddress(host, port), 8000);
        socket.setSoTimeout(8000);
        QuickShareSession session = new QuickShareSession(socket, endpoint, info);
        long size = files.stream().mapToLong(file -> file.size).sum();
        events.accept(emit("sending", id, files.size(), size, 0, "").put("pin", session.pin()));
        session.verifyPair();
        QuickShareWire.Builder batch = new QuickShareWire.Builder();
        Map<Long, QuickTransferStore.Item> payloads = new LinkedHashMap<>();
        for (QuickTransferStore.Item file : files) {
            long payload;
            do { payload = QuickShareSession.payloadId(); } while (payloads.containsKey(payload));
            payloads.put(payload, file);
            int type = file.type.startsWith("image/") ? 1 : file.type.startsWith("video/") ? 2 :
                file.type.startsWith("audio/") ? 4 : 5;
            batch.bytes(1, new QuickShareWire.Builder().text(1, file.name).number(2, type)
                .number(3, payload).number(4, file.size).text(5, file.type).number(6, payload).data());
        }
        session.share(QuickShareSession.INTRODUCTION, 2, batch.number(6, 1).data());
        QuickShareWire.Message result = session.readShare();
        if (result.number(1, 0) != QuickShareSession.RESPONSE || result.nested(3).number(1, 0) != 1) {
            throw new IOException("Quick Share recipient declined the transfer");
        }
        long total = 0, lastUpdate = 0, lastId = 0;
        byte[] buffer = new byte[CHUNK];
        for (Map.Entry<Long, QuickTransferStore.Item> item : payloads.entrySet()) {
            QuickTransferStore.Item file = item.getValue();
            lastId = item.getKey();
            long offset = 0;
            try (FileInputStream input = new FileInputStream(file.content)) {
                while (offset < file.size) {
                    int count = input.read(buffer, 0, (int) Math.min(buffer.length, file.size - offset));
                    if (count < 0) throw new EOFException("Quick Share source is incomplete");
                    session.chunk(lastId, QuickShareSession.FILE, file.size, file.name, offset, Arrays.copyOf(buffer, count), false);
                    offset += count;
                    total += count;
                    long now = System.nanoTime();
                    if (now - lastUpdate >= 150_000_000 || total == size) {
                        lastUpdate = now;
                        events.accept(emit("sending", id, files.size(), size, total, file.name));
                    }
                }
            }
            session.chunk(lastId, QuickShareSession.FILE, file.size, file.name, offset, new byte[0], true);
        }
        session.waitForAck(socket, lastId);
    }

    synchronized void stopListening() {
        close(listener);
        listener = null;
        for (Socket socket : incoming) close(socket);
        if (waiting != null) {
            waiting.decision.countDown();
            waiting = null;
        }
    }

    synchronized void close() {
        closed = true;
        stopListening();
        close(outgoing);
        io.shutdown();
    }

    private static void close(AutoCloseable resource) {
        if (resource != null) try { resource.close(); } catch (Exception ignored) { }
    }

    private static JSObject emit(String kind, String id, int count, long size, long offset, String name) {
        return new JSObject().put("kind", kind).put("id", id).put("count", count).put("size", size).put("offset", offset).put("name", name);
    }

    private static final class Offer {
        final String id;
        final CountDownLatch decision = new CountDownLatch(1);
        boolean accepted;
        Offer(String id) { this.id = id; }
    }

    private static final class IncomingFile {
        final String name, mime;
        final long size;
        QuickTransferStore.Pending pending;
        long offset;
        boolean last;
        IncomingFile(QuickShareWire.Message file) {
            name = QuickTransferStore.name(file.text(1));
            mime = QuickTransferStore.type(file.text(5));
            size = file.number(4, -1);
        }
    }
}
