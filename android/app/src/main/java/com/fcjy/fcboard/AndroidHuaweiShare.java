package com.fcjy.fcboard;

import android.content.Context;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.util.AtomicFile;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.MulticastSocket;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.interfaces.RSAPrivateCrtKey;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.RSAPublicKeySpec;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/** Android LAN discovery and Huawei session lifecycle, on the quick-transfer media service. */
final class AndroidHuaweiShare {
    static final String PEER = "huawei:";
    static final String REQUEST = "huawei-request:";
    private static final String TAG = "FcboardHuaweiShare";
    private final HuaweiDiscovery discovery;
    private final QuickTransferStore store;
    private final Consumer<JSObject> events;
    private final HuaweiShareSession.Identity identity;
    private final String name;
    private final WifiManager.MulticastLock multicast;
    private final MulticastSocket udp;
    private final ServerSocket tcp;
    private final Map<String, HuaweiDiscovery.Peer> peers = new LinkedHashMap<>();
    private final Map<InetAddress, Long> replies = new HashMap<>();
    private HuaweiShareSession incoming, outgoing;
    private Decision waiting;
    private volatile boolean receiving, discovering, closed;
    private volatile long announceAt;

    AndroidHuaweiShare(Context context, String address, int prefix, QuickTransferStore store,
                       Consumer<JSObject> events) throws Exception {
        discovery = new HuaweiDiscovery(address, prefix);
        this.store = store;
        this.events = events;
        name = QuickTransferStore.name("Fcboard · " + Build.MODEL);
        identity = new HuaweiShareSession.Identity(identity(context));
        WifiManager wifi = context.getApplicationContext().getSystemService(WifiManager.class);
        multicast = wifi == null ? null : wifi.createMulticastLock(TAG);
        MulticastSocket datagrams = new MulticastSocket(null);
        ServerSocket listener = new ServerSocket();
        try {
            if (multicast != null) multicast.acquire();
            datagrams.setReuseAddress(true);
            datagrams.setBroadcast(true);
            datagrams.bind(new InetSocketAddress(HuaweiDiscovery.PORT));
            datagrams.setSoTimeout(400);
            NetworkInterface network = NetworkInterface.getByInetAddress(discovery.local);
            if (network != null) {
                try {
                    datagrams.setNetworkInterface(network);
                    datagrams.joinGroup(new InetSocketAddress(discovery.group, HuaweiDiscovery.PORT), network);
                } catch (IOException failure) {
                    android.util.Log.d(TAG, "Huawei multicast unavailable; using LAN broadcast", failure);
                }
            }
            listener.bind(new InetSocketAddress(discovery.local, 0), 4);
        } catch (Exception failure) {
            datagrams.close();
            listener.close();
            if (multicast != null && multicast.isHeld()) multicast.release();
            throw failure;
        }
        udp = datagrams;
        tcp = listener;
        new Thread(this::discover, "FcboardHuaweiDiscovery").start();
        new Thread(this::accept, "FcboardHuaweiListen").start();
    }

    private static synchronized KeyPair identity(Context context) throws Exception {
        File path = new File(QuickTransferStore.directory(new File(context.getFilesDir(), "huawei-share")), "identity.pem");
        AtomicFile file = new AtomicFile(path);
        byte[] saved;
        try {
            if (path.length() > 8192) throw new IOException("Invalid Huawei Share identity file");
            saved = file.readFully();
        } catch (FileNotFoundException missing) {
            if (path.exists()) throw missing;
            saved = null;
        }
        if (saved != null) {
            if (saved.length > 8192) throw new IOException("Invalid Huawei Share identity file");
            String content = new String(saved, StandardCharsets.US_ASCII);
            byte[] der = Base64.getMimeDecoder().decode(content.replace("-----BEGIN PRIVATE KEY-----", "")
                .replace("-----END PRIVATE KEY-----", ""));
            KeyFactory factory = KeyFactory.getInstance("RSA");
            RSAPrivateCrtKey privateKey = (RSAPrivateCrtKey) factory.generatePrivate(new PKCS8EncodedKeySpec(der));
            if (privateKey.getModulus().bitLength() != 2048) throw new IOException("Invalid Huawei Share identity key");
            return new KeyPair(factory.generatePublic(new RSAPublicKeySpec(privateKey.getModulus(), privateKey.getPublicExponent())), privateKey);
        }
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        KeyPair pair = generator.generateKeyPair();
        FileOutputStream output = file.startWrite();
        try {
            output.write(("-----BEGIN PRIVATE KEY-----\n" + Base64.getMimeEncoder().encodeToString(pair.getPrivate().getEncoded())
                + "\n-----END PRIVATE KEY-----\n").getBytes(StandardCharsets.US_ASCII));
            file.finishWrite(output);
        } catch (IOException failure) {
            file.failWrite(output);
            throw failure;
        }
        return pair;
    }

