package com.fcjy.fcboard;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/** A short PCM backlog keeps the microphone thread independent of the WebView. */
final class RecordingPcmQueue {
    static final int PACKET_BYTES = 16000;
    static final int MAX_BYTES = 96000;
    private final ArrayDeque<byte[]> chunks = new ArrayDeque<>();
    private int bytes;
    private boolean awaitingReply;
    private boolean closed;

    synchronized boolean offer(byte[] chunk) {
        if (closed) return false;
        if (chunk.length == 0 || chunk.length > PACKET_BYTES)
            throw new IllegalArgumentException("Invalid PCM block size");
        while (bytes + chunk.length > MAX_BYTES) bytes -= chunks.removeFirst().length;
        chunks.addLast(chunk);
        bytes += chunk.length;
        if (awaitingReply) return false;
        awaitingReply = true;
        return true;
    }

    synchronized byte[] next() {
        if (chunks.isEmpty()) {
            awaitingReply = false;
            return null;
        }
        return takePacket();
    }

    synchronized List<byte[]> close(boolean flush) {
        closed = true;
        List<byte[]> packets = new ArrayList<>();
        if (flush) while (!chunks.isEmpty()) packets.add(takePacket());
        chunks.clear();
        bytes = 0;
        return packets;
    }

    private byte[] takePacket() {
        int length = 0;
        int count = 0;
        for (byte[] chunk : chunks) {
            if (length + chunk.length > PACKET_BYTES) break;
            length += chunk.length;
            count++;
        }
        bytes -= length;
        if (count == 1) return chunks.removeFirst();
        byte[] packet = new byte[length];
        int offset = 0;
        for (int i = 0; i < count; i++) {
            byte[] chunk = chunks.removeFirst();
            System.arraycopy(chunk, 0, packet, offset, chunk.length);
            offset += chunk.length;
        }
        return packet;
    }
}
