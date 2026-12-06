package com.fcjy.fcboard;

import com.google.protobuf.CodedInputStream;
import com.google.protobuf.CodedOutputStream;
import com.google.protobuf.WireFormat;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Length framing and protobuf fields from the Google Nearby wire schemas in NearDrop. */
final class QuickShareWire implements AutoCloseable {
    static final int MAX_FRAME = 5 * 1024 * 1024;
    private final Socket socket;
    private final DataInputStream input;
    private final DataOutputStream output;

    QuickShareWire(Socket socket) throws IOException {
        this.socket = socket;
        input = new DataInputStream(socket.getInputStream());
        output = new DataOutputStream(socket.getOutputStream());
    }

    byte[] read() throws IOException {
        int length = input.readInt();
        if (length <= 0 || length > MAX_FRAME) throw new IOException("Invalid Nearby frame length");
        byte[] bytes = new byte[length];
        input.readFully(bytes);
        return bytes;
    }

    synchronized void write(byte[] bytes) throws IOException {
        if (bytes.length == 0 || bytes.length > MAX_FRAME) throw new IOException("Invalid Nearby frame length");
        output.writeInt(bytes.length);
        output.write(bytes);
        output.flush();
    }

    @Override public void close() throws IOException {
        socket.close();
    }

    static Message message(byte[] bytes) throws IOException {
        return new Message(bytes);
    }

    static final class Message {
        private final Map<Integer, Long> numbers = new HashMap<>();
        private final Map<Integer, List<byte[]>> fields = new HashMap<>();

        Message(byte[] bytes) throws IOException {
            CodedInputStream input = CodedInputStream.newInstance(bytes);
            int tag;
            while ((tag = input.readTag()) != 0) {
                int number = WireFormat.getTagFieldNumber(tag);
                int type = WireFormat.getTagWireType(tag);
                if (type == WireFormat.WIRETYPE_VARINT) {
                    numbers.put(number, input.readInt64());
                } else if (type == WireFormat.WIRETYPE_LENGTH_DELIMITED) {
                    fields.computeIfAbsent(number, ignored -> new ArrayList<>()).add(input.readByteArray());
                } else if ((type != WireFormat.WIRETYPE_FIXED32 && type != WireFormat.WIRETYPE_FIXED64)
                        || !input.skipField(tag)) {
                    throw new IOException("Unsupported Nearby protobuf type");
                }
            }
        }

        long number(int tag, long fallback) {
            return numbers.getOrDefault(tag, fallback);
        }

        List<byte[]> all(int tag) {
            return fields.getOrDefault(tag, java.util.Collections.emptyList());
        }

        byte[] bytes(int tag) {
            List<byte[]> values = all(tag);
            return values.isEmpty() ? new byte[0] : values.get(values.size() - 1);
        }

        String text(int tag) {
            return new String(bytes(tag), StandardCharsets.UTF_8);
        }

        Message nested(int tag) throws IOException {
            return message(bytes(tag));
        }
    }

    static final class Builder {
        private final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        private final CodedOutputStream output = CodedOutputStream.newInstance(bytes);

        Builder number(int field, long value) throws IOException {
            output.writeInt64(field, value);
            return this;
        }

        Builder bytes(int field, byte[] value) throws IOException {
            output.writeByteArray(field, value);
            return this;
        }

        Builder text(int field, String value) throws IOException {
            output.writeString(field, value);
            return this;
        }

        byte[] data() throws IOException {
            output.flush();
            return bytes.toByteArray();
        }
    }
}
