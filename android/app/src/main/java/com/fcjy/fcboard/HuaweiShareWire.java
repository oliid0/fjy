package com.fcjy.fcboard;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.Key;
import java.security.SecureRandom;
import java.security.spec.MGF1ParameterSpec;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;
import javax.crypto.spec.SecretKeySpec;

/** Huawei iShare SoftBus framing. Its TLV uses a high bit on the final byte. */
final class HuaweiShareWire {
    static final int MAGIC = 0xbabeface;
    static final int HEADER = 24, MAX_BODY = 65536;
    static final int OPEN = 8, APPLICATION = 9, AUTH_CHANNEL = 21;
    private static final SecureRandom RANDOM = new SecureRandom();

    private HuaweiShareWire() {}

    static final class Frame {
        final int magic, module, flags;
        final long sequence;
        final byte[] body;

        Frame(int magic, int module, long sequence, int flags, byte[] body) {
            this.magic = magic;
            this.module = module;
            this.sequence = sequence;
            this.flags = flags;
            this.body = body;
        }

        byte[] encode() {
            return little(HEADER + body.length).putInt(magic).putInt(module)
                .putLong(sequence).putInt(flags).putInt(body.length).put(body).array();
        }
    }

    static final class Envelope {
        final byte[] address, metadata, data;
        final int mode;

        Envelope(byte[] address, int mode, byte[] metadata, byte[] data) {
            this.address = address;
            this.mode = mode;
            this.metadata = metadata;
            this.data = data;
        }
    }

