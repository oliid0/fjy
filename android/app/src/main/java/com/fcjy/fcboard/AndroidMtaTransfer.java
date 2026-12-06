package com.fcjy.fcboard;

import android.bluetooth.BluetoothDevice;
import android.content.Context;
import android.os.Build;
import android.os.SystemClock;
import android.util.Base64;
import com.airplay.util.NetworkUtils;
import com.airplay.util.MtaTls;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import fi.iki.elonen.NanoWSD;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.Set;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.SSLContext;
import javax.net.ssl.X509TrustManager;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.WebSocketListener;
import org.json.JSONObject;

/** Experimental MTA v2 TCP/TLS file transfer for compatible peers on the same LAN. */
final class AndroidMtaTransfer implements AndroidMtaRadio.Receiver {
    static final String REQUEST = "mta-request:";
    private static final byte[] IV = "0102030405060708".getBytes(StandardCharsets.US_ASCII);
    private static final long MAX_ARCHIVE = QuickTransferStore.MAX_BYTES + 2 * 1024 * 1024;
    private final Context context;
    private final String address, name;
    private final QuickTransferStore history;
    private final Consumer<JSObject> events;
    private final AndroidMtaRadio radio;
    private final ExecutorService downloads = Executors.newSingleThreadExecutor();
    private final ExecutorService uploads = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService handshake = Executors.newSingleThreadScheduledExecutor();
    private volatile Incoming incoming;
    private volatile KeyPair identity;
    private volatile boolean receiving, stopped;
    private boolean sending;
    private volatile AndroidMtaRadio.Client activeClient;
    private volatile SendServer activeServer;

    private static final class Incoming {
        final BluetoothDevice device;
        final byte[] key;
        final String name;
        final String id = REQUEST + UUID.randomUUID();
        final CompletableFuture<Boolean> decision = new CompletableFuture<>();
        volatile okhttp3.WebSocket socket;
        volatile okhttp3.Call download;
        volatile boolean started, cancelled;
        int count;
        long size, offset;

        Incoming(BluetoothDevice device, byte[] key, String name) {
            this.device = device;
            this.key = key;
            this.name = name;
        }

        void cancel() {
            cancelled = true;
            decision.complete(false);
            if (socket != null) socket.cancel();
            if (download != null) download.cancel();
        }

        JSObject event(String kind) {
            return new JSObject().put("kind", kind).put("id", id).put("count", count)
                .put("size", size).put("offset", offset);
        }
    }

    AndroidMtaTransfer(Context context, String address, QuickTransferStore history, Consumer<JSObject> events) throws Exception {
        this.context = context;
        this.address = address;
        this.history = history;
        this.events = events;
        name = "Fcboard · " + Build.MODEL;
        identity = newIdentity();
        radio = new AndroidMtaRadio(context, name, this);
    }

    void configure(boolean receive, boolean discover) throws IOException {
        if (stopped) return;
        receiving = receive;
        if (!receive) {
            Incoming current = incoming;
            if (current != null) current.cancel();
        }
        radio.publish(receive);
        radio.look(discover);
    }

    void stop() {
        stopped = true;
        try { configureOff(); } catch (Exception ignored) { }
        Incoming current = incoming;
        if (current != null) current.cancel();
        AndroidMtaRadio.Client client = activeClient;
        if (client != null) client.close();
        SendServer server = activeServer;
        if (server != null) server.cancel();
        handshake.shutdownNow();
        downloads.shutdownNow();
        uploads.shutdownNow();
    }

    private void configureOff() throws Exception {
        radio.publish(false);
        radio.look(false);
    }

    JSArray peers() { return radio.peers(); }

    @Override public void advertisementFailed() {
        if (stopped) return;
        try {
            handshake.execute(() -> {
                try { radio.publish(false); } catch (Exception ignored) { }
            });
        } catch (java.util.concurrent.RejectedExecutionException ignored) { }
    }

    @Override public byte[] state() {
        return new JSObject().put("state", !receiving || incoming != null ? 1 : 0)
            .put("key", Base64.encodeToString(identity.getPublic().getEncoded(), Base64.NO_WRAP))
            .put("version", "10014").put("isFast", 0).put("pv", 4)
            .toString().getBytes(StandardCharsets.UTF_8);
    }

