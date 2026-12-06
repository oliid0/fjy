package com.fcjy.fcboard;

import android.content.Context;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.SystemClock;
import com.airplay.util.LocalSendTls;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import fi.iki.elonen.NanoHTTPD;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.MulticastSocket;
import java.net.NetworkInterface;
import java.net.Proxy;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import javax.net.ssl.SSLContext;
import javax.net.ssl.X509TrustManager;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import org.json.JSONObject;

/** LocalSend v2 discovery and upload API, scoped to one local interface. */
final class LocalSendTransfer extends NanoHTTPD {
    private static final int PORT = 53317;
    private static final String GROUP = "224.0.0.167";
    private static final String API = "/api/localsend/v2/";
    private static final long PEER_TTL = 45000;
    private static final MediaType JSON = MediaType.get("application/json");
    private static final byte[] EMPTY = new byte[0];
    private final Inet4Address binding;
    private final NetworkInterface link;
    private final int prefix;
    private static final class Identity {
        static final LocalSendTls TLS = new LocalSendTls();
        static final String FINGERPRINT = fingerprint(TLS.getCertificate());
    }
    private final Context context;
    private final QuickTransferStore store;
    private final Consumer<JSObject> events;
    private final ScheduledExecutorService discovery = Executors.newScheduledThreadPool(2);
    private final java.util.concurrent.ExecutorService sender = Executors.newSingleThreadExecutor();
    private final Map<String, Peer> peers = new ConcurrentHashMap<>();
    private final java.util.Set<String> registering = ConcurrentHashMap.newKeySet();
    private final OkHttpClient http = new OkHttpClient.Builder().proxy(Proxy.NO_PROXY)
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .connectTimeout(4, TimeUnit.SECONDS).readTimeout(75, TimeUnit.SECONDS).writeTimeout(30, TimeUnit.SECONDS).build();
    private WifiManager.MulticastLock lock;
    private MulticastSocket udp;
    private volatile Incoming incoming;
    private volatile okhttp3.Call activeSend;
    private volatile boolean stopped;
    private volatile boolean receiving;
    private boolean sending;

    private static final class Peer {
        final String id, name, address, protocol;
        final int port;
        final long seen = SystemClock.elapsedRealtime();

        Peer(String id, String name, String address, String protocol, int port) {
            this.id = id;
            this.name = name;
            this.address = address;
            this.protocol = protocol;
            this.port = port;
        }
    }

    private static final class Upload {
        final String name, type, token = UUID.randomUUID().toString(), checksum;
        final long size;
        boolean started;
        Upload(String name, String type, long size, String checksum) {
            this.name = name;
            this.type = type;
            this.size = size;
            this.checksum = checksum;
        }
    }

    private static final class Incoming {
        final String id = UUID.randomUUID().toString();
        final String address;
        final Map<String, Upload> files;
        final CompletableFuture<Boolean> decision = new CompletableFuture<>();
        final long size;
        long offset;
        int completed;
        long reported;
        volatile long activity = SystemClock.elapsedRealtime();

        Incoming(String address, Map<String, Upload> files, long size) {
            this.address = address;
            this.files = files;
            this.size = size;
        }
    }

    LocalSendTransfer(Context context, String ip, QuickTransferStore store, Consumer<JSObject> events) throws Exception {
        super(ip, 0);
        this.context = context;
        this.store = store;
        this.events = events;
        binding = (Inet4Address) InetAddress.getByName(ip);
        link = NetworkInterface.getByInetAddress(binding);
        if (link == null) throw new IOException("Local network is unavailable");
        prefix = link.getInterfaceAddresses().stream().filter(address -> binding.equals(address.getAddress()))
            .mapToInt(address -> address.getNetworkPrefixLength()).findFirst().orElse(24);
    }

    void open() throws Exception {
        start(20000, true);
        WifiManager wifi = context.getApplicationContext().getSystemService(WifiManager.class);
        if (wifi != null) {
            lock = wifi.createMulticastLock("fcboard-localsend");
            lock.setReferenceCounted(false);
            lock.acquire();
        }
        udp = new MulticastSocket(null);
        udp.setReuseAddress(true);
        udp.bind(new InetSocketAddress(PORT));
        udp.setNetworkInterface(link);
        udp.setTimeToLive(1);
        udp.joinGroup(new InetSocketAddress(GROUP, PORT), link);
        discovery.execute(this::discover);
        discovery.scheduleAtFixedRate(() -> {
            announce(true);
            long now = SystemClock.elapsedRealtime();
            peers.values().removeIf(peer -> now - peer.seen > PEER_TTL);
            Incoming current = incoming;
            if (current != null && now - current.activity > 80000) end(current, "error");
        }, 0, 10, TimeUnit.SECONDS);
    }

