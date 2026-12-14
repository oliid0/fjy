package com.fcjy.fcboard;

import java.io.IOException;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** Prepare HTTP bodies off the UI thread and let the existing dispatcher run concurrent calls. */
final class AiRequestClient {
    // Capacitor constructs the plugin on the launch thread. Initialize
    // HTTP/TLS on the single setup worker only when an AI request arrives.
    private volatile AIStreamTransport transport;
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();
    private final ThreadPoolExecutor setup = new ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(32), task -> new Thread(task, "board-ai-http-setup"));
    private boolean closed;

    AiRequestClient() {
        setup.allowCoreThreadTimeOut(true);
    }

    private final class Job {
        final String id;
        boolean cancelled;

        Job(String id) { this.id = id; }

        synchronized void cancel() {
            cancelled = true;
            if (transport != null) transport.cancel(id);
        }

        synchronized void start(String endpoint, Map<String, String> headers, String body,
                                AIStreamTransport.Callback callback) throws Exception {
            if (cancelled) throw new IOException("AI request cancelled");
            transport.start(id, endpoint, headers, body, callback);
        }
    }

    synchronized void start(String id, String endpoint, String authorization, String idempotencyKey,
                            String body, AIStreamTransport.Callback callback) throws IOException {
        if (closed || id == null || body == null || body.length() > 24_000_000 || jobs.size() >= 32) {
            throw new IOException("AI transport unavailable");
        }
        Job job = new Job(id);
        if (jobs.putIfAbsent(id, job) != null) throw new IOException("AI request is already active");
        try {
            setup.execute(() -> {
                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Type", "application/json");
                headers.put("Authorization", authorization);
                if (!idempotencyKey.isEmpty()) headers.put("Idempotency-Key", idempotencyKey);
                try {
                    if (transport == null) {
                        AIStreamTransport created = new AIStreamTransport();
                        synchronized (AiRequestClient.this) {
                            if (closed) {
                                created.close();
                                return;
                            }
                            transport = created;
                        }
                    }
                    job.start(endpoint, headers, body, new AIStreamTransport.Callback() {
                        @Override public void chunk(String text) { callback.chunk(text); }

                        @Override public void complete(int status, String data, boolean stream) {
                            jobs.remove(id, job);
                            callback.complete(status, data, stream);
                        }

                        @Override public void failed(Exception error) {
                            jobs.remove(id, job);
                            callback.failed(error);
                        }
                    });
                } catch (Exception error) {
                    jobs.remove(id, job);
                    callback.failed(error);
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException busy) {
            jobs.remove(id, job);
            throw new IOException("AI transport unavailable", busy);
        }
    }

    void cancel(String id) {
        Job job = id == null ? null : jobs.get(id);
        if (job != null) job.cancel();
    }

    synchronized void close() {
        closed = true;
        jobs.values().forEach(Job::cancel);
        setup.shutdownNow();
        if (transport != null) transport.close();
        jobs.clear();
    }
}
