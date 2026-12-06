package com.fcjy.fcboard;

import static com.fcjy.fcboard.HuaweiShareWire.*;

import java.io.Closeable;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.function.LongConsumer;
import javax.crypto.Cipher;
import org.json.JSONArray;
import org.json.JSONObject;

/** iShare LAN authentication, confirmed offer, and byte/file channel negotiation. */
final class HuaweiShareSession implements AutoCloseable {
    private static final String PACKAGE = "ohos.InterConnection.iShare";
    private static final String AUTH_BUS = "IShareEcologyAuthSession";
    private static final String BYTE_BUS = "IShareReceiverBytesSession";
    private static final String FILE_BUS = "IShareReceiverFileSession";
    private static final int META_INFO = 0xffff0002, META_ACK = 0xffff0008, CHANNEL = 0xffff0004;
    private static final byte[] ACK = ascii("META_DEVICE_INFO_ACK\0");
    private static final int PREVIEW_LIMIT = 4 * 1024 * 1024;

    static final class Identity {
        final KeyPair keys;
        final byte[] address;
        final String discovery, sender, node;

        Identity(KeyPair keys) throws Exception {
            this.keys = keys;
            byte[] der = keys.getPublic().getEncoded();
            byte[] secret = Arrays.copyOf(der, 16);
            byte[] digest = hmac(secret, der);
            address = ascii(hex(digest, 8));
            discovery = hex(digest, 6);
            sender = hex(new byte[]{digest[1], digest[0], digest[3], digest[2], digest[5], digest[4]}, 6);
            node = hex(hmac(secret, join(ascii("anDrop META_NODE_ID\0"), der)), 32);
        }
    }

    static final class Offer {
        final int count;
        final long size;

        Offer(int count, long size) throws IOException {
            if (count < 1 || count > QuickTransferStore.MAX_FILES || size < 0 || size > QuickTransferStore.MAX_BYTES) {
                throw new IOException("Huawei Share file offer exceeds limits");
            }
            this.count = count;
            this.size = size;
        }
    }

    interface Approval {
        boolean accept(Offer offer) throws Exception;
    }

    private final Inet4Address local, peer;
    private final Identity identity;
    private final String name;
    private final Set<Closeable> sockets = new HashSet<>();
    private boolean closed;
    private long sequence = 1;

    HuaweiShareSession(Inet4Address local, Inet4Address peer, Identity identity, String name) {
        this.local = local;
        this.peer = peer;
        this.identity = identity;
        this.name = name;
    }