    private JSObject info() {
        return new JSObject().put("alias", "Fcboard · " + Build.MODEL).put("version", "2.2")
            .put("deviceModel", Build.MODEL).put("deviceType", "mobile").put("fingerprint", Identity.FINGERPRINT)
            .put("protocol", "http").put("port", getListeningPort()).put("download", false);
    }

    private void announce(boolean responseRequested) {
        try {
            byte[] bytes = info().put("announce", responseRequested).toString().getBytes(StandardCharsets.UTF_8);
            udp.send(new DatagramPacket(bytes, bytes.length, InetAddress.getByName(GROUP), PORT));
        } catch (IOException ignored) { }
    }

    private boolean onLink(InetAddress address) {
        if (!(address instanceof Inet4Address) || address.isAnyLocalAddress() || address.isLoopbackAddress()
                || address.isMulticastAddress() || prefix < 1 || prefix > 32) return false;
        byte[] local = binding.getAddress(), remote = address.getAddress();
        for (int index = 0; index < prefix; index++) {
            if (((local[index / 8] ^ remote[index / 8]) & (128 >> (index % 8))) != 0) return false;
        }
        return true;
    }

    private Peer remember(JSONObject info, String address) {
        if (info == null) return null;
        String id = info.optString("fingerprint").toLowerCase(Locale.ROOT);
        String version = info.optString("version");
        String protocol = info.optString("protocol", "https");
        int port = info.optInt("port", 0);
        if (id.equals(Identity.FINGERPRINT) || id.isEmpty() || id.length() > 128 || !version.startsWith("2.")
                || port < 1 || port > 65535 || !("http".equals(protocol) || ("https".equals(protocol) && id.matches("[a-f0-9]{64}")))) return null;
        if (peers.size() >= 128 && !peers.containsKey(id)) return null;
        Peer peer = new Peer(id, QuickTransferStore.name(info.optString("alias", "LocalSend")), address, protocol, port);
        Peer previous = peers.putIfAbsent(id, peer);
        if (previous != null && "https".equals(previous.protocol) && !"https".equals(protocol)) return null;
        if (previous != null) peers.replace(id, previous, peer);
        return peer;
    }

    private void discover() {
        byte[] buffer = new byte[8192];
        while (!stopped) {
            try {
                DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                udp.receive(packet);
                if (!onLink(packet.getAddress())) continue;
                JSONObject info = new JSONObject(new String(buffer, 0, packet.getLength(), StandardCharsets.UTF_8));
                Peer peer = remember(info, packet.getAddress().getHostAddress());
                if (peer != null && (info.optBoolean("announce") || info.optBoolean("announcement")) &&
                        registering.size() < 8 && registering.add(peer.id)) {
                    discovery.execute(() -> register(peer));
                }
            } catch (Exception ignored) { }
        }
    }

    private void register(Peer peer) {
        try {
            HttpUrl url = new HttpUrl.Builder().scheme(peer.protocol).host(peer.address).port(peer.port)
                .encodedPath(API + "register").build();
            Request request = new Request.Builder().url(url).post(RequestBody.create(info().toString(), JSON)).build();
            try (okhttp3.Response response = client(peer).newCall(request).execute()) {
                if (response.isSuccessful()) return;
            }
        } catch (Exception ignored) {
        } finally {
            registering.remove(peer.id);
        }
        if (!stopped) announce(false);
    }

    void receive(boolean enabled) {
        receiving = enabled;
        Incoming current = incoming;
        if (!enabled && current != null) end(current, "cancelled");
    }

    JSArray peers() {
        JSArray result = new JSArray();
        for (Peer peer : peers.values()) {
            result.put(new JSObject().put("id", peer.id).put("name", peer.name).put("protocol", "LocalSend"));
        }
        return result;
    }

    @Override public Response serve(IHTTPSession request) {
        try {
            if (stopped || request.getHeaders().containsKey("origin") ||
                    !onLink(InetAddress.getByName(request.getRemoteIpAddress()))) return empty(Response.Status.FORBIDDEN);
            if (request.getMethod() == Method.GET && request.getUri().equals(API + "info")) {
                return json(info());
            }
            if (request.getMethod() != Method.POST) return empty(Response.Status.NOT_FOUND);
            switch (request.getUri()) {
                case API + "register":
                    remember(readJson(request), request.getRemoteIpAddress());
                    return json(info());
                case API + "prepare-upload": return prepare(request);
                case API + "upload": return upload(request);
                case API + "cancel":
                    Incoming current = incoming;
                    if (matches(current, request)) end(current, "cancelled");
                    return empty(Response.Status.OK);
                default: return empty(Response.Status.NOT_FOUND);
            }
        } catch (Exception error) {
            return empty(Response.Status.BAD_REQUEST);
        }
    }

