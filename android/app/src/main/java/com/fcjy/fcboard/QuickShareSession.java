package com.fcjy.fcboard;

import static com.fcjy.fcboard.QuickShareWire.message;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/** Google Nearby offline frames and the sharing-layer messages carried in byte payloads. */
final class QuickShareSession {
    static final int BYTES = 1, FILE = 2;
    static final int INTRODUCTION = 1, RESPONSE = 2, CANCEL = 6;
    private static final int CONNECTION_REQUEST = 1, CONNECTION_RESPONSE = 2, PAYLOAD = 3;
    private static final int BANDWIDTH_UPGRADE = 4, KEEP_ALIVE = 5, DISCONNECT = 6;
    private static final int MAX_CONTROL = 1024 * 1024;
    private final QuickShareWire wire;
    private final QuickShareKeys keys;
    final String sender;

    QuickShareSession(Socket socket, byte[] endpoint, byte[] name) throws Exception {
        wire = new QuickShareWire(socket);
        boolean incoming = endpoint == null;
        if (incoming) {
            QuickShareWire.Message offer = versioned(wire.read());
            if (offer.number(1, 0) != CONNECTION_REQUEST) throw new IOException("Expected Nearby connection request");
            sender = endpointName(offer.nested(2).bytes(6));
            keys = QuickShareKeys.server(wire);
        } else {
            sender = "";
            wire.write(frame(CONNECTION_REQUEST, 2, new QuickShareWire.Builder()
                .text(1, new String(endpoint, StandardCharsets.US_ASCII))
                .text(2, new String(name, StandardCharsets.ISO_8859_1)).number(5, 5).bytes(6, name).data()));
            keys = QuickShareKeys.client(wire);
        }
        wire.write(frame(CONNECTION_RESPONSE, 3, new QuickShareWire.Builder().number(1, 0)
            .number(3, 1).bytes(4, new QuickShareWire.Builder().number(1, 1).data()).number(7, 0).data()));
        QuickShareWire.Message response = versioned(wire.read());
        if (response.number(1, 0) != CONNECTION_RESPONSE || response.nested(3).number(3, 1) != 1) {
            throw new IOException("Nearby connection rejected");
        }
        socket.setSoTimeout(45000);
    }

    String pin() {
        return keys.pin;
    }

    void verifyPair() throws Exception {
        share(3, 4, new QuickShareWire.Builder().bytes(1, QuickShareKeys.random(72))
            .bytes(2, QuickShareKeys.random(6)).data());
        if (readShare().number(1, 0) != 3) throw new IOException("Expected Nearby paired-key frame");
        // Devices outside the user's contacts authenticate using the PIN shown on both screens.
        share(4, 5, new QuickShareWire.Builder().number(1, 3).data());
        QuickShareWire.Message result = readShare();
        if (result.number(1, 0) != 4 || result.nested(5).number(1, 0) == 2) {
            throw new IOException("Nearby peer could not verify the connection");
        }
    }

    void share(int kind, int field, byte[] bytes) throws Exception {
        byte[] data = frame(kind, field, bytes);
        long id = payloadId();
        chunk(id, BYTES, data.length, "", 0, data, false);
        chunk(id, BYTES, data.length, "", data.length, new byte[0], true);
    }

    QuickShareWire.Message readShare() throws Exception {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        long id = 0;
        int expected = -1;
        while (true) {
            Payload payload = readPayload();
            if (payload.kind != BYTES || payload.packet != 1) throw new IOException("Expected Nearby control payload");
            if (expected == -1) {
                if (payload.size < 1 || payload.size > MAX_CONTROL) throw new IOException("Invalid Nearby control length");
                expected = (int) payload.size;
                id = payload.id;
            }
            if (id != payload.id || payload.offset != buffer.size() || payload.bytes.length > expected - buffer.size()) {
                throw new IOException("Invalid Nearby control payload offset");
            }
            buffer.write(payload.bytes);
            if (payload.last) {
                if (buffer.size() != expected) throw new IOException("Incomplete Nearby control payload");
                return versioned(buffer.toByteArray());
            }
        }
    }

