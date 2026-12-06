package com.fcjy.fcboard;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.FileInputStream;
import java.io.IOException;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.function.LongConsumer;
import javax.crypto.Cipher;

/** Encrypted LAN DFile batches; offsets and filenames stay bound to the accepted offer. */
final class HuaweiDFile {
    private static final int HEADER = 1, HEADER_ACK = 2, RETRY = 3, DATA = 4, DATA_ACK = 5;
    private static final int DONE = 6, DONE_ACK = 7, SETTINGS = 8, RESET = 9, HEARTBEAT = 11;
    private static final int TRANSACTION = 1, MAX_DATA = 1422, MAX_FRAME = 14720;
    private static final byte[] AAD = new byte[64];
    static { Arrays.fill(AAD, (byte) 'A'); }

    private final Socket socket;
    private final DataInputStream input;
    private final byte[] key;

    HuaweiDFile(Socket socket, byte[] key) throws IOException {
        if (key.length != 32) throw new IOException("Invalid Huawei file key");
        this.socket = socket;
        this.key = Arrays.copyOf(key, 16);
        input = new DataInputStream(socket.getInputStream());
    }

    private static final class Frame {
        final int kind, flags, session, transaction;
        final byte[] data;

        Frame(int kind, int flags, int session, int transaction, byte[] data) {
            this.kind = kind;
            this.flags = flags;
            this.session = session;
            this.transaction = transaction;
            this.data = data;
        }

        byte[] encode() {
            return ByteBuffer.allocate(8 + data.length).put((byte) kind).put((byte) flags)
                .putShort((short) session).putShort((short) transaction).putShort((short) data.length)
                .put(data).array();
        }
    }

    private Frame read() throws IOException {
        int kind = input.readUnsignedByte(), flags = input.readUnsignedByte();
        int session = input.readUnsignedShort(), transaction = input.readUnsignedShort();
        int length = input.readUnsignedShort();
        if (kind < 1 || kind > 14 || length > MAX_FRAME) throw new IOException("Invalid DFile frame");
        return new Frame(kind, flags, session, transaction, HuaweiShareWire.readBytes(input, length));
    }

    private void write(Frame frame) throws IOException {
        if (frame.data.length > MAX_FRAME) throw new IOException("DFile frame too long");
        socket.getOutputStream().write(frame.encode());
    }

    private void settings() throws IOException {
        byte[] values = ByteBuffer.allocate(100).putShort((short) 1472).putShort((short) 2)
            .putInt(1).putInt(0).putInt(0).putInt(1472).putInt(0x100).array();
        values[91] = 1;
        values[99] = 1;
        write(new Frame(SETTINGS, 0, 0, 0, values));
    }

    private void readSettings() throws IOException {
        Frame frame = read();
        ByteBuffer data = ByteBuffer.wrap(frame.data);
        if (frame.kind != SETTINGS || data.capacity() < 100 || data.getShort(2) != 2
                || (data.getInt(20) & 0x100) == 0 || data.get(91) != 1 || (data.getInt(96) & 1) == 0) {
            throw new IOException("Unsupported encrypted DFile settings");
        }
    }

    private byte[] encrypt(byte[] plain) throws Exception {
        byte[] nonce = HuaweiShareWire.random(12);
        return HuaweiShareWire.join(HuaweiShareWire.aes(Cipher.ENCRYPT_MODE, key, nonce, plain, AAD), nonce);
    }

    private byte[] decrypt(byte[] encrypted) throws Exception {
        if (encrypted.length < 28) throw new IOException("Truncated encrypted DFile data");
        int nonce = encrypted.length - 12;
        return HuaweiShareWire.aes(Cipher.DECRYPT_MODE, key, Arrays.copyOfRange(encrypted, nonce, encrypted.length),
            Arrays.copyOf(encrypted, nonce), AAD);
    }

    private void control(int kind, int transaction, byte[] data) throws Exception {
        byte[] inner = new Frame(kind, 0, 0, transaction, data).encode();
        byte[] value = ByteBuffer.allocate(8 + inner.length).putLong(System.nanoTime() / 1000).put(inner).array();
        write(new Frame(kind, 0, 0, transaction, encrypt(value)));
    }

    private byte[] readControl(Frame frame) throws Exception {
        if (frame.flags != 0 || frame.session != 0) throw new IOException("Invalid DFile control header");
        byte[] data = decrypt(frame.data);
        if (data.length < 16) throw new IOException("Truncated authenticated DFile header");
        ByteBuffer header = ByteBuffer.wrap(data, 8, 8);
        if ((header.get() & 255) != frame.kind || (header.get() & 255) != frame.flags
                || (header.getShort() & 65535) != frame.session || (header.getShort() & 65535) != frame.transaction
                || (header.getShort() & 65535) != data.length - 16) throw new IOException("DFile authenticated header mismatch");
        return HuaweiShareWire.slice(data, 16);
    }