    void send(int port, List<QuickTransferStore.Item> files, LongConsumer progress) throws Exception {
        Socket control = dial(port);
        byte[] key = initiate(control);
        long size = files.stream().mapToLong(item -> item.size).sum();
        Map<String, Integer> extensions = new TreeMap<>();
        boolean photo = true;
        for (QuickTransferStore.Item file : files) {
            int dot = file.name.lastIndexOf('.');
            String ext = dot > 0 ? file.name.substring(dot).toLowerCase(Locale.ROOT) : "";
            extensions.merge(ext, 1, Integer::sum);
            photo &= ext.matches("\\.(?:jpg|jpeg|jpe|png|heic|heif|avif|webp|gif|bmp|tif|tiff)");
        }
        int count = files.size();
        app(control, key, field(7, join(field(1, photo ? "1" : "3"), field(2, name), field(3, String.valueOf(count)),
            field(4, String.valueOf(size)), field(5, "0"), field(6, String.valueOf(count)),
            field(7, new JSONObject(extensions).toString()), field(16, "0"))));
        control.setSoTimeout(60000);
        Socket bytes = null;
        byte[] byteKey = null, fileKey = null;
        boolean approved = false, metaSent = false, portRequested = false;
        for (int attempt = 0; attempt < 24; attempt++) {
            Frame incoming = read(control);
            if (incoming.module == APPLICATION) {
                Map<Integer, byte[]> commands = fields(decrypted(incoming, key));
                if (commands.containsKey(1)) {
                    Map<Integer, byte[]> state = fields(commands.get(1));
                    if (contains(state, "user_reject") || contains(state, "receiverCancel")) {
                        throw new IOException("Huawei Share recipient declined");
                    }
                    if (!approved && match(state, 1, "user_confirm")) {
                        approved = true;
                        app(control, key, field(4, join(field(1, ""), field(2, ""), field(3, ""), field(4, local.getHostAddress()))));
                    }
                }
                if (approved && commands.containsKey(5)) {
                    app(control, key, field(10, field(1, local.getHostAddress())));
                }
                if (approved && commands.containsKey(10)) {
                    requirePeer(text(one(commands.get(10), 1)));
                    if (!metaSent) {
                        channel(control, key, new Frame(META_INFO, 5, 0, 0, new byte[0]), deviceInfo());
                        metaSent = true;
                    }
                }
                continue;
            }
            if (!approved) throw new IOException("Huawei Share channels opened before confirmation");
            Frame channel = decodeChannel(incoming, key);
            if (channel.magic == META_INFO) {
                validateMeta(channel.body);
                if (!metaSent) {
                    channel(control, key, new Frame(META_INFO, 5, 0, 0, new byte[0]), deviceInfo());
                    metaSent = true;
                }
                channel(control, key, new Frame(META_ACK, 5, channel.sequence, 0, new byte[0]), ACK);
            } else if (channel.magic == META_ACK && Arrays.equals(channel.body, ACK)) {
                if (!portRequested) {
                    int available;
                    try (ServerSocket reserve = listen()) { available = reserve.getLocalPort(); }
                    channel(control, key, header(16, 0), endpoint(available));
                    portRequested = true;
                }
            } else if (channel.magic == CHANNEL && channel.module == 16 && channel.flags == 1 && bytes == null) {
                JSONObject endpoint = json(channel.body);
                if (endpoint.optInt("CODE") != 3) throw new IOException("Invalid Huawei byte endpoint");
                requirePeer(endpoint.optString("P2P_IP"));
                bytes = dial(port(endpoint));
                byteKey = random(32);
                openByteSend(bytes, key, byteKey);
                fileKey = random(32);
                channel(control, key, header(17, 0), encoded(new JSONObject()
                    .put("MY_CHANNEL_ID", 1).put("MY_IP", local.getHostAddress()).put("DEVICE_ID", identity.sender)
                    .put("CODE", 1538).put("API_VERSION", 2).put("BUSINESS_TYPE", 3).put("STREAM_TYPE", 255)
                    .put("CHANNEL_TYPE", 1).put("UDP_CONN_TYPE", 1).put("BUS_NAME", FILE_BUS)
                    .put("CLIENT_BUS_NAME", "IShareSenderFileSession").put("PKG_NAME", PACKAGE)
                    .put("TRANS_CAPABILITY", 0).put("SESSION_KEY", Base64.getEncoder().encodeToString(fileKey))));
            } else if (channel.magic == CHANNEL && channel.module == 17 && channel.flags == 1
                    && bytes != null && byteKey != null && fileKey != null) {
                JSONObject endpoint = json(channel.body);
                if (endpoint.optInt("CODE") != 1538) throw new IOException("Invalid Huawei file endpoint");
                requirePeer(endpoint.optString("MY_IP"));
                HuaweiDFile dfile = new HuaweiDFile(dial(port(endpoint)), fileKey);
                dfile.negotiate(true);
                sendPreview(bytes, key, byteKey, files);
                dfile.send(files, progress);
                return;
            } else {
                throw new IOException("Unsupported Huawei Share channel");
            }
        }
        throw new IOException("Huawei Share channel negotiation ended");
    }

