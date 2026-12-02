package com.fcjy.fcboard;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** No network, system TTS service or UI-thread inference. Playback stays with the narrator. */
@CapacitorPlugin(name = "FcboardOfflineTts")
public class OfflineTtsPlugin extends Plugin {
    private final ExecutorService worker = Executors.newFixedThreadPool(2, task -> new Thread(() -> {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
        task.run();
    }, "fcboard-offline-speech"));
    private static final class Job {
        volatile boolean cancelled;
        volatile ISpeechSynthesis remote;
        void cancel() {
            cancelled = true;
            ISpeechSynthesis service = remote;
            if (service != null) try { service.cancel(); } catch (android.os.RemoteException ignored) { }
        }
    }
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();
    private volatile boolean destroyed;

    @PluginMethod public void synthesize(PluginCall call) {
        String id = call.getString("id");
        final File output;
        try { output = SpeechSynthesisService.audioFile(getContext(), id); }
        catch (IllegalArgumentException error) { call.reject(error.getMessage()); return; }
        Job job = new Job();
        if (destroyed || jobs.size() >= 8 || jobs.putIfAbsent(id, job) != null) {
            call.reject("Speech request is unavailable"); return;
        }
        worker.execute(() -> {
            try (WorkerBinding binding = new WorkerBinding(getContext(), SpeechSynthesisService.class)) {
                job.remote = ISpeechSynthesis.Stub.asInterface(binding.await());
                if (job.cancelled || destroyed) throw new java.util.concurrent.CancellationException();
                job.remote.synthesize(id, call.getString("text"), call.getString("language"));
                if (job.cancelled || destroyed) throw new java.util.concurrent.CancellationException();
                call.resolve(new JSObject().put("path", android.net.Uri.fromFile(output).toString()));
            } catch (Exception error) {
                output.delete();
                call.reject("Offline speech synthesis failed: " + error.getMessage());
            } finally { jobs.remove(id, job); }
        });
    }

    @PluginMethod public void cancel(PluginCall call) {
        String id = call.getString("id");
        try {
            File output = SpeechSynthesisService.audioFile(getContext(), id);
            Job job = jobs.get(id);
            if (job != null) job.cancel();
            output.delete();
            call.resolve();
        } catch (IllegalArgumentException error) { call.reject(error.getMessage()); }
    }

    @Override protected void handleOnDestroy() {
        destroyed = true;
        jobs.values().forEach(Job::cancel);
        worker.shutdown();
    }
}