    synchronized void configure(boolean receiving, boolean discovering) {
        if (closed) throw new IllegalStateException("Huawei Share stopped");
        if (this.receiving != receiving || this.discovering != discovering) announceAt = 0;
        this.receiving = receiving;
        this.discovering = discovering;
        if (!receiving) cancelIncoming();
        if (!discovering && outgoing != null) outgoing.close();
    }

    synchronized JSArray peers() {
        expire(System.nanoTime());
        JSArray result = new JSArray();
        if (discovering) for (HuaweiDiscovery.Peer peer : peers.values()) {
            result.put(new JSObject().put("id", peer.id).put("name", peer.name).put("protocol", "Huawei Share"));
        }
        return result;
    }

    private void expire(long now) {
        peers.values().removeIf(peer -> now - peer.seen > TimeUnit.SECONDS.toNanos(10));
        replies.values().removeIf(time -> now - time > TimeUnit.SECONDS.toNanos(2));
    }

    private void discover() {
        byte[] bytes = new byte[8193];
        while (!closed) {
            try {
                long now = System.nanoTime();
                if ((receiving || discovering) && now >= announceAt) {
                    announceAt = now + TimeUnit.MILLISECONDS.toNanos(1500);
                    byte[] packet = advertisement();
                    datagram(discovery.broadcast, packet);
                    datagram(discovery.group, packet);
                }
                DatagramPacket packet = new DatagramPacket(bytes, bytes.length);
                udp.receive(packet);
                if ((!receiving && !discovering) || packet.getPort() != HuaweiDiscovery.PORT) continue;
                HuaweiDiscovery.Peer peer = discovery.parse(java.util.Arrays.copyOf(bytes, packet.getLength()), packet.getAddress());
                boolean response;
                synchronized (this) {
                    expire(System.nanoTime());
                    peers.put(peer.id, peer);
                    while (peers.size() > 64) peers.remove(peers.keySet().iterator().next());
                    response = replies.putIfAbsent(peer.address, System.nanoTime()) == null;
                }
                if (peer.ack != null) datagram(peer.address, peer.ack);
                if (response) datagram(peer.address, advertisement());
            } catch (SocketTimeoutException ignored) {
                // Wake periodically to advertise mode changes and expire peers.
            } catch (Exception ignored) {
                if (closed) return;
            }
        }
    }

    private byte[] advertisement() throws Exception {
        return discovery.advertise(tcp.getLocalPort(), identity.discovery, name, !receiving);
    }

    private void datagram(InetAddress host, byte[] data) {
        try { udp.send(new DatagramPacket(data, data.length, host, HuaweiDiscovery.PORT)); }
        catch (IOException ignored) { }
    }

    private void accept() {
        while (!closed) {
            Socket socket;
            try {
                socket = tcp.accept();
            } catch (IOException ended) {
                return;
            }
            HuaweiDiscovery.Peer peer;
            HuaweiShareSession session;
            synchronized (this) {
                expire(System.nanoTime());
                peer = peers.values().stream().filter(found -> found.address.equals(socket.getInetAddress()))
                    .max(java.util.Comparator.comparingLong(found -> found.seen)).orElse(null);
                if (closed || !receiving || incoming != null || peer == null) {
                    try { socket.close(); } catch (IOException ignored) { }
                    continue;
                }
                session = new HuaweiShareSession(discovery.local, peer.address, identity, name);
                incoming = session;
            }
            new Thread(() -> receive(session, socket, peer), "FcboardHuaweiReceive").start();
        }
    }