    boolean receive(Socket control, Approval approval, QuickTransferStore store, LongConsumer progress,
                    List<QuickTransferStore.Item> committed) throws Exception {
        own(control);
        control.setSoTimeout(8000);
        byte[] key = respond(control);
        Map<Integer, byte[]> fields = fields(one(decrypted(read(control), key), 7));
        Offer offer = new Offer(Integer.parseInt(text(fields.getOrDefault(3, new byte[0]))),
            Long.parseLong(text(fields.getOrDefault(4, new byte[0]))));
        if (!approval.accept(offer)) {
            app(control, key, field(1, field(1, "user_reject")));
            return false;
        }
        app(control, key, field(1, field(1, "user_confirm")));
        control.setSoTimeout(15000);
        boolean logical = false, meta = false;
        Socket bytes = null;
        byte[] byteKey = null;
        for (int attempt = 0; attempt < 24; attempt++) {
            Frame incoming = read(control);
            if (incoming.module == APPLICATION) {
                Map<Integer, byte[]> commands = fields(decrypted(incoming, key));
                if (commands.containsKey(4)) {
                    byte[] ip = fields(commands.get(4)).getOrDefault(4, new byte[0]);
                    if (ip.length != 0) requirePeer(text(ip));
                    app(control, key, field(5, join(field(1, ""), field(2, ""), field(3, "true"), field(4, local.getHostAddress()))));
                } else if (commands.containsKey(10)) {
                    requirePeer(text(one(commands.get(10), 1)));
                    logical = true;
                    app(control, key, field(10, field(1, local.getHostAddress())));
                } else if (commands.containsKey(1) && contains(fields(commands.get(1)), "senderCancel")) {
                    app(control, key, field(1, field(3, "senderCancelACK")));
                    throw new IOException("Huawei Share sender cancelled");
                } else throw new IOException("Unsupported Huawei Share command");
                continue;
            }
            Frame request = decodeChannel(incoming, key);
            if (request.magic == META_INFO && logical) {
                validateMeta(request.body);
                if (!meta) {
                    channel(control, key, new Frame(META_INFO, 5, 0, 0, new byte[0]), deviceInfo());
                    meta = true;
                }
                channel(control, key, new Frame(META_ACK, 5, request.sequence, 0, new byte[0]), ACK);
            } else if (request.magic == META_ACK && Arrays.equals(request.body, ACK)) {
                meta = true;
            } else if (request.magic == CHANNEL && request.module == 16 && request.flags == 0 && bytes == null && logical) {
                JSONObject endpoint = json(request.body);
                if (endpoint.optInt("CODE") != 3) throw new IOException("Invalid Huawei verification request");
                requirePeer(endpoint.optString("P2P_IP"));
                port(endpoint);
                try (ServerSocket listener = listen()) {
                    channel(control, key, reply(request), endpoint(listener.getLocalPort()));
                    bytes = accept(listener);
                }
                byteKey = openByteReceive(bytes, key);
            } else if (request.magic == CHANNEL && request.module == 17 && request.flags == 0
                    && bytes != null && byteKey != null) {
                JSONObject value = json(request.body);
                if (value.optInt("CODE") != 1538 || value.optInt("BUSINESS_TYPE") != 3
                        || !FILE_BUS.equals(value.optString("BUS_NAME"))) throw new IOException("Unsupported Huawei file channel");
                requirePeer(value.optString("MY_IP"));
                byte[] fileKey = key(value);
                try (ServerSocket listener = listen()) {
                    channel(control, key, reply(request), encoded(new JSONObject()
                        .put("MY_CHANNEL_ID", 1).put("P2P_PORT", listener.getLocalPort()).put("MY_IP", local.getHostAddress())
                        .put("CODE", 1538).put("STREAM_TYPE", 255).put("PKG_NAME", PACKAGE).put("BUSINESS_TYPE", 3)
                        .put("API_VERSION", 0).put("TRANS_CAPABILITY", 0).put("UDP_CHANNEL_CAPABILITY", 0)));
                    FutureTask<HuaweiDFile> file = new FutureTask<>(() -> {
                        HuaweiDFile dfile = new HuaweiDFile(accept(listener), fileKey);
                        dfile.negotiate(false);
                        return dfile;
                    });
                    new Thread(file, "FcboardHuaweiFileNegotiation").start();
                    receivePreview(bytes, key, byteKey);
                    file.get(15, TimeUnit.SECONDS).receive(store, offer.count, offer.size, progress, committed);
                }
                return true;
            } else throw new IOException("Unsupported Huawei Share channel request");
        }
        throw new IOException("Huawei Share channel negotiation ended");
    }

