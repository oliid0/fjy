package com.fcjy.fcboard;

import android.app.Activity;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.MediaType;
import okhttp3.MultipartBody;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

@CapacitorPlugin(name = "FcboardRecordingExport")
public class RecordingExportPlugin extends Plugin {
    private final ExecutorService worker = diskWorker("recording-export");
    private final ExecutorService captureWorker = diskWorker("recording-disk");
    private OkHttpClient transcription;

    private static ExecutorService diskWorker(String name) {
        return Executors.newSingleThreadExecutor(task -> new Thread(() -> {
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
            task.run();
        }, name));
    }

    private RecordingStorage storage() { return new RecordingStorage(getContext().getNoBackupFilesDir()); }

    @PluginMethod public void extractFrame(PluginCall call) {
        captureWorker.execute(() -> {
            try {
                long time = call.getData().optLong("time", -1);
                if (time < 0 || time > 24L * 60 * 60 * 1000) throw new IOException("Invalid recording time");
                File file = storedTrack(call.getData());
                if (file == null)
                    file = RecordingPackage.playbackTrack(getContext().getCacheDir(), call.getString("id"), false);
                if (file == null) throw new IOException("Recording video is unavailable");
                int size = FcboardApplication.constrainedDevice(getContext()) ? 640 : 960;
                try (WorkerBinding binding = new WorkerBinding(getContext(), RecordingFrameService.class)) {
                    String image = IRecordingFrame.Stub.asInterface(binding.await()).jpeg(file.getAbsolutePath(), time, size);
                    call.resolve(new JSObject().put("image", image));
                }
            } catch (Exception | OutOfMemoryError failure) {
                call.reject(failure.getMessage() == null ? "Unable to extract recording frame" : failure.getMessage());
            }
        });
    }