    private Response prepare(IHTTPSession request) throws Exception {
        if (!receiving) return empty(Response.Status.FORBIDDEN);
        if (incoming != null) return empty(Response.Status.CONFLICT);
        JSONObject value = readJson(request);
        JSONObject details = value.getJSONObject("info");
        JSONObject files = value.getJSONObject("files");
        if (files.length() < 1 || files.length() > QuickTransferStore.MAX_FILES) return empty(Response.Status.BAD_REQUEST);
        Map<String, Upload> uploads = new LinkedHashMap<>();
        JSONObject tokens = new JSONObject();
        JSArray names = new JSArray();
        long total = 0;
        for (java.util.Iterator<String> keys = files.keys(); keys.hasNext();) {
            String id = keys.next();
            if (id.isEmpty() || id.length() > 128) return empty(Response.Status.BAD_REQUEST);
            JSONObject file = files.getJSONObject(id);
            long size = file.getLong("size");
            if (size < 0 || size > QuickTransferStore.MAX_BYTES - total) return empty(Response.Status.BAD_REQUEST);
            String name = QuickTransferStore.name(file.getString("fileName"));
            String type = QuickTransferStore.type(file.optString("fileType"));
            String sha = file.isNull("sha256") ? "" : file.optString("sha256");
            if (!sha.isEmpty() && !sha.matches("[a-fA-F0-9]{64}")) return empty(Response.Status.BAD_REQUEST);
            Upload upload = new Upload(name, type, size, sha);
            uploads.put(id, upload);
            tokens.put(id, upload.token);
            names.put(new JSObject().put("name", name).put("type", type).put("size", size).put("id", id));
            total += size;
        }
        Incoming current = new Incoming(request.getRemoteIpAddress(), uploads, total);
        synchronized (this) {
            if (stopped || !receiving) return empty(Response.Status.FORBIDDEN);
            if (incoming != null) return empty(Response.Status.CONFLICT);
            incoming = current;
        }
        remember(details, current.address);
        events.accept(event("offer", current).put("name", QuickTransferStore.name(details.optString("alias", "LocalSend")))
            .put("files", names));
        try {
            if (current.decision.get(55, TimeUnit.SECONDS) && incoming == current) {
                current.activity = SystemClock.elapsedRealtime();
                events.accept(event("progress", current));
                return json(new JSONObject().put("sessionId", current.id).put("files", tokens));
            }
        } catch (Exception ignored) { }
        end(current, "cancelled");
        return empty(Response.Status.FORBIDDEN);
    }

    boolean answer(String id, boolean accepted) {
        Incoming current = incoming;
        return current != null && current.id.equals(id) && current.decision.complete(accepted);
    }

    private boolean matches(Incoming current, IHTTPSession request) {
        List<String> ids = request.getParameters().get("sessionId");
        return current != null && current.address.equals(request.getRemoteIpAddress()) &&
            ids != null && ids.size() == 1 && current.id.equals(ids.get(0));
    }

    private Response upload(IHTTPSession request) throws Exception {
        Incoming current = incoming;
        if (!matches(current, request) || !current.decision.getNow(false)) return empty(Response.Status.FORBIDDEN);
        List<String> ids = request.getParameters().get("fileId");
        List<String> tokens = request.getParameters().get("token");
        Upload item = ids != null && ids.size() == 1 ? current.files.get(ids.get(0)) : null;
        if (item == null || tokens == null || tokens.size() != 1 || !item.token.equals(tokens.get(0))) {
            return empty(Response.Status.FORBIDDEN);
        }
        synchronized (current) {
            if (item.started) return empty(Response.Status.CONFLICT);
            item.started = true;
        }
        QuickTransferStore.Pending output = null;
        try {
            output = store.new Pending(item.name, item.type, item.size);
            QuickTransferStore.Pending pending = output;
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            body(request, item.size, (bytes, count) -> {
                if (incoming != current) throw new IOException("Transfer cancelled");
                pending.append(bytes, count);
                digest.update(bytes, 0, count);
                synchronized (current) {
                    current.offset += count;
                    current.activity = SystemClock.elapsedRealtime();
                    if (current.activity - current.reported >= 100) {
                        current.reported = current.activity;
                        events.accept(event("progress", current));
                    }
                }
            }, true);
            if (!item.checksum.isEmpty() && !item.checksum.equalsIgnoreCase(hex(digest.digest()))) {
                end(current, "error");
                return newFixedLengthResponse(new Response.IStatus() {
                    @Override public int getRequestStatus() { return 422; }
                    @Override public String getDescription() { return "422 Unprocessable Entity"; }
                }, MIME_PLAINTEXT, "");
            }
            synchronized (this) {
                if (incoming != current) throw new IOException("Transfer cancelled");
                QuickTransferStore.Item file = output.finish();
                events.accept(event("received", current).put("file", file.info()));
                if (++current.completed == current.files.size()) end(current, "done");
            }
            return empty(Response.Status.OK);
        } catch (Exception error) {
            end(current, "error");
            return empty(Response.Status.BAD_REQUEST);
        } finally {
            if (output != null) output.abort();
        }
    }