    @Override public void request(BluetoothDevice device, byte[] value) {
        if (!receiving || stopped) return;
        try {
            handshake.execute(() -> {
                if (!receiving || stopped) return;
                try { negotiate(device, new JSONObject(new String(value, StandardCharsets.UTF_8))); }
                catch (Exception ignored) { radio.message(device, "3"); }
            });
        } catch (java.util.concurrent.RejectedExecutionException ignored) { }
    }

    private void negotiate(BluetoothDevice device, JSONObject message) throws Exception {
        Incoming current = incoming;
        if (message.has("key")) {
            if (current != null && !current.cancelled) {
                radio.message(device, "3");
                return;
            }
            byte[] key = negotiateKey(identity, message.getString("key"));
            String alias = message.has("device_name") ? decrypt(key, message.getString("device_name")) : "Android";
            Incoming next = new Incoming(device, key, QuickTransferStore.name(alias));
            incoming = next;
            radio.message(device, "6");
            handshake.schedule(() -> {
                if (incoming == next && !next.started) release(next);
            }, 10, TimeUnit.SECONDS);
            return;
        }
        if (current == null || current.started || current.cancelled || !device.equals(current.device)
                || !message.has("wlan")) return;
        String host = decrypt(current.key, message.getString("ip"));
        int port = Integer.parseInt(decrypt(current.key, message.getString("port")));
        if (port < 1 || port > 65535 || !sameLan(host)) throw new IOException("MTA device is outside the local network");
        current.started = true;
        radio.message(device, new JSObject().put("wlan", "wlan").put("wlan_accept", true)
            .put("ip", encrypt(current.key, address)).toString());
        downloads.execute(() -> receive(current, host, port));
    }

    private void release(Incoming current) {
        if (incoming == current) {
            try { identity = newIdentity(); } catch (Exception ignored) { }
            incoming = null;
        }
    }

    private boolean sameLan(String remote) throws Exception {
        if (!remote.matches("[0-9]{1,3}(?:\\.[0-9]{1,3}){3}") || address.equals(remote)) return false;
        InetAddress peer = InetAddress.getByName(remote);
        if (peer.isLoopbackAddress() || peer.isMulticastAddress() || !peer.isSiteLocalAddress()) return false;
        byte[] to = peer.getAddress();
        for (NetworkUtils.LanLink link : NetworkUtils.lanLinks(context)) {
            if (!address.equals(link.getAddress().getHostAddress())) continue;
            byte[] from = link.getAddress().getAddress();
            int prefix = link.getPrefixLength();
            if (prefix < 1 || prefix > 32) continue;
            boolean matches = true;
            for (int bit = 0; bit < prefix; bit++) {
                if (((from[bit / 8] ^ to[bit / 8]) & (128 >> (bit % 8))) != 0) {
                    matches = false;
                    break;
                }
            }
            if (matches) return true;
        }
        return false;
    }

    boolean answer(String id, boolean accepted) {
        Incoming current = incoming;
        return current != null && current.id.equals(id) && current.decision.complete(accepted);
    }

    private static final class Message {
        final String kind, index, action, body;
        Message(String value) throws IOException {
            if (value.length() > 65536) throw new IOException("Oversized MTA control message");
            String[] parts = value.split("\\?", 2);
            String[] header = parts[0].split(":", 3);
            if (header.length != 3 || !header[1].matches("[0-9]{1,6}") || !header[2].matches("[a-zA-Z]{1,36}")) {
                throw new IOException("Invalid MTA control message");
            }
            kind = header[0];
            index = header[1];
            action = header[2];
            body = parts.length > 1 ? parts[1] : "";
        }

        String ack(String payload) {
            return "ack:" + index + ":" + action + (payload.isEmpty() ? "" : "?" + payload);
        }
    }