    private byte[] initiate(Socket socket) throws Exception {
        HuaweiShareWire.send(socket, raw(OPEN, sequence++, opening(identity.sender)));
        Frame reply = read(socket);
        if (reply.module != OPEN || reply.flags != 1 || json(reply.body).optInt("CODE") != 4) throw new IOException("Huawei auth opening failed");
        HuaweiShareWire.send(socket, HuaweiShareWire.app(identity.address, 0, new byte[0], field(2, join(field(1, "1"),
            field(2, "1.0.0"), field(3, "15.0"), field(4, System.getProperty("os.arch", "arm64")))), sequence++));
        Envelope capabilities = envelope(read(socket));
        if (capabilities.mode != 0) throw new IOException("Invalid Huawei capabilities");
        String version = text(fields(one(capabilities.data, 3)).getOrDefault(1, new byte[0]));
        if (!version.matches("[0-9]{0,10}")) throw new IOException("Unsupported Huawei secure version");
        boolean sha1 = !version.isEmpty() && (Long.parseLong(version) & 1) != 0;
        HuaweiShareWire.send(socket, HuaweiShareWire.app(identity.address, 0, new byte[0],
            field(6, field(1, identity.keys.getPublic().getEncoded())), sequence++));
        Envelope publicKey = envelope(read(socket));
        if (publicKey.mode != 0) throw new IOException("Invalid Huawei RSA offer");
        RSAPublicKey peerKey = rsa(one(one(publicKey.data, 6), 2));
        byte[] nonce = random(16), challengeKey = random(32);
        byte[] challenge = oaep(Cipher.ENCRYPT_MODE, peerKey, sha1, field(6, field(3, join(nonce, challengeKey))));
        HuaweiShareWire.send(socket, HuaweiShareWire.app(identity.address, 3, field(1, random(8)), challenge, sequence++));
        Envelope response = envelope(read(socket));
        if (response.mode != 3) throw new IOException("Invalid Huawei RSA response");
        byte[] protectedKey = one(one(oaep(Cipher.DECRYPT_MODE, identity.keys.getPrivate(), sha1, response.data), 6), 4);
        byte[] session = aes(Cipher.DECRYPT_MODE, challengeKey, nonce, protectedKey, null);
        if (session.length != 32) throw new IOException("Invalid Huawei session key");
        return session;
    }

    private byte[] respond(Socket socket) throws Exception {
        Frame first = read(socket);
        JSONObject request = json(first.body);
        if (first.module != OPEN || request.optInt("CODE") != 4 || !AUTH_BUS.equals(request.optString("DST_BUS_NAME"))) {
            throw new IOException("Unsupported Huawei auth opening");
        }
        HuaweiShareWire.send(socket, new Frame(MAGIC, OPEN, 0, 1, opening(identity.discovery.toLowerCase(Locale.ROOT))));
        Envelope caps = envelope(read(socket));
        if (caps.mode != 0) throw new IOException("Unexpected Huawei capabilities");
        one(caps.data, 2);
        HuaweiShareWire.send(socket, HuaweiShareWire.app(identity.address, 0, new byte[0], field(3, field(1, "")), 0));
        Envelope publicKey = envelope(read(socket));
        if (publicKey.mode != 0) throw new IOException("Unexpected Huawei RSA request");
        RSAPublicKey peerKey = rsa(one(one(publicKey.data, 6), 1));
        HuaweiShareWire.send(socket, HuaweiShareWire.app(identity.address, 0, new byte[0],
            field(6, field(2, identity.keys.getPublic().getEncoded())), 0));
        Envelope challenge = envelope(read(socket));
        if (challenge.mode != 3) throw new IOException("Expected Huawei RSA challenge");
        byte[] secret = one(one(oaep(Cipher.DECRYPT_MODE, identity.keys.getPrivate(), false, challenge.data), 6), 3);
        if (secret.length != 48) throw new IOException("Invalid Huawei challenge length");
        byte[] session = random(32);
        byte[] encrypted = aes(Cipher.ENCRYPT_MODE, slice(secret, 16), Arrays.copyOf(secret, 16), session, null);
        byte[] response = oaep(Cipher.ENCRYPT_MODE, peerKey, false, field(6, field(4, encrypted)));
        HuaweiShareWire.send(socket, HuaweiShareWire.app(identity.address, 3, field(1, random(8)), response, 0));
        return session;
    }

