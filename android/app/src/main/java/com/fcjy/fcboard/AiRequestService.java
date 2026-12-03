package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class AiRequestService extends Service {
    static final int CHUNK = 1, COMPLETE = 2, FAILED = 3;
    static void writeText(DataOutputStream out, String text) throws IOException {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        out.writeInt(bytes.length);
        out.write(bytes);
    }
    static String readText(DataInputStream in, int maxBytes) throws IOException {
        int count = in.readInt();
        if (count < 0 || count > maxBytes) throw new IOException("Invalid AI message length");
        byte[] bytes = new byte[count];
        in.readFully(bytes);
        return new String(bytes, StandardCharsets.UTF_8);
    }

    // Reuse TLS connections across adjacent turns and Activity recreation while Android keeps this process cached.
    private static AIStreamTransport warm;
    private AIStreamTransport transport;
    private static final android.os.Handler idle = new android.os.Handler(android.os.Looper.getMainLooper());
    private static final Runnable release = () -> {
        if (warm != null) warm.close();
        warm = null;
    };
    @Override public void onCreate() {
        super.onCreate();
        idle.removeCallbacks(release);
        if (warm == null) warm = new AIStreamTransport();
        transport = warm;
    }
    private final ExecutorService readers = Executors.newCachedThreadPool();
    private final Map<String, Request> sessions = new HashMap<>();
    private final class Request extends IAiRequest.Stub {
        final String id;
        boolean cancelled;
        ParcelFileDescriptor socket;
        Request(String id) { this.id = id; }
        public synchronized void cancel() {
            cancelled = true;
            transport.cancel(id);
            if (socket != null) try { socket.close(); } catch (IOException ignored) { }
        }
        public synchronized void start(ParcelFileDescriptor channel, String endpoint, String authorization, String idempotencyKey) {
            socket = channel;
            if (cancelled) { cancel(); return; }
            readers.execute(() -> receive(channel, endpoint, authorization, idempotencyKey));
        }
        void receive(ParcelFileDescriptor channel, String endpoint, String authorization, String idempotencyKey) {
            try {
                DataOutputStream out = new DataOutputStream(new ParcelFileDescriptor.AutoCloseOutputStream(channel));
                String body;
                try (DataInputStream in = new DataInputStream(new ParcelFileDescriptor.AutoCloseInputStream(
                        ParcelFileDescriptor.dup(channel.getFileDescriptor())))) {
                    body = readText(in, 96_000_000);
                }
                AIStreamTransport.Callback callback = new AIStreamTransport.Callback() {
                    public void chunk(String text) {
                        try { out.writeByte(CHUNK); out.writeUTF(text); }
                        catch (IOException error) { cancel(); }
                    }
                    public void complete(int status, String data, boolean stream) {
                        try {
                            out.writeByte(COMPLETE); out.writeInt(status); out.writeBoolean(stream); writeText(out, data);
                        } catch (IOException ignored) { }
                        finally { cancel(); }
                    }
                    public void failed(Exception error) {
                        try { out.writeByte(FAILED); writeText(out, error.toString()); }
                        catch (IOException ignored) { }
                        finally { cancel(); }
                    }
                };
                synchronized (this) {
                    if (cancelled) return;
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Content-Type", "application/json");
                    headers.put("Authorization", authorization);
                    if (!idempotencyKey.isEmpty()) headers.put("Idempotency-Key", idempotencyKey);
                    try { transport.start(id, endpoint, headers, body, callback); }
                    catch (Exception error) { callback.failed(error); }
                }
            } catch (IOException error) { cancel(); }
        }
    }
    @Override public IBinder onBind(Intent intent) {
        String id = intent.getDataString();
        Request request = new Request(id);
        sessions.put(id, request);
        return request;
    }
    @Override public boolean onUnbind(Intent intent) {
        Request request = sessions.remove(intent.getDataString());
        if (request != null) request.cancel();
        return false;
    }
    @Override public void onDestroy() {
        for (Request request : sessions.values()) request.cancel();
        sessions.clear();
        readers.shutdown();
        idle.postDelayed(release, ModelPool.IDLE_MS);
        super.onDestroy();
    }
}