    private void receive(Incoming current, String host, int port) {
        File archive = null;
        String result = "error";
        ArrayBlockingQueue<String> messages = new ArrayBlockingQueue<>(32);
        try {
            if (current.cancelled || stopped) throw new IOException("Transfer ended");
            OkHttpClient client = clientFor(host);
            HttpUrl base = new HttpUrl.Builder().scheme("https").host(host).port(port).build();
            CompletableFuture<Void> opened = new CompletableFuture<>();
            current.socket = client.newWebSocket(new Request.Builder().url(base.resolve("/websocket")).build(), new WebSocketListener() {
                @Override public void onOpen(okhttp3.WebSocket socket, okhttp3.Response response) {
                    socket.send("ack:0:wlanBandwidth?{\"speed\":\"10.00\"}");
                    opened.complete(null);
                }

                @Override public void onMessage(okhttp3.WebSocket socket, String message) {
                    if (message.length() > 65536 || !messages.offer(message)) socket.cancel();
                }

                @Override public void onClosing(okhttp3.WebSocket socket, int code, String reason) {
                    current.decision.complete(false);
                    messages.offer("");
                    socket.close(1000, null);
                }

                @Override public void onFailure(okhttp3.WebSocket socket, Throwable error, okhttp3.Response response) {
                    opened.completeExceptionally(error);
                    current.decision.complete(false);
                    messages.offer("");
                }
            });
            opened.get(12, TimeUnit.SECONDS);
            if (current.cancelled) throw new IOException("Transfer ended");
            Message offer;
            for (;;) {
                String frame = messages.poll(12, TimeUnit.SECONDS);
                if (frame == null || frame.isEmpty()) throw new IOException("Sender did not offer files");
                Message message = new Message(frame);
                if (!"action".equals(message.kind)) continue;
                if ("sendRequest".equals(message.action)) {
                    offer = message;
                    break;
                }
                if ("status".equals(message.action)) {
                    result = "cancelled";
                    return;
                }
                String payload = "wlanBandwidth".equals(message.action) ? "{\"speed\":\"10.00\"}"
                    : "versionNegotiation".equals(message.action) ? "{\"version\":1,\"threadLimit\":1}" : "";
                current.socket.send(message.ack(payload));
            }
            JSONObject offerInfo = new JSONObject(offer.body);
            String task = offerInfo.optString("id", offerInfo.optString("taskId"));
            if (task.isEmpty() || task.length() > 128) throw new IOException("Invalid MTA task");
            current.count = offerInfo.optInt("fileCount", 1);
            current.size = offerInfo.optLong("totalSize", -1);
            if (current.count < 1 || current.count > QuickTransferStore.MAX_FILES
                    || current.size < 0 || current.size > QuickTransferStore.MAX_BYTES) {
                throw new IOException("File selection is too large");
            }
            JSArray files = new JSArray();
            files.put(new JSObject().put("id", task).put("name", QuickTransferStore.name(offerInfo.optString("fileName", "File")))
                .put("size", current.size).put("type", offerInfo.optString("mimeType")));
            events.accept(current.event("offer").put("files", files).put("name", current.name));
            boolean accepted;
            try { accepted = current.decision.get(45, TimeUnit.SECONDS); }
            catch (java.util.concurrent.TimeoutException error) { accepted = false; }
            if (!accepted || current.cancelled) {
                status(current.socket, task, 3, "user refuse");
                radio.message(current.device, "3");
                result = "cancelled";
                return;
            }
            current.socket.send(offer.ack(""));
            archive = File.createTempFile("mta-", ".zip", context.getCacheDir());
            HttpUrl url = base.resolve("/download").newBuilder().addQueryParameter("taskId", task).build();
            current.download = client.newCall(new Request.Builder().url(url).build());
            if (current.cancelled) throw new IOException("Transfer ended");
            try (okhttp3.Response response = current.download.execute()) {
                if (!response.isSuccessful() || response.body() == null) throw new IOException("MTA download failed");
                long contentLength = response.body().contentLength();
                if (contentLength > MAX_ARCHIVE) throw new IOException("MTA download exceeds limit");
                current.size = contentLength > 0 ? contentLength : current.size;
                events.accept(current.event("progress"));
                downloadArchive(current, response.body().byteStream(), archive);
            }
            extract(current, archive, offerInfo.optLong("totalSize", QuickTransferStore.MAX_BYTES));
            status(current.socket, task, 1, "ok");
            result = "done";
        } catch (Exception failure) {
            if (current.cancelled || stopped) result = "cancelled";
            else radio.message(current.device, "cancel");
        } finally {
            if (archive != null) archive.delete();
            if (current.socket != null) current.socket.close(1000, null);
            events.accept(current.event(result));
            if (!stopped) {
                try { handshake.execute(() -> release(current)); }
                catch (java.util.concurrent.RejectedExecutionException ignored) { }
            }
        }
    }