    private void openByteSend(Socket socket, byte[] key, byte[] byteKey) throws Exception {
        long id = ByteBuffer.wrap(random(8)).getLong();
        writeByteHandshake(socket, new Frame(MAGIC, 6, id, 0x94, new byte[0]), key,
            encoded(new JSONObject().put("CODE", 1).put("API_VERSION", 2).put("BUS_NAME", BYTE_BUS)
                .put("CLIENT_BUS_NAME", "IShareSenderBytesSession").put("PKG_NAME", PACKAGE).put("MTU_SIZE", PREVIEW_LIMIT)
                .put("TRANS_CAPABILITY", 0).put("ROUTE_TYPE", 2).put("DEVICE_ID", identity.sender)
                .put("BUSINESS_TYPE", 1).put("TRANS_FLAGS", 2).put("SESSION_KEY", Base64.getEncoder().encodeToString(byteKey))));
        Frame reply = readByteHandshake(socket, key);
        JSONObject response = json(reply.body);
        if (reply.module != 6 || reply.flags != 0x95 || response.optInt("CODE") != 1 || response.has("ERR_CODE")) {
            throw new IOException("Huawei byte channel was not accepted");
        }
    }

    private byte[] openByteReceive(Socket socket, byte[] key) throws Exception {
        Frame incoming = readByteHandshake(socket, key);
        JSONObject request = json(incoming.body);
        if (incoming.magic != MAGIC || incoming.module != 6 || (incoming.flags != 0x90 && incoming.flags != 0x94)
                || request.optInt("CODE") != 1 || !BYTE_BUS.equals(request.optString("BUS_NAME"))) {
            throw new IOException("Unsupported Huawei byte channel");
        }
        byte[] byteKey = key(request);
        writeByteHandshake(socket, reply(incoming), key, encoded(new JSONObject().put("CODE", 1).put("API_VERSION", 2)
            .put("MTU_SIZE", PREVIEW_LIMIT).put("DEVICE_ID", identity.node).put("PKG_NAME", PACKAGE)
            .put("TRANS_CAPABILITY", 0).put("AUTH_STATE", "")));
        return byteKey;
    }

    private static Frame readByteHandshake(Socket socket, byte[] key) throws Exception {
        return decodeChannel(raw(AUTH_CHANNEL, 0, read(socket).encode()), key);
    }

    private static void writeByteHandshake(Socket socket, Frame header, byte[] key, byte[] body) throws Exception {
        socket.getOutputStream().write(HuaweiShareWire.channel(header, key, body, 0).body);
    }