    Payload readPayload() throws Exception {
        while (true) {
            QuickShareWire.Message v1;
            byte[] packet = wire.read();
            try {
                v1 = versioned(keys.decrypt(packet));
            } catch (IOException rejected) {
                // Some peers keep sending plaintext keep-alive while waiting for confirmation.
                // Only its acknowledgement is allowed outside the authenticated channel.
                QuickShareWire.Message plain = versioned(packet);
                if (plain.number(1, 0) != KEEP_ALIVE) throw rejected;
                keepAlive(plain);
                continue;
            }
            long kind = v1.number(1, 0);
            if (kind == PAYLOAD) return new Payload(v1.nested(4));
            if (kind == KEEP_ALIVE) keepAlive(v1);
            if (kind == DISCONNECT) throw new EOFException("Nearby peer disconnected");
            if (kind == BANDWIDTH_UPGRADE) {
                QuickShareWire.Message offer = v1.nested(5);
                if (offer.number(1, 0) == 1 || offer.number(1, 0) == 7) {
                    send(BANDWIDTH_UPGRADE, 5, new QuickShareWire.Builder().number(1, 5)
                        .bytes(2, offer.bytes(2)).data());
                }
            }
        }
    }

    private void keepAlive(QuickShareWire.Message frame) throws Exception {
        QuickShareWire.Message request = frame.nested(6);
        if (request.number(1, 0) == 0) send(KEEP_ALIVE, 6, new QuickShareWire.Builder()
            .number(1, 1).number(2, request.number(2, 0)).data());
    }

    void chunk(long id, int kind, long size, String name, long offset, byte[] bytes, boolean last) throws Exception {
        QuickShareWire.Builder header = new QuickShareWire.Builder().number(1, id).number(2, kind).number(3, size);
        if (kind == FILE) header.text(5, name);
        send(PAYLOAD, 4, new QuickShareWire.Builder().number(1, 1).bytes(2, header.data())
            .bytes(3, new QuickShareWire.Builder().number(1, last ? 1 : 0).number(2, offset).bytes(3, bytes).data()).data());
    }

    void acknowledge(long id, long offset) throws Exception {
        send(PAYLOAD, 4, new QuickShareWire.Builder().number(1, 2)
            .bytes(2, new QuickShareWire.Builder().number(1, id).number(2, FILE).data())
            .bytes(4, new QuickShareWire.Builder().number(1, 3).number(2, offset).data()).data());
    }

    void waitForAck(Socket socket, long id) throws Exception {
        socket.setSoTimeout(4000);
        try {
            while (true) {
                Payload incoming = readPayload();
                if (incoming.packet == 2 && (incoming.event == 1 || incoming.event == 2)) {
                    throw new IOException("Nearby recipient cancelled the file");
                }
                if (incoming.id == id && (incoming.packet == 3 || (incoming.packet == 2 && incoming.event == 3))) return;
            }
        } catch (EOFException | SocketTimeoutException ended) {
            // safe_to_disconnect_version 0 permits peers to close without an acknowledgement.
        }
    }

    private void send(int kind, int field, byte[] body) throws Exception {
        wire.write(keys.encrypt(frame(kind, field, body)));
    }

    private static byte[] frame(int kind, int field, byte[] body) throws IOException {
        return new QuickShareWire.Builder().number(1, 1).bytes(2,
            new QuickShareWire.Builder().number(1, kind).bytes(field, body).data()).data();
    }

    private static QuickShareWire.Message versioned(byte[] bytes) throws IOException {
        QuickShareWire.Message frame = message(bytes);
        if (frame.number(1, 0) != 1 || frame.bytes(2).length == 0) throw new IOException("Unsupported Nearby frame");
        return frame.nested(2);
    }

    static long payloadId() {
        long id = ByteBuffer.wrap(QuickShareKeys.random(8)).getLong() & Long.MAX_VALUE;
        return id == 0 ? 1 : id;
    }

    static byte[] endpointInfo(String device) {
        byte[] name = device.getBytes(StandardCharsets.UTF_8);
        byte[] info = Arrays.copyOf(QuickShareKeys.random(18), 18 + name.length);
        info[0] = 4;
        info[17] = (byte) name.length;
        System.arraycopy(name, 0, info, 18, name.length);
        return info;
    }

    static String endpointName(byte[] info) {
        if (info.length >= 18 && (info[0] & 0x10) == 0 && (info[17] & 0xff) <= info.length - 18) {
            return new String(info, 18, info[17] & 0xff, StandardCharsets.UTF_8);
        }
        return "";
    }

    static final class Payload {
        final long id, kind, size, offset, packet, event;
        final byte[] bytes;
        final boolean last;

        Payload(QuickShareWire.Message payload) throws IOException {
            QuickShareWire.Message header = payload.nested(2);
            QuickShareWire.Message chunk = payload.nested(3);
            id = header.number(1, -1);
            kind = header.number(2, 0);
            size = header.number(3, -1);
            packet = payload.number(1, 0);
            offset = chunk.number(2, -1);
            last = (chunk.number(1, 0) & 1) != 0;
            bytes = chunk.bytes(3);
            event = payload.nested(4).number(1, 0);
        }
    }
}