    @PluginMethod public void deleteStored(PluginCall call) {
        captureWorker.execute(() -> {
            try {
                storage().delete(call.getString("storedId"), call.getString("mime", ""));
                call.resolve();
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }

    @PluginMethod public void storedUri(PluginCall call) {
        captureWorker.execute(() -> {
            try {
                File item = storedTrack(call.getData());
                if (item == null) throw new IOException("Recording files are unavailable");
                call.resolve(new JSObject().put("uri", android.net.Uri.fromFile(item).toString()));
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }

    private File storedTrack(JSObject track) throws IOException {
        if (!track.has("storedId")) return null;
        return storage().open(track.optString("storedId"), track.optString("mime"), track.optLong("size", -1));
    }

    @PluginMethod public void transcribeStored(PluginCall call) {
        captureWorker.execute(() -> {
            try {
                File file = storedTrack(call.getData());
                if (file == null) throw new IOException("Recording files are unavailable");
                String mime = call.getString("mime", "");
                String filename = "recording" + RecordingStorage.extension(mime);
                RequestBody body = new MultipartBody.Builder().setType(MultipartBody.FORM)
                    .addFormDataPart("file", filename, RequestBody.create(file, MediaType.get(mime)))
                    .addFormDataPart("model", call.getString("model", ""))
                    .addFormDataPart("response_format", "verbose_json").build();
                Request.Builder request = new Request.Builder().url(call.getString("endpoint", "")).post(body);
                String key = call.getString("key", "");
                if (!key.isEmpty()) request.header("Authorization", "Bearer " + key);
                if (transcription == null) {
                    transcription = new OkHttpClient.Builder().callTimeout(180, TimeUnit.SECONDS).build();
                }
                transcription.newCall(request.build()).enqueue(new Callback() {
                    @Override public void onFailure(Call ignored, IOException error) { call.reject(error.getMessage(), error); }

                    @Override public void onResponse(Call ignored, Response response) {
                        try (Response result = response) {
                            if (result.body() == null || result.body().source().request(2_000_001)) {
                                throw new IOException("Invalid transcription response");
                            }
                            call.resolve(new JSObject().put("status", result.code()).put("data", result.body().string()));
                        } catch (IOException error) { call.reject(error.getMessage(), error); }
                    }
                });
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }

    private final Handler timer = new Handler(Looper.getMainLooper());
    private final java.util.Map<String, RecordingPackage> recordings = new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.Map<String, Runnable> shareExpirations = new java.util.HashMap<>();
    private String sharedId;
    private String savingId;
    private RecordingShareServer server;
    private boolean saving;
    private boolean closeAfterSave;

    private RecordingPackage current(PluginCall call) throws Exception {
        String id = call.getString("id");
        RecordingPackage item = id == null ? null : recordings.get(id);
        if (item == null) throw new Exception("Recording export session expired");
        return item;
    }
    private void clear(String id) {
        if (id == null) return;
        Runnable expiry = shareExpirations.remove(id);
        if (expiry != null) timer.removeCallbacks(expiry);
        if (id.equals(sharedId)) {
            if (server != null) { server.stop(); server = null; }
            sharedId = null;
        }
        if (id.equals(savingId) && saving) { closeAfterSave = true; return; }
        RecordingPackage item = recordings.remove(id);
        if (item != null) { try { item.close(); } catch (Exception ignored) {} }
    }
    private void clear() {
        for (String id : new java.util.ArrayList<>(recordings.keySet())) clear(id);
    }
    private void scheduleShareExpiry(String id) {
        Runnable previous = shareExpirations.remove(id);
        if (previous != null) timer.removeCallbacks(previous);
        Runnable expiry = new Runnable() {
            @Override public void run() {
                worker.execute(() -> {
                    // A prior callback may already have entered the worker queue.
                    if (shareExpirations.get(id) == this) clear(id);
                });
            }
        };
        shareExpirations.put(id, expiry);
        timer.postDelayed(expiry, 600000);
    }
    @PluginMethod public void begin(PluginCall call) {
        worker.execute(() -> {
            try {
                if (recordings.size() >= 4) throw new Exception("Close another recording export before preparing more files");
                JSObject camera = call.getObject("camera", new JSObject());
                RecordingPackage recording = new RecordingPackage(getContext().getCacheDir(),
                    call.getInt("size", 0), call.getString("mime", ""), call.getString("transcript"),
                    call.getString("summary"), camera.optLong("size", 0), camera.optString("mime", ""),
                    storedTrack(call.getData()), storedTrack(camera));
                recordings.put(recording.id, recording);
                call.resolve(new JSObject().put("id", recording.id));
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }
    @PluginMethod public void append(PluginCall call) {
        worker.execute(() -> {
            try {
                String data = call.getString("data", "");
                if (data.length() > 350000) throw new Exception("Recording chunk is too large");
                current(call).append(call.getInt("offset", -1), Base64.decode(data, Base64.DEFAULT), call.getBoolean("camera", false));
                call.resolve();
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }
    @PluginMethod public void complete(PluginCall call) {
        worker.execute(() -> {
            try { current(call).finish(call.getBoolean("playback", false));call.resolve(); }
            catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }
    @PluginMethod public void share(PluginCall call) {
        if (((MainActivity)getActivity()).awaitLocalNetwork(call, () -> share(call))) return;
        worker.execute(() -> {
            try {
                RecordingPackage item = current(call);
                if (!item.isComplete()) throw new Exception("Recording export is incomplete");
                if (server != null) server.stop();
                sharedId = item.id;
                server = new RecordingShareServer(item);
                server.start(15000, true);
                JSArray urls = new JSArray();
                for (String address : NetworkPlugin.lanAddresses(getContext())) {
                    urls.put("http://" + address + ":" + server.getListeningPort() + "/" + server.token + "/");
                }
                if (urls.length() == 0) { server.stop();server = null;throw new Exception("Connect to a local network before sharing"); }
                scheduleShareExpiry(item.id);
                call.resolve(new JSObject().put("urls", urls));
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }
    /** Persist the completed archive independently of optional AI summaries. */
    @PluginMethod public void saveDownloads(PluginCall call) {
        worker.execute(() -> {
            android.net.Uri uri = null;
            try {
                RecordingPackage item = current(call);
                if (!item.isComplete()) throw new Exception("Recording export is not ready");
                String name = "Fcboard-" + new java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.ROOT).format(new java.util.Date()) + "-" + item.id.substring(0, 8) + ".zip";
                if (android.os.Build.VERSION.SDK_INT >= 29) {
                    android.content.ContentValues values = new android.content.ContentValues();
                    values.put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, name);
                    values.put(android.provider.MediaStore.MediaColumns.MIME_TYPE, "application/zip");
                    values.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS + "/Fcboard");
                    values.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 1);
                    uri = getContext().getContentResolver().insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) throw new Exception("Cannot create recording download");
                    try (FileInputStream input = new FileInputStream(item.archive); OutputStream output = getContext().getContentResolver().openOutputStream(uri)) {
                        if (output == null) throw new Exception("Cannot write recording download");
                        byte[] buffer = new byte[65536]; int count;
                        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                    }
                    values.clear(); values.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 0);
                    getContext().getContentResolver().update(uri, values, null, null);
                } else {
                    java.io.File folder = getContext().getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS);
                    if (folder == null || (!folder.isDirectory() && !folder.mkdirs())) throw new Exception("Recording storage unavailable");
                    java.io.File file = new java.io.File(folder, name);
                    try (FileInputStream input = new FileInputStream(item.archive); OutputStream output = new java.io.FileOutputStream(file)) {
                        byte[] buffer = new byte[65536]; int count;
                        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                    }
                    uri = android.net.Uri.fromFile(file);
                }
                call.resolve(new JSObject().put("saved", true).put("uri", uri.toString()));
            } catch (Exception error) {
                if (uri != null && "content".equals(uri.getScheme())) getContext().getContentResolver().delete(uri, null, null);
                call.reject(error.getMessage(), error);
            }
        });
    }
    @PluginMethod public void save(PluginCall call) {
        worker.execute(() -> {
            try {
                if (saving || !current(call).isComplete()) throw new Exception("Recording export is not ready");
                saving = true;
                savingId = current(call).id;
                closeAfterSave = false;
                getActivity().runOnUiThread(() -> {
                    try {
                        boolean media = call.getBoolean("media", false);
                        RecordingPackage item = current(call);
                        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(media ? item.mime : "application/zip").putExtra(Intent.EXTRA_TITLE, media ? item.media.getName() : "Fcboard-recording.zip");
                        startActivityForResult(call, intent, "saved");
                    } catch (Exception error) { worker.execute(() -> { saving = false; if (closeAfterSave) clear(call.getString("id"));call.reject(error.getMessage(), error); }); }
                });
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }
    @ActivityCallback private void saved(PluginCall call, ActivityResult result) {
        worker.execute(() -> {
            try {
                if (call == null) return;
                if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) { call.resolve(new JSObject().put("saved", false));return; }
                try (FileInputStream input = new FileInputStream(call.getBoolean("media", false) ? current(call).media : current(call).archive); OutputStream output = getContext().getContentResolver().openOutputStream(result.getData().getData())) {
                    if (output == null) throw new Exception("Cannot write recording archive");
                    byte[] buffer = new byte[65536];int count;
                    while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                }
                call.resolve(new JSObject().put("saved", true));
            } catch (Exception error) { if (call != null) call.reject(error.getMessage(), error); }
            finally { saving = false;if (closeAfterSave && call != null) clear(call.getString("id")); savingId = null; closeAfterSave = false; }
        });
    }
    @PluginMethod public void close(PluginCall call) { worker.execute(() -> { clear(call.getString("id"));call.resolve(); }); }
    @Override protected void handleOnDestroy() {
        timer.removeCallbacksAndMessages(null);
        worker.execute(this::clear);
        worker.shutdown();
        captureWorker.execute(() -> {
            if (transcription != null) transcription.dispatcher().cancelAll();
        });
        captureWorker.shutdown();
    }
}