    private static void status(okhttp3.WebSocket socket, String task, int type, String reason) {
        socket.send("action:100:status?" + new JSObject().put("id", task).put("taskId", task)
            .put("type", type).put("reason", reason));
    }

    private void downloadArchive(Incoming current, InputStream source, File archive) throws IOException {
        byte[] buffer = new byte[65536];
        long last = 0;
        try (InputStream input = source; FileOutputStream output = new FileOutputStream(archive)) {
            int count;
            while ((count = input.read(buffer)) != -1) {
                current.offset += count;
                if (current.cancelled || current.offset > MAX_ARCHIVE) throw new IOException("MTA download ended");
                output.write(buffer, 0, count);
                long now = SystemClock.elapsedRealtime();
                if (now - last > 120) {
                    last = now;
                    events.accept(current.event("progress"));
                }
            }
        }
    }

    private void extract(Incoming current, File archive, long expected) throws Exception {
        java.util.ArrayList<QuickTransferStore.Pending> pending = new java.util.ArrayList<>();
        byte[] buffer = new byte[65536];
        long size = 0;
        try (ZipFile zip = new ZipFile(archive)) {
            Enumeration<? extends ZipEntry> entries = zip.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                if (entry.isDirectory()) continue;
                long length = entry.getSize();
                if (length < 0 || length > QuickTransferStore.MAX_BYTES - size
                        || pending.size() >= current.count || current.cancelled) throw new IOException("Invalid MTA archive");
                size += length;
                if (size > expected) throw new IOException("MTA archive exceeds size declared");
                String path = entry.getName();
                String name = QuickTransferStore.name(path.substring(path.lastIndexOf('/') + 1));
                String type = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(
                    name.substring(name.lastIndexOf('.') + 1).toLowerCase(java.util.Locale.ROOT));
                QuickTransferStore.Pending file = history.new Pending(name, type == null ? "" : type, length);
                pending.add(file);
                CRC32 crc = new CRC32();
                try (InputStream input = zip.getInputStream(entry)) {
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        if (current.cancelled) throw new IOException("MTA transfer stopped");
                        file.append(buffer, count);
                        crc.update(buffer, 0, count);
                    }
                }
                if (entry.getCrc() != crc.getValue()) throw new IOException("MTA archive checksum mismatch");
            }
            if (pending.size() != current.count || size != expected || current.cancelled) {
                throw new IOException("MTA archive did not match the file offer");
            }
            for (QuickTransferStore.Pending file : pending) {
                events.accept(current.event("received").put("file", file.finish().info()));
            }
        } finally {
            for (QuickTransferStore.Pending file : pending) file.abort();
        }
    }

    synchronized void send(String peer, List<QuickTransferStore.Item> files, Consumer<Exception> done) throws IOException {
        if (stopped || sending) throw new IOException("Another MTA transfer is active");
        sending = true;
        uploads.execute(() -> {
            Exception error = null;
            try { send(peer, files); }
            catch (Exception failure) { error = failure; }
            finally {
                synchronized (this) { sending = false; }
                done.accept(error);
            }
        });
    }

    private void send(String peer, List<QuickTransferStore.Item> files) throws Exception {
        File archive = File.createTempFile("mta-", ".zip", context.getCacheDir());
        try {
            long size = archive(files, archive);
            if (stopped) throw new IOException("Transfer stopped");
            try (AndroidMtaRadio.Client bluetooth = radio.connect(peer)) {
                activeClient = bluetooth;
                JSONObject state = new JSONObject(new String(bluetooth.state(), StandardCharsets.UTF_8));
                if (state.optInt("state", 1) != 0) throw new IOException("Nearby device is busy");
                KeyPair local = newIdentity();
                byte[] key = negotiateKey(local, state.getString("key"));
                String mime = files.size() == 1 ? files.get(0).type : "*/*";
                SendServer server = new SendServer(peer, archive, files.get(0).name, files.size(), size, mime);
                activeServer = server;
                try {
                    server.makeSecure(new MtaTls().getSocketFactory(), Build.VERSION.SDK_INT >= 29
                        ? new String[] {"TLSv1.3", "TLSv1.2"} : new String[] {"TLSv1.2"});
                    server.start(90000, true);
                    JSObject identity = new JSObject()
                        .put("key", Base64.encodeToString(local.getPublic().getEncoded(), Base64.NO_WRAP))
                        .put("version", encrypt(key, "10014")).put("pv", 4).put("isFast", 0)
                        .put("number", encrypt(key, String.valueOf(files.size()))).put("type", encrypt(key, mime))
                        .put("device_name", encrypt(key, name)).put("random_code", encrypt(key, ""));
                    bluetooth.write(identity.toString().getBytes(StandardCharsets.UTF_8));
                    byte[] route = new JSObject().put("wlan", "wlan")
                        .put("ip", encrypt(key, address)).put("port", encrypt(key, String.valueOf(server.getListeningPort())))
                        .toString().getBytes(StandardCharsets.UTF_8);
                    long deadline = SystemClock.elapsedRealtime() + 40000;
                    while (!stopped && !server.connected.isDone() && SystemClock.elapsedRealtime() < deadline) {
                        bluetooth.write(route);
                        try { server.connected.get(1500, TimeUnit.MILLISECONDS); }
                        catch (java.util.concurrent.TimeoutException ignored) { }
                    }
                    if (stopped || !server.connected.isDone()) throw new IOException("Nearby device did not connect");
                    server.result.get(10, TimeUnit.MINUTES);
                } finally {
                    server.cancel();
                    activeServer = null;
                }
            } finally { activeClient = null; }
        } finally { archive.delete(); }
    }

    private long archive(List<QuickTransferStore.Item> files, File archive) throws IOException {
        byte[] buffer = new byte[65536];
        Set<String> names = new HashSet<>();
        long total = 0;
        try (ZipOutputStream zip = new ZipOutputStream(new FileOutputStream(archive))) {
            for (QuickTransferStore.Item file : files) {
                if (stopped || file.size > QuickTransferStore.MAX_BYTES - total) throw new IOException("Transfer stopped or too large");
                CRC32 crc = new CRC32();
                try (InputStream input = new BufferedInputStream(new FileInputStream(file.content))) {
                    for (int count; (count = input.read(buffer)) != -1;) {
                        if (stopped) throw new IOException("Transfer stopped");
                        crc.update(buffer, 0, count);
                    }
                }
                String name = file.name;
                for (int i = 2; !names.add(name); i++) {
                    int dot = file.name.lastIndexOf('.');
                    name = dot <= 0 ? file.name + " (" + i + ")"
                        : file.name.substring(0, dot) + " (" + i + ")" + file.name.substring(dot);
                }
                ZipEntry entry = new ZipEntry(name);
                entry.setMethod(ZipEntry.STORED);
                entry.setCrc(crc.getValue());
                entry.setSize(file.size);
                zip.putNextEntry(entry);
                try (InputStream input = new FileInputStream(file.content)) {
                    for (int count; (count = input.read(buffer)) != -1;) {
                        if (stopped) throw new IOException("Transfer stopped");
                        zip.write(buffer, 0, count);
                    }
                }
                zip.closeEntry();
                total += file.size;
            }
        }
        return total;
    }

    private final class SendServer extends NanoWSD {
        private final File archive;
        private final String peer, task = UUID.randomUUID().toString().replace("-", "");
        private final JSObject offer;
        private final CompletableFuture<String> connected = new CompletableFuture<>();
        private final CompletableFuture<Void> result = new CompletableFuture<>();
        private volatile boolean offered;
        private final java.util.concurrent.atomic.AtomicBoolean servingFile = new java.util.concurrent.atomic.AtomicBoolean();
        private volatile boolean downloaded, accepted;

        private volatile WebSocket active;

        SendServer(String peer, File archive, String firstFile, int count, long size, String mime) {
            super(address, 0);
            this.archive = archive;
            this.peer = peer;
            offer = new JSObject().put("id", task).put("senderId", task.substring(0, 12)).put("senderName", name)
                .put("fileName", firstFile).put("fileCount", count).put("number", String.valueOf(count))
                .put("totalSize", size).put("mimeType", mime).put("wlan", true);
        }

        void cancel() {
            result.completeExceptionally(new IOException("MTA session ended"));
            stop();
        }

        @Override public Response serve(IHTTPSession request) {
            try {
                String ip = request.getRemoteIpAddress();
                if (!sameLan(ip) || !"GET".equals(request.getMethod().name()) || request.getHeaders().containsKey("origin")) {
                    return newFixedLengthResponse(Response.Status.FORBIDDEN, MIME_PLAINTEXT, "");
                }
                if (isWebsocketRequested(request) && !"/websocket".equals(request.getUri())) {
                    return newFixedLengthResponse(Response.Status.NOT_FOUND, MIME_PLAINTEXT, "");
                }
                return super.serve(request);
            } catch (Exception error) {
                return newFixedLengthResponse(Response.Status.FORBIDDEN, MIME_PLAINTEXT, "");
            }
        }

        @Override protected Response serveHttp(IHTTPSession request) {
            try {
                List<String> ids = request.getParameters().get("taskId");
                if (!offered || !"/download".equals(request.getUri()) || active == null || !connected.getNow("").equals(request.getRemoteIpAddress())
                        || ids == null || ids.size() != 1 || !task.equals(ids.get(0))) {
                    return newFixedLengthResponse(Response.Status.FORBIDDEN, MIME_PLAINTEXT, "");
                }
                if (!servingFile.compareAndSet(false, true)) {
                    return newFixedLengthResponse(Response.Status.CONFLICT, MIME_PLAINTEXT, "");
                }
                InputStream stream = new FilterInputStream(new FileInputStream(archive)) {
                    long offset, last;
                    @Override public int read(byte[] bytes, int start, int count) throws IOException {
                        int read = super.read(bytes, start, count);
                        if (read > 0) {
                            offset += read;
                            long now = SystemClock.elapsedRealtime();
                            if (offset == archive.length()) {
                                downloaded = true;
                                if (accepted) result.complete(null);
                            }
                            if (now - last > 120 || downloaded) {
                                last = now;
                                events.accept(new JSObject().put("kind", "sending").put("id", peer)
                                    .put("size", archive.length()).put("offset", offset));
                            }
                        }
                        return read;
                    }
                    @Override public void close() throws IOException {
                        try { super.close(); }
                        finally { if (!downloaded) servingFile.set(false); }
                    }
                };
                Response response = newFixedLengthResponse(Response.Status.OK, "application/zip", stream, archive.length());
                response.addHeader("Cache-Control", "no-store");
                return response;
            } catch (Exception error) {
                servingFile.set(false);
                return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, MIME_PLAINTEXT, "");
            }
        }

        @Override protected WebSocket openWebSocket(IHTTPSession request) {
            return new Connection(request);
        }

        private final class Connection extends WebSocket {
            private final String ip;
            private boolean versionSent;

            Connection(IHTTPSession request) { super(request); ip = request.getRemoteIpAddress(); }

            @Override protected void onOpen() {
                synchronized (SendServer.this) {
                    if (active != null || !connected.complete(ip)) {
                        try { close(WebSocketFrame.CloseCode.PolicyViolation, "Transfer active", false); }
                        catch (IOException ignored) { }
                        return;
                    }
                    active = this;
                }
                try {
                    send("action:0:wlanBandwidth?{}");
                    handshake.schedule(this::probe, 120, TimeUnit.MILLISECONDS);
                    handshake.schedule(() -> {
                        try { version(); } catch (IOException ignored) { }
                    }, 3500, TimeUnit.MILLISECONDS);
                } catch (Exception error) { result.completeExceptionally(error); }
            }

            private void probe() {
                int port = getListeningPort() + 1;
                if (port > 65535 || result.isDone()) return;
                try (DatagramSocket socket = new DatagramSocket(new InetSocketAddress(address, 0))) {
                    byte[] bytes = new byte[1400];
                    DatagramPacket packet = new DatagramPacket(bytes, bytes.length, InetAddress.getByName(ip), port);
                    for (int i = 0; i < 360 && !result.isDone() && !stopped; i++) {
                        socket.send(packet);
                        if (i % 8 == 7) Thread.sleep(1);
                    }
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                } catch (IOException ignored) { }
            }

            private synchronized void version() throws IOException {
                if (versionSent) return;
                versionSent = true;
                send("action:1:versionNegotiation?{\"versions\":[1],\"version\":1}");
            }

            @Override protected void onMessage(WebSocketFrame frame) {
                if (active != this) return;
                try {
                    if (frame.getOpCode() != WebSocketFrame.OpCode.Text) throw new IOException("Invalid MTA message");
                    Message message = new Message(frame.getTextPayload());
                    if ("ack".equals(message.kind) && "wlanBandwidth".equals(message.action)) {
                        version();
                    } else if ("ack".equals(message.kind) && "versionNegotiation".equals(message.action) && !offered) {
                        offered = true;
                        send("action:2:sendRequest?" + offer);
                    } else if ("action".equals(message.kind)) {
                        send(message.ack(message.body));
                        if ("status".equals(message.action) && offered) {
                            if (new JSONObject(message.body).optInt("type") == 1) {
                                accepted = true;
                                if (downloaded) result.complete(null);
                            } else {
                                result.completeExceptionally(new IOException("Nearby device declined or reported a failed transfer"));
                            }
                        }
                    }
                } catch (Exception error) { result.completeExceptionally(error); }
            }

            @Override protected void onClose(WebSocketFrame.CloseCode code, String reason, boolean remote) {
                if (active == this) result.completeExceptionally(new IOException("Nearby device disconnected"));
            }

            @Override protected void onException(IOException error) {
                if (active == this) result.completeExceptionally(error);
            }

            @Override protected void onPong(WebSocketFrame frame) { }
        }
    }

    private static KeyPair newIdentity() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        return generator.generateKeyPair();
    }

    private static byte[] negotiateKey(KeyPair identity, String peer) throws Exception {
        byte[] publicKey = Base64.decode(peer, Base64.DEFAULT);
        if (publicKey.length > 160) throw new IOException("Invalid MTA public key");
        KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
        agreement.init(identity.getPrivate());
        agreement.doPhase(KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(publicKey)), true);
        return Arrays.copyOf(Base64.encode(agreement.generateSecret(), Base64.NO_WRAP), 16);
    }

    private static String encrypt(byte[] key, String value) throws Exception {
        return Base64.encodeToString(cipher(key, Cipher.ENCRYPT_MODE).doFinal(value.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
    }

    private static String decrypt(byte[] key, String value) throws Exception {
        return new String(cipher(key, Cipher.DECRYPT_MODE).doFinal(Base64.decode(value, Base64.DEFAULT)), StandardCharsets.UTF_8);
    }

    private static Cipher cipher(byte[] key, int direction) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
        cipher.init(direction, new SecretKeySpec(key, "AES"), new IvParameterSpec(IV));
        return cipher;
    }

    private static OkHttpClient clientFor(String host) throws Exception {
        // MTA advertises a LAN address through its BLE handshake and uses an ephemeral certificate.
        // Pin the certificate from the control channel for the rest of this transfer.
        AtomicReference<byte[]> observed = new AtomicReference<>();
        X509TrustManager trust = new X509TrustManager() {
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            @Override public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                throw new CertificateException("Client authentication is not used");
            }
            @Override public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                if (chain == null || chain.length == 0) throw new CertificateException("Missing MTA certificate");
                chain[0].checkValidity();
                byte[] certificate = chain[0].getEncoded();
                observed.compareAndSet(null, certificate);
                if (!MessageDigest.isEqual(observed.get(), certificate)) throw new CertificateException("MTA peer certificate changed");
            }
        };
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new X509TrustManager[] { trust }, null);
        return new OkHttpClient.Builder().proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false)
            .connectTimeout(7, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS)
            .sslSocketFactory(tls.getSocketFactory(), trust).hostnameVerifier((requested, session) -> host.equals(requested)).build();
    }
}