    private synchronized void end(Incoming current, String kind) {
        if (incoming != current) return;
        incoming = null;
        current.decision.complete(false);
        events.accept(event(kind, current));
    }

    private JSObject event(String kind, Incoming current) {
        return new JSObject().put("kind", kind).put("id", current.id).put("size", current.size)
            .put("offset", current.offset).put("count", current.files.size());
    }

    private interface Chunk { void write(byte[] bytes, int count) throws IOException; }

    private static void body(IHTTPSession request, long limit, Chunk target, boolean exact) throws IOException {
        String encoding = request.getHeaders().get("transfer-encoding");
        String length = request.getHeaders().get("content-length");
        boolean chunked = "chunked".equalsIgnoreCase(encoding);
        if ((encoding != null && !chunked) || (chunked && length != null)) throw new IOException("Invalid body framing");
        InputStream stream = request.getInputStream();
        long read = 0;
        byte[] buffer = new byte[65536];
        do {
            long remaining = chunked ? Long.parseLong(line(stream).split(";", 2)[0], 16)
                : length == null ? 0 : Long.parseLong(length);
            if (remaining < 0 || remaining > limit - read) throw new IOException("Body exceeds limit");
            if (chunked && remaining == 0) break;
            while (remaining > 0) {
                int count = stream.read(buffer, 0, (int)Math.min(remaining, buffer.length));
                if (count == -1) throw new EOFException();
                target.write(buffer, count);
                read += count;
                remaining -= count;
            }
            if (chunked && !line(stream).isEmpty()) throw new IOException("Invalid chunk boundary");
        } while (chunked);
        if (exact && read != limit) throw new IOException("Incomplete file");
    }

    private static String line(InputStream stream) throws IOException {
        StringBuilder line = new StringBuilder();
        while (line.length() < 128) {
            int value = stream.read();
            if (value == -1) throw new EOFException();
            if (value == 13) {
                if (stream.read() == 10) return line.toString();
                break;
            }
            line.append((char)value);
        }
        throw new IOException("Invalid chunk");
    }

    private static JSONObject readJson(IHTTPSession request) throws Exception {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        body(request, 256 * 1024, (bytes, size) -> output.write(bytes, 0, size), false);
        return new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
    }

    private static Response empty(Response.Status status) {
        Response response = newFixedLengthResponse(status, MIME_PLAINTEXT, "");
        response.addHeader("Connection", "close");
        return response;
    }

    private static Response json(JSONObject value) {
        Response response = newFixedLengthResponse(Response.Status.OK, "application/json; charset=utf-8", value.toString());
        response.addHeader("Connection", "close");
        return response;
    }

    synchronized void send(String id, List<QuickTransferStore.Item> files, String pin, Consumer<Exception> done) throws IOException {
        Peer peer = peers.get(id);
        if (stopped || sending || peer == null) throw new IOException("Device unavailable or another send is in progress");
        sending = true;
        sender.execute(() -> {
            Exception failure = null;
            try { send(peer, files, pin); }
            catch (Exception error) { failure = error; }
            finally {
                synchronized (this) { sending = false; }
                done.accept(failure);
            }
        });
    }

