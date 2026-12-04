package com.fcjy.fcboard;

import android.content.Context;
import android.os.ParcelFileDescriptor;
import java.io.*;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class AiRequestClient {
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();
    private final ExecutorService io = Executors.newFixedThreadPool(4);
    private boolean closed;
    private static final class Job {
        private boolean cancelled;
        private ParcelFileDescriptor socket;
        synchronized void attach(ParcelFileDescriptor value) throws IOException {
            if (cancelled) throw new IOException("AI request cancelled");
            socket = value;
        }
        synchronized void cancel() {
            cancelled = true;
            if (socket != null) {
                try { android.system.Os.shutdown(socket.getFileDescriptor(), android.system.OsConstants.SHUT_RDWR); }
                catch (Exception ignored) { }
            }
        }
    }
    synchronized void start(Context context, String id, String endpoint, String auth, String idempotencyKey, String body,
            AIStreamTransport.Callback callback) throws IOException {
        Job job = new Job();
        if (closed || id == null || body == null || body.length() > 24_000_000 ||
            jobs.size() >= 64 || jobs.putIfAbsent(id, job) != null) throw new IOException("AI transport unavailable");
        io.execute(() -> {
            synchronized (job) {
                if (job.cancelled) { jobs.remove(id, job); callback.failed(new IOException("AI request cancelled")); return; }
            }
            try (WorkerBinding binding = new WorkerBinding(context, AiRequestService.class)) {
                IAiRequest remote = IAiRequest.Stub.asInterface(binding.await());
                ParcelFileDescriptor[] pair = ParcelFileDescriptor.createSocketPair();
                try (ParcelFileDescriptor client = pair[0]; ParcelFileDescriptor service = pair[1]) {
                    job.attach(client);
                    remote.start(service, endpoint, auth, idempotencyKey);
                    service.close();
                    try (DataOutputStream out = new DataOutputStream(new ParcelFileDescriptor.AutoCloseOutputStream(
                            ParcelFileDescriptor.dup(client.getFileDescriptor())));
                         DataInputStream in = new DataInputStream(new ParcelFileDescriptor.AutoCloseInputStream(
                            ParcelFileDescriptor.dup(client.getFileDescriptor())))) {
                        AiRequestService.writeText(out, body);
                        while (true) {
                            int event = in.readUnsignedByte();
                            if (event == AiRequestService.CHUNK) callback.chunk(in.readUTF());
                            else if (event == AiRequestService.COMPLETE) {
                                int status = in.readInt();
                                boolean stream = in.readBoolean();
                                callback.complete(status, AiRequestService.readText(in, 128_000_000), stream);
                                break;
                            } else if (event == AiRequestService.FAILED) throw new IOException(AiRequestService.readText(in, 65536));
                            else throw new IOException("Unknown AI response");
                        }
                    }
                }
            } catch (Exception error) { callback.failed(error); }
            finally { jobs.remove(id, job); }
        });
    }
    void cancel(String id) { Job job = id == null ? null : jobs.get(id); if (job != null) job.cancel(); }
    synchronized void close() { closed = true; jobs.values().forEach(Job::cancel); io.shutdown(); }
}