    private void sendPreview(Socket socket, byte[] key, byte[] byteKey, List<QuickTransferStore.Item> files) throws Exception {
        List<String> names = new ArrayList<>();
        JSONArray added = new JSONArray(), taken = new JSONArray(), detail = new JSONArray();
        for (QuickTransferStore.Item file : files) {
            names.add(file.name);
            added.put(-1); taken.put(-1); detail.put("");
        }
        JSONObject info = new JSONObject().put("date_added", added).put("date_taken", taken).put("detail_time", detail);
        byte[] preview = field(8, join(field(11, String.join("|", names)), field(13, info.toString())));
        encryptedBytes(socket, byteKey, encrypted(identity.address, key, preview, 0).body);
        for (int count = 0; count < 4; count++) {
            byte[] answer = decrypted(raw(APPLICATION, 0, encryptedBytes(socket, byteKey)), key);
            var state = fields(one(answer, 1));
            if (state.size() == 1 && match(state, 8, "previewOK")) return;
            if (state.size() != 1 || state.getOrDefault(15, new byte[0]).length > 65536 || !state.containsKey(15)) {
                throw new IOException("Huawei Share preview rejected");
            }
        }
        throw new IOException("Huawei Share preview was not accepted");
    }

    private void receivePreview(Socket socket, byte[] key, byte[] byteKey) throws Exception {
        byte[] body = decrypted(raw(APPLICATION, 0, encryptedBytes(socket, byteKey)), key);
        Map<Integer, byte[]> preview = fields(one(body, 8));
        if (preview.getOrDefault(11, new byte[0]).length == 0 || preview.keySet().stream().anyMatch(tag -> tag < 11 || tag > 13)) {
            throw new IOException("Invalid Huawei Share preview");
        }
        encryptedBytes(socket, byteKey, encrypted(identity.address, key, field(1, field(8, "previewOK")), 0).body);
    }

    private static byte[] encryptedBytes(Socket socket, byte[] key) throws Exception {
        DataInputStream input = new DataInputStream(socket.getInputStream());
        ByteBuffer header = ByteBuffer.wrap(readBytes(input, 16)).order(java.nio.ByteOrder.LITTLE_ENDIAN);
        int magic = header.getInt();
        header.getInt();
        int flags = header.getInt(), size = header.getInt();
        if (magic != MAGIC || flags != 0 || size < 28 || size > PREVIEW_LIMIT + 28) throw new IOException("Invalid Huawei preview length");
        byte[] bytes = readBytes(input, size);
        return aes(Cipher.DECRYPT_MODE, key, Arrays.copyOf(bytes, 12), slice(bytes, 12), null);
    }

    private static void encryptedBytes(Socket socket, byte[] key, byte[] plain) throws Exception {
        if (plain.length > PREVIEW_LIMIT) throw new IOException("Huawei preview is too large");
        byte[] nonce = little(12).putInt(0).put(random(8)).array();
        byte[] body = join(nonce, aes(Cipher.ENCRYPT_MODE, key, nonce, plain, null));
        socket.getOutputStream().write(join(little(16).putInt(MAGIC).putInt(0).putInt(0).putInt(body.length).array(), body));
    }

    private void app(Socket socket, byte[] key, byte[] data) throws Exception {
        HuaweiShareWire.send(socket, encrypted(identity.address, key, data, sequence++));
    }

    private void channel(Socket socket, byte[] key, Frame header, byte[] body) throws Exception {
        HuaweiShareWire.send(socket, HuaweiShareWire.channel(header, key, body, sequence++));
    }

    private byte[] deviceInfo() throws Exception {
        return encoded(new JSONObject().put("DEVICE_NAME", name).put("DEVICE_TYPE_ID", 12)
            .put("META_NODE_ID", identity.node).put("FLAG", 100));
    }

    private static void validateMeta(byte[] bytes) throws Exception {
        JSONObject meta = json(bytes);
        if (!(meta.opt("DEVICE_NAME") instanceof String) || !(meta.opt("DEVICE_TYPE_ID") instanceof Number)
                || !(meta.opt("META_NODE_ID") instanceof String) || !(meta.opt("FLAG") instanceof Number)) {
            throw new IOException("Invalid Huawei MetaNode");
        }
    }