    private void send(Peer peer, List<QuickTransferStore.Item> files, String pin) throws Exception {
        OkHttpClient client = client(peer);
        HttpUrl base = new HttpUrl.Builder().scheme(peer.protocol).host(peer.address).port(peer.port).build();
        JSONObject manifest = new JSONObject();
        long size = 0;
        for (QuickTransferStore.Item file : files) {
            manifest.put(file.id, new JSONObject().put("id", file.id).put("fileName", file.name)
                .put("fileType", file.type).put("size", file.size));
            size += file.size;
        }
        HttpUrl.Builder prepare = base.resolve(API + "prepare-upload").newBuilder();
        if (!pin.isEmpty()) prepare.addQueryParameter("pin", pin);
        JSONObject reply;
        try (okhttp3.Response response = post(client, prepare.build(),
                RequestBody.create(new JSONObject().put("info", info()).put("files", manifest).toString(), JSON))) {
            if (response.code() == 401) throw new IOException("PIN_REQUIRED");
            if (response.code() == 204) return;
            if (!response.isSuccessful() || response.body() == null) throw new IOException("LocalSend HTTP " + response.code());
            if (!response.body().source().request(262145)) {
                reply = new JSONObject(response.body().string());
            } else throw new IOException("LocalSend response exceeds limit");
        }
        String session = reply.getString("sessionId");
        JSONObject tokens = reply.getJSONObject("files");
        if (tokens.length() == 0) throw new IOException("No files accepted");
        long sent = 0;
        try {
            for (QuickTransferStore.Item file : files) {
                if (!tokens.has(file.id)) continue;
                HttpUrl url = base.resolve(API + "upload").newBuilder().addQueryParameter("sessionId", session)
                    .addQueryParameter("fileId", file.id).addQueryParameter("token", tokens.getString(file.id)).build();
                long previous = sent, total = size;
                RequestBody body = new RequestBody() {
                    @Override public MediaType contentType() { return MediaType.get(file.type); }
                    @Override public long contentLength() { return file.size; }
                    @Override public void writeTo(okio.BufferedSink sink) throws IOException {
                        try (okio.Source source = okio.Okio.source(file.content)) {
                            okio.Buffer buffer = new okio.Buffer();
                            long offset = 0, reported = 0, count;
                            while ((count = source.read(buffer, 65536)) != -1) {
                                if (stopped) throw new IOException("Transfer stopped");
                                sink.write(buffer, count);
                                offset += count;
                                long now = SystemClock.elapsedRealtime();
                                if (now - reported >= 100 || offset == file.size) {
                                    reported = now;
                                    events.accept(new JSObject().put("kind", "sending").put("id", peer.id)
                                        .put("size", total).put("offset", previous + offset));
                                }
                            }
                        }
                    }
                };
                try (okhttp3.Response response = post(client, url, body)) {
                    if (!response.isSuccessful()) throw new IOException("LocalSend HTTP " + response.code());
                }
                sent += file.size;
            }
        } catch (Exception error) {
            if (!stopped) {
                HttpUrl cancel = base.resolve(API + "cancel").newBuilder().addQueryParameter("sessionId", session).build();
                try (okhttp3.Response ignored = post(client, cancel, RequestBody.create(EMPTY, null))) { }
                catch (Exception ignored) { }
            }
            throw error;
        }
    }

    private okhttp3.Response post(OkHttpClient client, HttpUrl url, RequestBody body) throws IOException {
        okhttp3.Call call = client.newCall(new Request.Builder().url(url).post(body).build());
        synchronized (this) {
            if (stopped) throw new IOException("Transfer stopped");
            activeSend = call;
        }
        return call.execute();
    }

    private OkHttpClient client(Peer peer) throws Exception {
        if ("http".equals(peer.protocol)) return http;
        X509TrustManager verifier = new X509TrustManager() {
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            @Override public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                throw new CertificateException("Client trust is not used");
            }
            @Override public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                if (chain == null || chain.length == 0 || !peer.id.equals(fingerprint(chain[0].getEncoded()))) {
                    throw new CertificateException("LocalSend fingerprint changed");
                }
                chain[0].checkValidity();
            }
        };
        SSLContext ssl = SSLContext.getInstance("TLS");
        ssl.init(Identity.TLS.getKeyManagers(), new X509TrustManager[] {verifier}, null);
        return http.newBuilder().sslSocketFactory(ssl.getSocketFactory(), verifier)
            .hostnameVerifier((host, session) -> peer.address.equals(host)).build();
    }

    private static String fingerprint(byte[] data) {
        try { return hex(MessageDigest.getInstance("SHA-256").digest(data)); }
        catch (java.security.NoSuchAlgorithmException error) { throw new IllegalStateException(error); }
    }

    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) {
            result.append(Character.forDigit((value & 255) >>> 4, 16));
            result.append(Character.forDigit(value & 15, 16));
        }
        return result.toString();
    }

    @Override public void stop() {
        stopped = true;
        Incoming current = incoming;
        if (current != null) end(current, "cancelled");
        okhttp3.Call call = activeSend;
        if (call != null) call.cancel();
        http.dispatcher().cancelAll();
        if (udp != null) udp.close();
        if (lock != null && lock.isHeld()) lock.release();
        discovery.shutdownNow();
        sender.shutdown();
        peers.clear();
        super.stop();
    }
}
