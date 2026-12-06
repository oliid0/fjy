package com.fcjy.fcboard;

import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

@CapacitorPlugin(name = "FcboardSystemTts")
public final class SystemTtsPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, PluginCall> waiting = new LinkedHashMap<>();
    private TextToSpeech tts;
    private boolean ready, destroyed;
    private String engine;
    private long engineGeneration;
    private String active;
    private Runnable synthesisTimeout;
    private final Runnable connectionTimeout = () -> connected(TextToSpeech.ERROR);

    private Map<String, String> installedEngines() {
        PackageManager packages = getContext().getPackageManager();
        Map<String, String> engines = new LinkedHashMap<>();
        for (ResolveInfo service : packages.queryIntentServices(
            new Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), PackageManager.MATCH_DEFAULT_ONLY)) {
            if (service.serviceInfo != null) {
                engines.putIfAbsent(service.serviceInfo.packageName, service.loadLabel(packages).toString());
            }
        }
        return engines;
    }

    @PluginMethod public void listEngines(PluginCall call) {
        JSArray result = new JSArray();
        installedEngines().forEach((id, label) -> result.put(new JSObject().put("id", id).put("label", label)));
        call.resolve(new JSObject().put("engines", result));
    }

    @PluginMethod public void synthesize(PluginCall call) {
        String id = call.getString("id", "");
        String text = call.getString("text", "");
        String requested = call.getString("engine", "");
        if (!validId(id) || text.trim().isEmpty() || text.length() > TextToSpeech.getMaxSpeechInputLength()) {
            call.reject("Invalid TTS request");
            return;
        }
        if (!requested.isEmpty() && !installedEngines().containsKey(requested)) {
            call.reject("The selected system TTS engine is not installed", "TTS_UNAVAILABLE");
            return;
        }
        main.post(() -> {
            if (destroyed || waiting.size() >= 8 || waiting.containsKey(id)) {
                call.reject("System TTS unavailable");
                return;
            }
            waiting.put(id, call);
            startNext();
        });
    }

    private void connected(int status) {
        if (destroyed || tts == null || ready) return;
        main.removeCallbacks(connectionTimeout);
        if (status != TextToSpeech.SUCCESS) {
            tts.shutdown();
            tts = null;
            for (PluginCall request : waiting.values()) request.reject("System TTS unavailable", "TTS_UNAVAILABLE");
            waiting.clear();
            return;
        }
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) { }
            @Override public void onDone(String id) { main.post(() -> finish(id, null)); }
            @Override public void onError(String id) { main.post(() -> finish(id, "System TTS could not synthesize")); }
        });
        ready = true;
        startNext();
    }

    private void startNext() {
        if (destroyed || active != null || waiting.isEmpty()) return;
        Map.Entry<String, PluginCall> job = waiting.entrySet().iterator().next();
        String id = job.getKey();
        PluginCall call = job.getValue();
        String requested = call.getString("engine", "");
        if (tts == null || !requested.equals(engine)) {
            main.removeCallbacks(connectionTimeout);
            if (tts != null) tts.shutdown();
            ready = false;
            engine = requested;
            long generation = ++engineGeneration;
            tts = new TextToSpeech(getContext().getApplicationContext(), status -> main.post(() -> {
                if (generation == engineGeneration) connected(status);
            }), requested.isEmpty() ? null : requested);
            main.postDelayed(connectionTimeout, 7000);
            return;
        }
        if (!ready) return;
        active = id;
        String language = call.getString("language", "");
        Locale locale = language.isEmpty() ? Locale.getDefault() : Locale.forLanguageTag(language);
        if (tts.setLanguage(locale) < TextToSpeech.LANG_AVAILABLE) {
            finish(id, "The system TTS engine does not support " + locale.toLanguageTag());
            return;
        }
        File output = file(id);
        if (tts.synthesizeToFile(call.getString("text", ""), new Bundle(), output, id) != TextToSpeech.SUCCESS) {
            finish(id, "System TTS could not synthesize");
            return;
        }
        synthesisTimeout = () -> {
            tts.stop();
            finish(id, "System TTS timed out");
        };
        main.postDelayed(synthesisTimeout, 25000);
    }

    private void finish(String id, String error) {
        if (!id.equals(active)) return;
        if (synthesisTimeout != null) main.removeCallbacks(synthesisTimeout);
        synthesisTimeout = null;
        active = null;
        PluginCall call = waiting.remove(id);
        File output = file(id);
        if (call != null) {
            if (error == null && output.isFile() && output.length() > 44) {
                call.resolve(new JSObject().put("path", output.getAbsolutePath()));
            } else {
                output.delete();
                call.reject(error == null ? "System TTS returned no audio" : error);
            }
        }
        startNext();
    }

    @PluginMethod public void cancel(PluginCall call) {
        String id = call.getString("id", "");
        if (!validId(id)) { call.reject("Invalid TTS request"); return; }
        main.post(() -> {
            if (id.equals(active)) {
                tts.stop();
                finish(id, "System TTS cancelled");
            } else {
                PluginCall request = waiting.remove(id);
                if (request != null) request.reject("System TTS cancelled");
                startNext();
            }
            file(id).delete();
            call.resolve();
        });
    }

    @Override protected void handleOnDestroy() {
        main.post(() -> {
            destroyed = true;
            main.removeCallbacksAndMessages(null);
            if (tts != null) tts.shutdown();
            if (active != null) file(active).delete();
            active = null;
            for (PluginCall request : waiting.values()) request.reject("System TTS closed");
            waiting.clear();
        });
    }

    private File file(String id) { return new File(getContext().getCacheDir(), "system-tts-" + id + ".wav"); }
    private static boolean validId(String id) { return id.matches("[a-fA-F0-9-]{36}"); }
}