    private byte[] endpoint(int port) throws Exception {
        return encoded(new JSONObject().put("CODE", 3).put("P2P_IP", local.getHostAddress())
            .put("P2P_PORT", port).put("PROTOCOL_TYPE", 4));
    }

    private static int port(JSONObject endpoint) throws IOException {
        int port = endpoint.optInt("P2P_PORT");
        if (port <= 0 || port > 65535) throw new IOException("Invalid Huawei Share port");
        return port;
    }

    private void requirePeer(String value) throws IOException {
        if (!peer.getHostAddress().equals(value)) throw new IOException("Huawei channel address changed");
    }

    private static byte[] key(JSONObject value) throws IOException {
        byte[] key = Base64.getDecoder().decode(value.optString("SESSION_KEY"));
        if (key.length != 32) throw new IOException("Invalid Huawei channel key");
        return key;
    }

    private static RSAPublicKey rsa(byte[] der) throws Exception {
        RSAPublicKey key = (RSAPublicKey) KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(der));
        if (key.getModulus().bitLength() != 2048) throw new IOException("Unsupported Huawei RSA key");
        return key;
    }

    private static byte[] opening(String id) throws Exception {
        return encoded(new JSONObject().put("CODE", 4).put("DEVICE_ID", id).put("PEER_NETWORK_ID", id)
            .put("PKG_NAME", PACKAGE).put("SRC_BUS_NAME", AUTH_BUS).put("DST_BUS_NAME", AUTH_BUS)
            .put("REQ_ID", "0").put("API_VERSION", 2).put("MTU_SIZE", 39968).put("ROUTE_TYPE", 2));
    }

    private static JSONObject json(byte[] body) throws Exception {
        return new JSONObject(text(body));
    }

    private static byte[] encoded(JSONObject object) {
        return join(ascii(object.toString()), new byte[] {0});
    }

    private static Frame header(int module, int flags) {
        return new Frame(CHANNEL, module, ByteBuffer.wrap(random(8)).getLong(), flags, new byte[0]);
    }

    private static Frame reply(Frame request) {
        return new Frame(request.magic, request.module, request.sequence, request.flags | 1, new byte[0]);
    }

    private Socket dial(int port) throws IOException {
        Socket socket = own(new Socket());
        socket.bind(new InetSocketAddress(local, 0));
        socket.connect(new InetSocketAddress(peer, port), 8000);
        socket.setSoTimeout(12000);
        return socket;
    }

    private ServerSocket listen() throws IOException {
        ServerSocket server = own(new ServerSocket());
        server.bind(new InetSocketAddress(local, 0), 2);
        server.setSoTimeout(12000);
        return server;
    }

    private Socket accept(ServerSocket server) throws IOException {
        Socket socket = own(server.accept());
        if (!peer.equals(socket.getInetAddress())) throw new IOException("Huawei Share data peer changed");
        socket.setSoTimeout(12000);
        return socket;
    }

    private synchronized <T extends Closeable> T own(T socket) throws IOException {
        if (closed) {
            socket.close();
            throw new IOException("Huawei Share ended");
        }
        sockets.add(socket);
        return socket;
    }

    @Override public synchronized void close() {
        closed = true;
        for (Closeable socket : sockets) try { socket.close(); } catch (IOException ignored) { }
        sockets.clear();
    }

    private static boolean contains(Map<Integer, byte[]> fields, String value) {
        return fields.values().stream().anyMatch(data -> value.equals(text(data)));
    }

    private static boolean match(Map<Integer, byte[]> fields, int tag, String value) {
        byte[] data = fields.get(tag);
        return data != null && value.equals(text(data));
    }

    static String hex(byte[] bytes, int count) {
        StringBuilder text = new StringBuilder(count * 2);
        for (int i = 0; i < count; i++) {
            int value = bytes[i] & 255;
            text.append("0123456789ABCDEF".charAt(value >>> 4)).append("0123456789ABCDEF".charAt(value & 15));
        }
        return text.toString();
    }
}