    private void receive(HuaweiShareSession session, Socket socket, HuaweiDiscovery.Peer peer) {
        String id = REQUEST + UUID.randomUUID();
        Decision decision = new Decision(id);
        List<QuickTransferStore.Item> committed = new ArrayList<>();
        boolean done = false;
        try (Socket ignored = socket; HuaweiShareSession transfer = session) {
            done = transfer.receive(socket, offer -> {
                synchronized (this) {
                    if (!receiving || closed || incoming != session) return false;
                    decision.offer = offer;
                    waiting = decision;
                }
                events.accept(event("offer", id, peer.name, offer.count, offer.size, 0));
                boolean accepted = decision.reply.await(28, TimeUnit.SECONDS) && decision.accepted;
                synchronized (this) {
                    if (waiting == decision) waiting = null;
                }
                return accepted;
            }, store, offset -> {
                decision.offset = offset;
                events.accept(event("progress", id, peer.name, decision.offer.count, decision.offer.size, offset));
            }, committed);
            if (done) for (QuickTransferStore.Item item : committed) {
                events.accept(new JSObject().put("kind", "received").put("id", id).put("file", item.info()));
            }
        } catch (Exception failure) {
            if (decision.accepted && !closed) android.util.Log.d(TAG, "Huawei transfer did not complete", failure);
        } finally {
            synchronized (this) {
                if (waiting == decision) waiting = null;
                if (incoming == session) incoming = null;
            }
            if (!done) for (QuickTransferStore.Item item : committed) {
                try { store.delete(item.id); } catch (IOException ignored) { }
            }
            if (decision.offer != null) events.accept(event(done ? "done" : decision.accepted ? "error" : "cancelled",
                id, peer.name, decision.offer.count, decision.offer.size, decision.offset));
        }
    }

    synchronized boolean answer(String request, boolean accept) {
        if (waiting == null || !waiting.id.equals(request)) return false;
        waiting.accepted = accept;
        waiting.reply.countDown();
        waiting = null;
        return true;
    }

    synchronized void send(String id, List<QuickTransferStore.Item> files, Consumer<Exception> finish) throws IOException {
        expire(System.nanoTime());
        HuaweiDiscovery.Peer peer = peers.get(id);
        if (closed || !discovering || outgoing != null || peer == null) throw new IOException("Huawei Share device unavailable or busy");
        HuaweiShareSession session = new HuaweiShareSession(discovery.local, peer.address, identity, name);
        outgoing = session;
        new Thread(() -> {
            Exception error = null;
            try (HuaweiShareSession transfer = session) {
                long size = files.stream().mapToLong(file -> file.size).sum();
                transfer.send(peer.port, files, offset -> events.accept(event("sending", id, peer.name, files.size(), size, offset)));
            } catch (Exception failure) {
                error = failure;
            } finally {
                synchronized (this) {
                    if (outgoing == session) outgoing = null;
                }
                finish.accept(error);
            }
        }, "FcboardHuaweiSend").start();
    }

    synchronized void stop() {
        closed = true;
        cancelIncoming();
        if (outgoing != null) outgoing.close();
        udp.close();
        try { tcp.close(); } catch (IOException ignored) { }
        if (multicast != null && multicast.isHeld()) multicast.release();
    }

    private synchronized void cancelIncoming() {
        if (waiting != null) {
            waiting.reply.countDown();
            waiting = null;
        }
        if (incoming != null) incoming.close();
    }

    private static JSObject event(String kind, String id, String name, int count, long size, long offset) {
        return new JSObject().put("kind", kind).put("id", id).put("name", name).put("count", count)
            .put("size", size).put("offset", offset);
    }

    private static final class Decision {
        final String id;
        final CountDownLatch reply = new CountDownLatch(1);
        HuaweiShareSession.Offer offer;
        boolean accepted;
        long offset;

        Decision(String id) { this.id = id; }
    }
}