    static Frame read(Socket socket) throws IOException {
        DataInputStream input = new DataInputStream(socket.getInputStream());
        byte[] header = new byte[HEADER];
        input.readFully(header);
        ByteBuffer raw = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN);
        int magic = raw.getInt(), module = raw.getInt();
        long sequence = raw.getLong();
        int flags = raw.getInt(), length = raw.getInt();
        if (magic != MAGIC || length < 0 || length > MAX_BODY) throw new IOException("Invalid Huawei frame header");
        byte[] body = new byte[length];
        input.readFully(body);
        return new Frame(magic, module, sequence, flags, body);
    }

    static Frame raw(int module, long sequence, byte[] body) {
        return new Frame(MAGIC, module, sequence, 0, body);
    }

    static void send(Socket socket, Frame item) throws IOException {
        socket.getOutputStream().write(item.encode());
    }

    static Envelope envelope(Frame frame) throws IOException {
        ByteBuffer body = ByteBuffer.wrap(frame.body);
        byte[] address = take(body, 16);
        if (frame.module != APPLICATION || variable(body) != 1 || variable(body) != 101) {
            throw new IOException("Unsupported Huawei application frame");
        }
        int mode = variable(body);
        byte[] metadata = take(body, variable(body));
        byte[] data = take(body, variable(body));
        if (body.hasRemaining()) throw new IOException("Invalid Huawei payload length");
        return new Envelope(address, mode, metadata, data);
    }

    static Frame app(byte[] address, int mode, byte[] metadata, byte[] payload, long sequence) {
        return raw(APPLICATION, sequence, join(address, variable(1), variable(101), variable(mode),
            variable(metadata.length), metadata, variable(payload.length), payload));
    }

    static Frame encrypted(byte[] address, byte[] key, byte[] body, long sequence) throws GeneralSecurityException {
        byte[] nonce = random(16);
        return app(address, 2, field(1, nonce), aes(Cipher.ENCRYPT_MODE, key, nonce, body, null), sequence);
    }

    static byte[] decrypted(Frame frame, byte[] key) throws IOException, GeneralSecurityException {
        Envelope envelope = envelope(frame);
        if (envelope.mode != 2) throw new IOException("Expected encrypted Huawei frame");
        byte[] nonce = one(envelope.metadata, 1);
        if (nonce.length != 12 && nonce.length != 16) throw new IOException("Invalid Huawei control nonce");
        return aes(Cipher.DECRYPT_MODE, key, nonce, envelope.data, null);
    }

    static Frame decodeChannel(Frame outer, byte[] key) throws IOException, GeneralSecurityException {
        ByteBuffer header = ByteBuffer.wrap(outer.body).order(ByteOrder.LITTLE_ENDIAN);
        if (outer.module != AUTH_CHANNEL || header.remaining() < HEADER + 28) throw new IOException("Invalid Huawei channel");
        int magic = header.getInt(), module = header.getInt();
        long sequence = header.getLong();
        int flags = header.getInt(), length = header.getInt();
        if (length != header.remaining()) throw new IOException("Invalid Huawei channel length");
        byte[] nonce = take(header, 12);
        byte[] plain = aes(Cipher.DECRYPT_MODE, key, nonce, take(header, header.remaining()), null);
        return new Frame(magic, module, sequence, flags, plain);
    }

    static Frame channel(Frame header, byte[] key, byte[] plain, long sequence) throws GeneralSecurityException {
        byte[] nonce = random(12);
        byte[] encrypted = join(nonce, aes(Cipher.ENCRYPT_MODE, key, nonce, plain, null));
        return raw(AUTH_CHANNEL, sequence, new Frame(header.magic, header.module, header.sequence, header.flags, encrypted).encode());
    }

    static byte[] readBytes(DataInputStream input, int length) throws IOException {
        byte[] bytes = new byte[length];
        input.readFully(bytes);
        return bytes;
    }

    static byte[] take(ByteBuffer data, int length) throws IOException {
        if (length < 0 || length > data.remaining()) throw new IOException("Truncated Huawei frame");
        byte[] bytes = new byte[length];
        data.get(bytes);
        return bytes;
    }

    static Map<Integer, byte[]> fields(byte[] bytes) throws IOException {
        ByteBuffer data = ByteBuffer.wrap(bytes);
        Map<Integer, byte[]> fields = new LinkedHashMap<>();
        while (data.hasRemaining()) {
            int tag = variable(data);
            int length = variable(data);
            if (fields.size() >= 64 || fields.putIfAbsent(tag, take(data, length)) != null) {
                throw new IOException("Duplicate or excessive Huawei fields");
            }
        }
        return fields;
    }

    static byte[] one(byte[] bytes, int required) throws IOException {
        Map<Integer, byte[]> fields = fields(bytes);
        if (fields.size() != 1 || !fields.containsKey(required)) throw new IOException("Unexpected Huawei field");
        return fields.get(required);
    }

    static byte[] field(int tag, byte[] value) {
        return join(variable(tag), variable(value.length), value);
    }

    static byte[] field(int tag, String value) {
        return field(tag, ascii(value));
    }

    private static byte[] variable(int value) {
        if (value < 0 || value >= (1 << 28)) throw new IllegalArgumentException("Invalid Huawei TLV length");
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(4);
        while (value >= 128) {
            bytes.write(value & 127);
            value >>>= 7;
        }
        bytes.write(value | 128);
        return bytes.toByteArray();
    }

    private static int variable(ByteBuffer bytes) throws IOException {
        int value = 0;
        for (int shift = 0; shift < 28 && bytes.hasRemaining(); shift += 7) {
            int part = bytes.get() & 255;
            value |= (part & 127) << shift;
            if ((part & 128) != 0) return value;
        }
        throw new IOException("Invalid Huawei TLV number");
    }

    static byte[] oaep(int mode, Key key, boolean sha1Mgf, byte[] value) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("RSA/ECB/OAEPPadding");
        cipher.init(mode, key, new OAEPParameterSpec("SHA-256", "MGF1",
            sha1Mgf ? MGF1ParameterSpec.SHA1 : MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT));
        return cipher.doFinal(value);
    }

    static byte[] aes(int mode, byte[] key, byte[] nonce, byte[] value, byte[] aad) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(mode, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce));
        if (aad != null) cipher.updateAAD(aad);
        return cipher.doFinal(value);
    }

    static byte[] hmac(byte[] key, byte[] value) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return mac.doFinal(value);
    }

    static ByteBuffer little(int size) {
        return ByteBuffer.allocate(size).order(ByteOrder.LITTLE_ENDIAN);
    }

    static byte[] random(int length) {
        byte[] value = new byte[length];
        RANDOM.nextBytes(value);
        return value;
    }

    static byte[] join(byte[]... values) {
        int size = 0;
        for (byte[] part : values) size += part.length;
        byte[] result = new byte[size];
        int offset = 0;
        for (byte[] part : values) {
            System.arraycopy(part, 0, result, offset, part.length);
            offset += part.length;
        }
        return result;
    }

    static byte[] ascii(String value) {
        return value.getBytes(StandardCharsets.UTF_8);
    }

    static String text(byte[] value) {
        int length = value.length;
        if (length > 0 && value[length - 1] == 0) length--;
        return new String(value, 0, length, StandardCharsets.UTF_8);
    }

    static byte[] slice(byte[] data, int start) {
        return Arrays.copyOfRange(data, start, data.length);
    }
}