    private void writeData(int file, int sequence, int flags, byte[] bytes, int count) throws Exception {
        byte[] outer = ByteBuffer.allocate(6).putShort((short) file).putInt(sequence).array();
        byte[] inner = ByteBuffer.allocate(8 + count).put(outer).putShort((short) TRANSACTION)
            .put(bytes, 0, count).array();
        write(new Frame(DATA, flags, 0, TRANSACTION, HuaweiShareWire.join(outer, encrypt(inner))));
    }

    private byte[] readData(Frame frame, int sequence, int file) throws Exception {
        if (frame.session != 0 || frame.data.length < 42) throw new IOException("Invalid DFile data frame");
        ByteBuffer header = ByteBuffer.wrap(frame.data);
        if ((header.getShort() & 65535) != file || header.getInt() != sequence) throw new IOException("Unexpected DFile sequence");
        byte[] data = decrypt(HuaweiShareWire.slice(frame.data, 6));
        if (data.length <= 8) throw new IOException("Empty DFile data");
        ByteBuffer inner = ByteBuffer.wrap(data);
        if ((inner.getShort() & 65535) != file || inner.getInt() != sequence || (inner.getShort() & 65535) != frame.transaction) {
            throw new IOException("Invalid authenticated DFile data");
        }
        return HuaweiShareWire.slice(data, 8);
    }

    void negotiate(boolean initiator) throws IOException {
        if (initiator) settings();
        readSettings();
        if (!initiator) settings();
    }

    void send(List<QuickTransferStore.Item> files, LongConsumer progress) throws Exception {
        socket.setSoTimeout(60000);
        ArrayBlockingQueue<Object> controls = new ArrayBlockingQueue<>(QuickTransferStore.MAX_FILES * 3);
        Thread reader = new Thread(() -> {
            try {
                while (!socket.isClosed()) {
                    Frame frame = read();
                    if (frame.kind == HEARTBEAT) continue;
                    if (frame.transaction != TRANSACTION || frame.kind < HEADER_ACK || frame.kind > RESET) {
                        throw new IOException("Unexpected DFile response");
                    }
                    byte[] body = readControl(frame);
                    if (frame.kind == RESET) throw new IOException("Huawei receiver reset the transfer");
                    if (frame.kind != DATA_ACK && !controls.offer(new Frame(frame.kind, 0, 0, frame.transaction, body))) {
                        throw new IOException("Too many DFile responses");
                    }
                }
            } catch (Exception failure) {
                controls.clear();
                controls.offer(failure);
                try { socket.close(); } catch (IOException ignored) { }
            }
        }, "FcboardHuaweiDFileControl");
        reader.start();

        ByteArrayOutputStream header = new ByteArrayOutputStream(1400);
        header.write(ByteBuffer.allocate(2).putShort((short) files.size()).array());
        for (int index = 0; index < files.size(); index++) {
            QuickTransferStore.Item file = files.get(index);
            byte[] name = HuaweiShareWire.ascii(file.name);
            byte[] record = ByteBuffer.allocate(12 + name.length).putShort((short) (index + 1))
                .putLong(file.size).putShort((short) name.length).put(name).array();
            if (header.size() + record.length > 1400) {
                control(HEADER, TRANSACTION, header.toByteArray());
                header.reset();
                header.write(ByteBuffer.allocate(2).putShort((short) files.size()).array());
            }
            header.write(record);
        }
        control(HEADER, TRANSACTION, header.toByteArray());
        Set<Integer> sent = new HashSet<>(), complete = new HashSet<>();
        long total = 0, lastUpdate = 0;
        byte[] buffer = new byte[MAX_DATA];
        while (complete.size() < files.size()) {
            Object response = controls.poll(60, TimeUnit.SECONDS);
            if (response instanceof Exception) throw (Exception) response;
            if (!(response instanceof Frame)) throw new IOException("DFile connection timed out");
            Frame next = (Frame) response;
            Set<Integer> ids = ids(next.data, files.size());
            if (next.kind == DONE) {
                if (!sent.containsAll(ids)) throw new IOException("Premature DFile completion");
                complete.addAll(ids);
                continue;
            }
            if (next.kind != HEADER_ACK && next.kind != RETRY) throw new IOException("Unexpected DFile acknowledgement");
            for (int id : ids) {
                if (!sent.add(id)) continue;
                QuickTransferStore.Item file = files.get(id - 1);
                try (DataInputStream content = new DataInputStream(new FileInputStream(file.content))) {
                    long offset = 0;
                    int sequence = 0;
                    while (offset < file.size) {
                        int count = (int) Math.min(MAX_DATA, file.size - offset);
                        content.readFully(buffer, 0, count);
                        int flags = offset + count == file.size ? 3 : sequence == 0 ? 0 : 1;
                        writeData(id, sequence++, flags, buffer, count);
                        offset += count;
                        total += count;
                        long now = System.nanoTime();
                        if (now - lastUpdate >= 150_000_000) {
                            lastUpdate = now;
                            progress.accept(total);
                        }
                    }
                }
            }
        }
        control(DONE_ACK, TRANSACTION, new byte[0]);
        progress.accept(total);
    }

    void receive(QuickTransferStore store, int count, long expected, LongConsumer progress,
                 List<QuickTransferStore.Item> committed) throws Exception {
        socket.setSoTimeout(90000);
        Map<Integer, FileState> files = new LinkedHashMap<>();
        Set<String> names = new HashSet<>();
        int transaction = -1;
        int complete = 0;
        long listed = 0, received = 0, lastUpdate = 0;
        try {
            while (complete != count || files.size() != count) {
                Frame frame = read();
                if (frame.kind == HEARTBEAT) continue;
                if (frame.kind == HEADER) {
                    if (transaction != -1 && transaction != frame.transaction) throw new IOException("DFile transaction changed");
                    transaction = frame.transaction;
                    ByteBuffer header = ByteBuffer.wrap(readControl(frame));
                    if (header.remaining() < 14 || (header.getShort() & 65535) != count) throw new IOException("DFile offer count changed");
                    Set<Integer> acknowledged = new java.util.LinkedHashSet<>();
                    while (header.hasRemaining()) {
                        if (header.remaining() < 12) throw new IOException("Truncated DFile metadata");
                        int id = header.getShort() & 65535;
                        long size = header.getLong();
                        String name = QuickTransferStore.name(HuaweiShareWire.text(HuaweiShareWire.take(header, header.getShort() & 65535)));
                        if (id < 1 || id > count || size < 0 || !acknowledged.add(id)) {
                            throw new IOException("Invalid DFile descriptor");
                        }
                        FileState existing = files.get(id);
                        if (existing != null) {
                            if (!existing.pending.name.equals(name) || existing.size != size) {
                                throw new IOException("DFile descriptor changed");
                            }
                            continue;
                        }
                        if (!names.add(name) || size > expected - listed) throw new IOException("Invalid DFile descriptor");
                        files.put(id, new FileState(store.new Pending(name, "", size), size));
                        listed += size;
                        if (size == 0) complete++;
                    }
                    if (files.size() == count && listed != expected) throw new IOException("DFile offer size changed");
                    ByteBuffer reply = ByteBuffer.allocate(2 * acknowledged.size());
                    for (int id : acknowledged) reply.putShort((short) id);
                    control(HEADER_ACK, transaction, reply.array());
                } else if (frame.kind == DATA && transaction == frame.transaction && frame.data.length >= 2) {
                    int id = ByteBuffer.wrap(frame.data).getShort() & 65535;
                    FileState file = files.get(id);
                    if (file == null || file.offset >= file.size) throw new IOException("Unexpected DFile data");
                    byte[] bytes = readData(frame, file.sequence, id);
                    if (bytes.length > file.size - file.offset || bytes.length > MAX_DATA) throw new IOException("DFile data exceeded offer");
                    boolean finalChunk = file.offset + bytes.length == file.size;
                    if (frame.flags != (finalChunk ? 3 : file.sequence == 0 ? 0 : 1)) throw new IOException("Unexpected DFile block flags");
                    file.pending.append(bytes, bytes.length);
                    file.offset += bytes.length;
                    file.sequence++;
                    received += bytes.length;
                    if (finalChunk) complete++;
                    long now = System.nanoTime();
                    if (now - lastUpdate >= 150_000_000) {
                        lastUpdate = now;
                        progress.accept(received);
                    }
                } else {
                    throw new IOException("Unexpected DFile receive stage");
                }
            }
            if (received != expected || transaction == -1) throw new IOException("Incomplete DFile transfer");
            for (FileState file : files.values()) committed.add(file.pending.finish());
            ByteBuffer done = ByteBuffer.allocate(2 * files.size());
            for (int id : files.keySet()) done.putShort((short) id);
            control(DONE, transaction, done.array());
            Frame ack = read();
            while (ack.kind == HEARTBEAT) ack = read();
            if (ack.kind != DONE_ACK || ack.transaction != transaction || readControl(ack).length != 0) {
                throw new IOException("Invalid DFile completion acknowledgement");
            }
            progress.accept(received);
        } finally {
            for (FileState file : files.values()) file.pending.abort();
        }
    }

    private static Set<Integer> ids(byte[] data, int count) throws IOException {
        if (data.length == 0 || data.length % 2 != 0) throw new IOException("Invalid DFile file list");
        Set<Integer> ids = new java.util.LinkedHashSet<>();
        ByteBuffer buffer = ByteBuffer.wrap(data);
        while (buffer.hasRemaining()) {
            int id = buffer.getShort() & 65535;
            if (id < 1 || id > count || !ids.add(id)) throw new IOException("Unexpected DFile file ID");
        }
        return ids;
    }

    private static final class FileState {
        final QuickTransferStore.Pending pending;
        final long size;
        long offset;
        int sequence;

        FileState(QuickTransferStore.Pending pending, long size) {
            this.pending = pending;
            this.size = size;
        }
    }
}
