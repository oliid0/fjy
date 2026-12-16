package com.fcjy.fcboard;


import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import android.Manifest;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.PermissionCallback;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import fi.iki.elonen.NanoHTTPD;
import java.io.File;
import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.view.View;
import android.view.ViewGroup;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.os.Handler;
import android.os.Looper;
import android.view.PixelCopy;
import android.util.Base64;
import java.io.ByteArrayOutputStream;

/** Paired, opt-in LAN uploads. Reading received files stays inside Capacitor's bridge. */
@CapacitorPlugin(name = "FcboardClassroom", permissions = @Permission(alias = "wakeMic", strings = Manifest.permission.RECORD_AUDIO))
public class ClassroomPlugin extends Plugin {
    private static final int MODEL_DEFAULTS_VERSION = 1;
    private static final long LOCAL_MODEL_MIN_AVAILABLE_BYTES = 7L * 1024 * 1024 * 1024 / 2;
    private final java.util.Map<String, NetworkRequest> requests = new java.util.HashMap<>();
    private final java.util.concurrent.ExecutorService systemVoice = java.util.concurrent.Executors.newSingleThreadExecutor(
        task -> new Thread(task, "system-voice-actions"));

    private static final class NoteTransfer {
        final PluginCall call;
        FloatingNote note;
        NoteTransfer(PluginCall call) { this.call = call; }
    }
    private final java.util.Map<String, NoteTransfer> notes = new java.util.HashMap<>();
    private int noteEpoch;
    private boolean noteBackground;
    @PluginMethod public void notePermission(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (Settings.canDrawOverlays(getContext())) { call.resolve(); return; }
            try {
                startActivityForResult(call, new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + getContext().getPackageName())), "afterNotePermission");
            } catch (RuntimeException error) { call.reject(error.toString()); }
        });
    }
    @ActivityCallback private void afterNotePermission(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (Settings.canDrawOverlays(getContext())) call.resolve();
        else call.reject("SYSTEM_ALERT_WINDOW");
    }
    @PluginMethod public void floatNote(PluginCall call) {
        String id = call.getString("id", "");
        getActivity().runOnUiThread(() -> {
            if (!noteBackground || noteEpoch != call.getInt("epoch", -1)) {
                call.resolve();
                return;
            }
            if (id.isEmpty() || notes.containsKey(id) || !Settings.canDrawOverlays(getContext())) {
                call.reject("SYSTEM_ALERT_WINDOW");
                return;
            }
            android.webkit.WebView web = getBridge().getWebView();
            int[] origin = new int[2];
            web.getLocationOnScreen(origin);
            float scale = web.getWidth() / Math.max(1f, call.getFloat("viewport", 1f));
            NoteTransfer transfer = new NoteTransfer(call);
            notes.put(id, transfer);
            imageEncoder.execute(() -> {
                try {
                    String encoded = call.getString("image", "");
                    if (encoded.length() > 12 * 1024 * 1024) throw new IllegalArgumentException("Invalid note");
                    byte[] bytes = Base64.decode(encoded, Base64.DEFAULT);
                    android.graphics.BitmapFactory.Options options = new android.graphics.BitmapFactory.Options();
                    options.inMutable = true;
                    Bitmap bitmap = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
                    if (bitmap == null) throw new IllegalArgumentException("Invalid note");
                    getActivity().runOnUiThread(() -> {
                        if (notes.get(id) != transfer) return;
                        try {
                            transfer.note = new FloatingNote(getContext(), call, bitmap, scale, origin, () -> finishNote(id));
                            transfer.note.show();
                        } catch (RuntimeException error) {
                            notes.remove(id);
                            call.reject("Unable to show note");
                        }
                    });
                } catch (RuntimeException error) {
                    getActivity().runOnUiThread(() -> {
                        if (notes.remove(id, transfer)) call.reject("Invalid note");
                    });
                }
            });
        });
    }

    private void finishNote(String id) {
        NoteTransfer transfer = notes.remove(id);
        if (transfer == null) return;
        if (transfer.note == null) { transfer.call.resolve(); return; }
        transfer.note.remove();
        Bitmap changed = transfer.note.updatedImage();
        JSObject result = transfer.note.result();
        if (changed == null) { transfer.call.resolve(result); return; }
        imageEncoder.execute(() -> {
            try {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                if (!changed.compress(Bitmap.CompressFormat.PNG, 100, out)) {
                    throw new IllegalStateException("Note export failed");
                }
                transfer.call.resolve(result.put("image", "data:image/png;base64," +
                    Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)));
            } catch (RuntimeException error) {
                transfer.call.reject("Note export failed");
            }
        });
    }

    @PluginMethod public void dismissNote(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            NoteTransfer transfer = notes.remove(call.getString("id", ""));
            if (transfer != null) {
                if (transfer.note != null) transfer.note.remove();
                transfer.call.resolve();
            }
            call.resolve();
        });
    }

    private void wakeStatus(PluginCall call) {
        call.resolve(new JSObject().put("enabled", VoiceWakeService.active != null &&
            VoiceWakeService.requested(getContext()) && VoiceWakeService.canListen(getContext())));
    }
    @PluginMethod public void voiceWakeStatus(PluginCall call) {
        // Only a visible board may restore an opted-in microphone service.
        // Never prompt for missing permissions during startup.
        if (!VoiceWakeService.requested(getContext())) {
            call.resolve(new JSObject().put("enabled", false));
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (!VoiceWakeService.canListen(getContext())) {
                disableWake();
            } else if (VoiceWakeService.requested(getContext()) && MainActivity.isForeground()
                    && VoiceWakeService.active == null && VoiceWakeService.startup == null) {
                startWake(call);
                return;
            }
            wakeStatus(call);
        });
    }
    private void disableWake() {
        VoiceWakeService.request(getContext(), false);
        getContext().stopService(new Intent(getContext(), VoiceWakeService.class));
    }
    @PluginMethod public void setVoiceWake(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!call.getBoolean("enabled", false)) {
                disableWake();
                call.resolve(new JSObject().put("enabled", false));
                return;
            }
            try {
                if (!VoiceWakeService.accessibilityEnabled(getContext())) startActivityForResult(call, new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS), "afterAccessibility");
                else overlayPermission(call);
            } catch (RuntimeException error) { call.reject(error.toString()); }
        });
    }
    @ActivityCallback private void afterAccessibility(PluginCall call, ActivityResult ignored) {
        if (call == null) return;
        if (VoiceWakeService.accessibilityEnabled(getContext())) overlayPermission(call);
        else wakeStatus(call);
    }
    private void overlayPermission(PluginCall call) {
        if (Settings.canDrawOverlays(getContext())) { microphonePermission(call); return; }
        new android.app.AlertDialog.Builder(getActivity()).setTitle("权限设置")
            .setMessage("唤醒需要在应用管理中开启悬浮窗权限")
            .setPositiveButton("去开启", (dialog, which) -> {
                try { startActivityForResult(call, new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + getContext().getPackageName())), "afterOverlay"); }
                catch (RuntimeException error) { call.reject(error.toString()); }
            }).setNegativeButton("下次再说", (dialog, which) -> wakeStatus(call))
            .setOnCancelListener(dialog -> wakeStatus(call)).show();
    }
    @ActivityCallback private void afterOverlay(PluginCall call, ActivityResult ignored) {
        if (call != null) microphonePermission(call);
    }
    private void microphonePermission(PluginCall call) {
        if (!VoiceWakeService.permitted(getContext())) { wakeStatus(call); return; }
        if (getPermissionState("wakeMic") == PermissionState.GRANTED) startWake(call);
        else requestPermissionForAlias("wakeMic", call, "startWake");
    }
    @PermissionCallback private void startWake(PluginCall call) {
        if (!VoiceWakeService.canListen(getContext()) || VoiceWakeService.startup != null) {
            wakeStatus(call);
            return;
        }
        try {
            VoiceWakeService.request(getContext(), true);
            VoiceWakeService.startup = error -> {
                if (error != null) call.reject(error);
                else wakeStatus(call);
            };
            getContext().startForegroundService(new Intent(getContext(), VoiceWakeService.class));
        } catch (RuntimeException error) {
            VoiceWakeService.startup = null;
            VoiceWakeService.request(getContext(), false);
            call.reject(error.toString());
        }
    }
    @PluginMethod public void voiceCaptureOwner(PluginCall call) {
        getActivity().runOnUiThread(() -> VoiceWakeService.captureOwner(call.getBoolean("claimed", false),
            frames -> call.resolve(new JSObject().put("pcmPrefix", frames))));
    }
    @PluginMethod public void voiceOrbState(PluginCall call) {
        getActivity().runOnUiThread(() -> { VoiceWakeService.update(call.getString("state", "hidden")); call.resolve(); });
    }

    private final android.content.ComponentCallbacks2 modelMemory = new android.content.ComponentCallbacks2() {
        @Override public void onConfigurationChanged(android.content.res.Configuration configuration) { }
        @Override public void onLowMemory() { notifyListeners("modelMemoryPressure", new JSObject()); }
        @Override public void onTrimMemory(int level) {
            if (level >= TRIM_MEMORY_RUNNING_LOW && level != TRIM_MEMORY_UI_HIDDEN) onLowMemory();
        }
    };

    @PluginMethod public void checkModelMemory(PluginCall call) {
        if (FcboardApplication.lowModelMemory(getContext())) modelMemory.onLowMemory();
        call.resolve();
    }

    @PluginMethod public synchronized void modelDefaults(PluginCall call) {
        android.content.SharedPreferences preferences = getContext().getSharedPreferences(
            "model-defaults", android.content.Context.MODE_PRIVATE);
        // Sample once per policy version and carry forward an existing local default.
        if (preferences.getInt("version", 0) != MODEL_DEFAULTS_VERSION) {
            android.app.ActivityManager manager = getContext().getSystemService(android.app.ActivityManager.class);
            android.app.ActivityManager.MemoryInfo memory = new android.app.ActivityManager.MemoryInfo();
            if (manager != null) manager.getMemoryInfo(memory);
            boolean constrained = BoardPerformance.tier(memory.totalMem,
                manager == null || manager.isLowRamDevice(), Runtime.getRuntime().availableProcessors())
                == BoardPerformance.Tier.LIMITED;
            boolean local = !constrained && (preferences.getBoolean("local", false)
                || memory.availMem >= LOCAL_MODEL_MIN_AVAILABLE_BYTES);
            preferences.edit().putBoolean("local", local).putBoolean("constrained", constrained)
                .putInt("version", MODEL_DEFAULTS_VERSION).apply();
        }
        boolean constrained = preferences.getBoolean("constrained", true);
        call.resolve(new JSObject().put("local", !constrained && preferences.getBoolean("local", false))
            .put("constrained", constrained));
    }

    @Override public void load() {
        getContext().getApplicationContext().registerComponentCallbacks(modelMemory);
        VoiceWakeService.host = this;
        deliverVoiceCommand(getActivity().getIntent());
    }
    void voiceWakeStopped() {
        notifyListeners("voiceWakeStopped", new JSObject());
    }
    boolean deliverForegroundWake(boolean toggle) {
        if (!MainActivity.isForeground() || !(getActivity() instanceof MainActivity board)
                || !board.isBoardUsable() || board.isFinishing() || board.isDestroyed()) return false;
        notifyListeners("assistantCommand", new JSObject().put("text", "").put("toggle", toggle), true);
        return true;
    }
    @Override protected void handleOnNewIntent(android.content.Intent intent) { deliverVoiceCommand(intent); }
    private void deliverVoiceCommand(android.content.Intent intent) {
        String token = intent == null ? null : intent.getStringExtra("voiceToken");
        if (token == null || !token.matches("voice-command-[a-f0-9-]{36}")) return;
        File file = new File(getContext().getCacheDir(), token);
        if (!file.isFile()) return;
        try {
            if (file.length() <= 65536 && System.currentTimeMillis() - file.lastModified() < 60000) {
                String text = new String(java.nio.file.Files.readAllBytes(file.toPath()), java.nio.charset.StandardCharsets.UTF_8);
                notifyListeners("assistantCommand", new JSObject(text), true);
            }
        } catch (Exception error) { android.util.Log.w("FcboardVoice", "Command unavailable", error); }
        finally { file.delete(); intent.removeExtra("voiceToken"); }
    }

    @PluginMethod public void openCalendarEvent(PluginCall call) {
        try {
            String title = call.getString("title", "").trim();
            long begin = call.getData().getLong("start"), end = call.getData().getLong("end");
            if (title.isEmpty() || begin < 0 || end <= begin) throw new IllegalArgumentException("Invalid event");
            android.content.Intent edit = new android.content.Intent(android.content.Intent.ACTION_INSERT,
                android.provider.CalendarContract.Events.CONTENT_URI)
                .putExtra(android.provider.CalendarContract.Events.TITLE, title)
                .putExtra(android.provider.CalendarContract.EXTRA_EVENT_BEGIN_TIME, begin)
                .putExtra(android.provider.CalendarContract.EXTRA_EVENT_END_TIME, end);
            getActivity().startActivity(edit);
            call.resolve(new JSObject().put("status", "editorOpened"));
        } catch (Exception error) { call.reject(error.toString()); }
    }

    @PluginMethod public void inspectSystemWindow(PluginCall call) {
        try (WorkerBinding binding = new WorkerBinding(getContext(), VoiceAccessibilityBridge.class)) {
            String snapshot = IVoiceAccessibility.Stub.asInterface(binding.await()).inspectWindow();
            call.resolve(new JSObject(snapshot));
        } catch (Exception error) { call.reject(error.toString()); }
    }

    @PluginMethod public void clickSystemWindow(PluginCall call) {
        try (WorkerBinding binding = new WorkerBinding(getContext(), VoiceAccessibilityBridge.class)) {
            IVoiceAccessibility window = IVoiceAccessibility.Stub.asInterface(binding.await());
            call.resolve(new JSObject().put("clicked", window.clickWindow(call.getInt("windowId", -1), call.getString("label", ""))));
        } catch (Exception error) { call.reject(error.getMessage(), error); }
    }

    @PluginMethod public void scrollSystemWindow(PluginCall call) {
        try (WorkerBinding binding = new WorkerBinding(getContext(), VoiceAccessibilityBridge.class)) {
            IVoiceAccessibility window = IVoiceAccessibility.Stub.asInterface(binding.await());
            if (!window.scrollWindow(call.getInt("windowId", -1), call.getString("selector", ""),
                    call.getString("direction", ""))) {
                call.reject("The Android control did not accept the scroll. Inspect the current window again");
                return;
            }
            call.resolve(new JSObject().put("dispatched", true));
        } catch (Exception error) { call.reject(error.getMessage(), error); }
    }

    @PluginMethod public void editSystemWindow(PluginCall call) {
        try (WorkerBinding binding = new WorkerBinding(getContext(), VoiceAccessibilityBridge.class)) {
            IVoiceAccessibility window = IVoiceAccessibility.Stub.asInterface(binding.await());
            call.resolve(new JSObject(window.editWindow(call.getInt("windowId", -1),
                call.getString("selector", ""), call.getString("text", ""), Boolean.TRUE.equals(call.getBoolean("submit")))));
        } catch (Exception error) { call.reject(error.getMessage(), error); }
    }

    @PluginMethod public void inspectExternalScreen(PluginCall call) {
        imageEncoder.execute(() -> {
            try (WorkerBinding binding = new WorkerBinding(getContext(), VoiceAccessibilityBridge.class)) {
                android.os.Bundle info = new android.os.Bundle();
                android.os.ParcelFileDescriptor fd = IVoiceAccessibility.Stub.asInterface(binding.await()).inspectExternal(info);
                if (fd == null) throw new IOException("Android window image unavailable");
                try (InputStream in = new android.os.ParcelFileDescriptor.AutoCloseInputStream(fd)) {
                    ByteArrayOutputStream image = new ByteArrayOutputStream();
                    byte[] buffer = new byte[8192];
                    for (int count; (count = in.read(buffer)) != -1;) {
                        if (image.size() + count > 2 * 1024 * 1024) throw new IOException("Android window image is too large");
                        image.write(buffer, 0, count);
                    }
                    call.resolve(new JSObject()
                        .put("frameId", info.getString("frameId")).put("packageName", info.getString("packageName"))
                        .put("window", "external").put("width", info.getInt("width")).put("height", info.getInt("height"))
                        .put("image", "data:image/jpeg;base64," + Base64.encodeToString(image.toByteArray(), Base64.NO_WRAP)));
                }
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }

    @PluginMethod public void touchExternalScreen(PluginCall call) {
        String id = call.getString("id", "");
        String frame = call.getString("frameId", "");
        Double startX = call.getDouble("startX"), startY = call.getDouble("startY");
        Double endX = call.getDouble("endX"), endY = call.getDouble("endY");
        if (id.isEmpty() || frame.isEmpty() || startX == null || startY == null || (endX == null) != (endY == null)) {
            call.reject("Invalid Android window gesture");
            return;
        }
        int taps = call.getInt("taps", 1);
        double[] points = endX == null ? new double[]{startX, startY} : new double[]{startX, startY, endX, endY};
        imageEncoder.execute(() -> {
            try (WorkerBinding binding = new WorkerBinding(getContext(), VoiceAccessibilityBridge.class)) {
                boolean delivered = IVoiceAccessibility.Stub.asInterface(binding.await()).touchExternal(id, frame, points, taps);
                call.resolve(new JSObject().put("frameId", frame)
                    .put("status", delivered ? "delivered" : "interrupted")
                    .put("dispatched", delivered ? 1 : 0));
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }

    @PluginMethod public void cancelExternalTouch(PluginCall call) {
        try (WorkerBinding binding = new WorkerBinding(getContext(), VoiceAccessibilityBridge.class)) {
            IVoiceAccessibility.Stub.asInterface(binding.await()).cancelExternal(call.getString("id", ""));
            call.resolve();
        } catch (Exception error) { call.reject(error.getMessage(), error); }
    }

    @PluginMethod public void searchLaunchableApps(PluginCall call) {
        try {
            call.resolve(new JSObject().put("matches",
                SystemVoiceActions.searchLaunchableApps(getContext(), call.getString("query", ""))));
        } catch (Exception error) { call.reject(error.getMessage(), error); }
    }

    @PluginMethod public void openVoiceIntent(PluginCall call) {
        systemVoice.execute(() -> {
            try {
                SystemVoiceActions.Status status = VoiceIntent.open(getActivity(), call.getData());
                if (status == SystemVoiceActions.Status.FAILED) call.reject("No application accepted the requested action");
                else call.resolve(new JSObject().put("status", status.name().toLowerCase(java.util.Locale.ROOT)));
            } catch (RuntimeException error) { call.reject(error.getMessage(), error); }
        });
    }

    @PluginMethod public void systemVoiceAction(PluginCall call) {
        systemVoice.execute(() -> {
            try {
                SystemVoiceActions.Status status = SystemVoiceActions.execute(getActivity(), call.getString("text", ""),
                    Boolean.TRUE.equals(call.getBoolean("deviceOnly")));
                call.resolve(new JSObject().put("status", status.name().toLowerCase(java.util.Locale.ROOT)));
            } catch (Exception error) { call.reject(error.toString()); }
        });
    }

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        try {
            android.content.pm.PackageInfo info = getContext().getPackageManager()
                .getPackageInfo(getContext().getPackageName(), 0);
            JSObject result = new JSObject();
            result.put("name", info.versionName);
            result.put("code", androidx.core.content.pm.PackageInfoCompat.getLongVersionCode(info));
            call.resolve(result);
        } catch (Exception error) { call.reject("Could not read app version", error); }
    }

    @PluginMethod
    public void readDocumentClipboard(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
                ClipData clip = clipboard == null ? null : clipboard.getPrimaryClip();
                if (clip == null || clip.getItemCount() == 0) {
                    call.resolve(new JSObject());
                    return;
                }
                ClipData.Item item = clip.getItemAt(0);
                if (item.getText() != null || item.getHtmlText() != null) {
                    JSObject result = new JSObject();
                    if (item.getText() != null) result.put("text", item.getText().toString());
                    if (item.getHtmlText() != null) result.put("html", item.getHtmlText());
                    call.resolve(result);
                    return;
                }
                if (item.getUri() == null || !"content".equals(item.getUri().getScheme()) ||
                        !clip.getDescription().hasMimeType("image/*")) {
                    call.resolve(new JSObject());
                    return;
                }
                var resolver = getContext().getContentResolver();
                var uri = item.getUri();
                new Thread(() -> {
                    final int maximum = 8 * 1024 * 1024;
                    try (InputStream input = resolver.openInputStream(uri);
                            ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                        String mime = resolver.getType(uri);
                        if (input == null || mime == null || !mime.matches("image/(png|jpeg|gif|webp|bmp)")) {
                            call.reject("Unsupported clipboard image");
                            return;
                        }
                        byte[] buffer = new byte[32768];
                        int count;
                        while ((count = input.read(buffer)) != -1) {
                            if (output.size() + count > maximum) throw new IOException("Clipboard image is too large");
                            output.write(buffer, 0, count);
                        }
                        JSObject image = new JSObject().put("mime", mime)
                            .put("data", Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP));
                        call.resolve(new JSObject().put("image", image));
                    } catch (Exception error) {
                        call.reject("Could not read clipboard image", error);
                    }
                }, "document-clipboard").start();
            } catch (Exception error) {
                call.reject("Could not read clipboard", error);
            }
        });
    }

    /** Settings owns developer-mode consent and the wireless-debugging switch. */
    @PluginMethod
    public void openDebugSettings(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                android.content.ContentResolver resolver = getContext().getContentResolver();
                boolean enabled = android.provider.Settings.Global.getInt(resolver,
                    android.provider.Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) == 1;
                String settings = "com.android.settings";
                java.util.List<android.content.Intent> pages = new java.util.ArrayList<>();
                if (enabled) {
                    android.content.Intent developer = new android.content.Intent(
                        android.provider.Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS).setPackage(settings);
                    android.content.ComponentName page = developer.resolveActivity(getContext().getPackageManager());
                    if (page != null && settings.equals(page.getPackageName()) &&
                            (page.getClassName().endsWith("$DevelopmentSettingsDashboardActivity") ||
                             page.getClassName().endsWith("$DevelopmentSettingsActivity") ||
                             page.getClassName().endsWith(".DevelopmentSettings"))) {
                        android.os.Bundle args = new android.os.Bundle();
                        args.putString(":settings:fragment_args_key", "toggle_adb_wireless");
                        developer.putExtra(":settings:show_fragment_args", args);
                        developer.putExtra(":settings:fragment_args_key", "toggle_adb_wireless");
                        pages.add(developer.setComponent(page));
                    }
                }
                pages.add(new android.content.Intent(android.content.Intent.ACTION_MAIN)
                    .setClassName("com.android.settings.intelligence", "com.android.settings.intelligence.search.SearchActivity"));
                for (android.content.Intent intent : pages) {
                    try {
                        getActivity().startActivity(intent);
                        JSObject result = new JSObject(); result.put("enabled", enabled);
                        call.resolve(result);
                        return;
                    } catch (android.content.ActivityNotFoundException | SecurityException unavailable) {
                        // OEM settings may omit a page; continue to the next system entry.
                    }
                }
                call.reject("System settings are unavailable on this device");
            } catch (Exception error) { call.reject("Could not open developer settings", error); }
        });
    }

    private final class NetworkRequest implements android.content.ServiceConnection, AIStreamTransport.Callback {
        final String id;
        final PluginCall call;
        final android.content.Context context = getContext().getApplicationContext();
        AiRequestClient client;
        boolean bound;

        NetworkRequest(String id, PluginCall call) {
            this.id = id;
            this.call = call;
        }

        @Override public void onServiceConnected(android.content.ComponentName name, android.os.IBinder binder) {
            synchronized (requests) {
                if (requests.get(id) != this) return;
                try {
                    client = ((NetworkSessionService.Requests) binder).client;
                    JSObject headers = call.getObject("headers", new JSObject());
                    client.start(id, call.getString("url"), headers.getString("Authorization", ""),
                        headers.getString("Idempotency-Key", ""), call.getString("body"), this);
                } catch (Exception error) { failed(error); }
            }
        }

        @Override public void onServiceDisconnected(android.content.ComponentName name) {
            failed(new IOException("Network service disconnected"));
        }
        @Override public void onNullBinding(android.content.ComponentName name) { onServiceDisconnected(name); }
        @Override public void onBindingDied(android.content.ComponentName name) { onServiceDisconnected(name); }

        private boolean finish(boolean cancel) {
            synchronized (requests) {
                if (!requests.remove(id, this)) return false;
                if (cancel && client != null) client.cancel(id);
                if (bound) context.unbindService(this);
                return true;
            }
        }
        void cancel() {
            if (finish(true)) call.reject("AI request cancelled");
        }
        @Override public void chunk(String chunk) {
            JSObject event = new JSObject();
            event.put("id", id);
            event.put("chunk", chunk);
            notifyListeners("aiStream", event);
        }
        @Override public void complete(int status, String data, boolean stream) {
            if (!finish(false)) return;
            JSObject result = new JSObject();
            result.put("status", status);
            result.put("data", data);
            result.put("stream", stream);
            call.resolve(result);
        }
        @Override public void failed(Exception error) {
            if (finish(false)) call.reject("AI connection failed: " + error, error);
        }
    }

    @PluginMethod public void postAIStream(PluginCall call) {
        String id = call.getString("id");
        synchronized (requests) {
            if (id == null || requests.containsKey(id) || requests.size() >= 32) {
                call.reject("AI request unavailable");
                return;
            }
            NetworkRequest request = new NetworkRequest(id, call);
            requests.put(id, request);
            try {
                request.bound = request.context.bindService(new Intent(request.context, NetworkSessionService.class),
                    request, android.content.Context.BIND_AUTO_CREATE);
                if (!request.bound) request.failed(new IOException("Network service unavailable"));
            } catch (Exception error) { request.failed(error); }
        }
    }

    @PluginMethod public void cancelAIStream(PluginCall call) {
        synchronized (requests) {
            NetworkRequest request = requests.get(call.getString("id"));
            if (request != null) request.cancel();
        }
        call.resolve();
    }

    private BrowserProcessClient browsers;
    private BrowserProcessClient browsers() {
        if (browsers == null) {
            browsers = new BrowserProcessClient(getActivity(), getBridge().getWebView(),
                value -> notifyListeners("webSelection", value), value -> notifyListeners("searchBrowserState", value));
        }
        return browsers;
    }

    @PluginMethod public void searchBrowser(PluginCall call) {
        getActivity().runOnUiThread(() -> browsers().search(call));
    }

    @PluginMethod public void openWebResource(PluginCall call) {
        getActivity().runOnUiThread(() -> browsers().open("website", call));
    }

    @PluginMethod public void webResourceAction(PluginCall call) {
        getActivity().runOnUiThread(() -> browsers().website(call));
    }

    private Receiver receiver;
    private SignalResourceDialog signalResource;
    private final java.util.concurrent.ExecutorService inputDiscovery = java.util.concurrent.Executors.newSingleThreadExecutor(
        task -> new Thread(task, "tv-input-discovery"));
    @PluginMethod
    public void getFactoryInsertions(PluginCall call) {
        inputDiscovery.execute(() -> listInsertions(call));
    }
    private void listInsertions(PluginCall call) {
        try {
            JSArray available = new JSArray();
            boolean embeddedSignal = !SignalResourceDialog.availableInputs(getContext()).isEmpty();
            if (embeddedSignal) available.put("signal");
            JSArray embedded = new JSArray();
            if (embeddedSignal) embedded.put("signal");
            JSObject result = new JSObject(); result.put("available", available); result.put("embedded", embedded); call.resolve(result);
        } catch (Exception error) { call.reject("Unable to read available insertion apps", error); }
    }

    @PluginMethod
    public void openFactoryInsertion(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                String insertion = call.getString("insertion");
                if ("signal".equals(insertion) && !SignalResourceDialog.availableInputs(getContext()).isEmpty()) {
                    closeSignalResource();
                    signalResource = new SignalResourceDialog(getActivity(), call.getString("language", java.util.Locale.getDefault().toLanguageTag()),
                        call.getBoolean("preferOps", false));
                    signalResource.show();
                    JSObject result = new JSObject(); result.put("embedded", true); call.resolve(result);
                    return;
                }
                call.reject("No signal input is available; check the TV input service and hardware connection");
            } catch (Exception error) { closeSignalResource(); call.reject("Unable to open the insertion app: " + error.getMessage(), error); }
        });
    }

    @PluginMethod
    public void signalAction(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                String action = call.getString("action", "read");
                if (!java.util.Arrays.asList("read", "select", "reload", "reset", "close").contains(action)) {
                    call.reject("Unknown signal source action");
                    return;
                }
                String language = call.getString("language", java.util.Locale.getDefault().toLanguageTag());
                if (signalResource == null || !signalResource.isShowing()) {
                    signalResource = null;
                    if ("read".equals(action) || "close".equals(action)) {
                        call.resolve(SignalResourceDialog.closedState(getContext(), language));
                    } else {
                        call.reject(getContext().getString(R.string.signal_control_unavailable));
                    }
                    return;
                }
                JSObject result = signalResource.action(action, call.getString("id"));
                if ("close".equals(action)) signalResource = null;
                call.resolve(result);
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }

    private BoardShareServer boardShare;
    private final Handler shareTimer = new Handler(Looper.getMainLooper());

    @PluginMethod
    public synchronized void startShare(PluginCall call) {
        try {
            JSArray pages = call.getArray("pages");
            if (pages == null || pages.length() < 1 || pages.length() > 20) throw new IOException("Choose 1 to 20 pages to share");
            List<byte[]> images = new ArrayList<>();
            int total = 0;
            for (int index = 0; index < pages.length(); index++) {
                String value = pages.getString(index);
                if (!value.startsWith("data:image/png;base64,") || value.length() > 14000000) throw new IOException("Invalid shared page format or size");
                byte[] image = Base64.decode(value.substring(22), Base64.DEFAULT);
                if (image.length < 8 || image[0] != (byte)137 || image[1] != 80 || image[2] != 78 || image[3] != 71) throw new IOException("Shared pages must be PNG images");
                total += image.length;
                if (total > 20000000) throw new IOException("Shared images exceed 20 MB; select fewer pages");
                images.add(image);
            }
            List<String> addresses = NetworkPlugin.lanAddresses(getContext());
            if (addresses.isEmpty()) throw new IOException("Connect to a LAN before sharing");
            stopBoardShare();
            PageLocalization.configure(call.getObject("localization"));
            boardShare = new BoardShareServer(images, 600000);
            boardShare.start(15000, true);
            JSArray urls = new JSArray();
            for (String address : addresses) urls.put("http://" + address + ":" + boardShare.getListeningPort() + "/" + boardShare.token + "/");
            shareTimer.postDelayed(this::stopBoardShare, 600000);
            JSObject result = new JSObject(); result.put("urls", urls); call.resolve(result);
        } catch (Exception error) { stopBoardShare(); call.reject(error.getMessage(), error); }
    }

    private synchronized void stopBoardShare() {
        shareTimer.removeCallbacksAndMessages(null);
        if (boardShare != null) { boardShare.stop(); boardShare = null; }
    }

    @PluginMethod
    public void stopShare(PluginCall call) { stopBoardShare(); call.resolve(); }

    /** QRHttpPopu / ScreenshotPwdUtils: empty disables, four digits enables. */
    @PluginMethod
    public synchronized void setSharePassword(PluginCall call) {
        try {
            if (boardShare == null) throw new IOException("Sharing ended; generate a new QR code");
            boardShare.setPassword(call.getString("password", "")); call.resolve();
        } catch (Exception error) { call.reject(error.getMessage()); }
    }

    /** Open the system attachment composer; the user chooses the recipient and sends. */
    @PluginMethod
    public void sharePages(PluginCall call) {
        try {
            android.content.Intent intent = BoardAttachments.create(getContext(), call.getArray("pages"), call.getString("format", "png"));
            getActivity().runOnUiThread(() -> {
                try {
                    getActivity().startActivity(android.content.Intent.createChooser(intent, "Email / share whiteboard"));
                    call.resolve();
                } catch (Exception error) { call.reject("Unable to open an email or sharing app", error); }
            });
        } catch (Exception error) { call.reject(error.getMessage(), error); }
    }

    @PluginMethod
    public void exitApp(PluginCall call) {
        try {
            ((MainActivity)getActivity()).nativeStartup().saveExit(call.getBoolean("preserve", false));
        } catch (java.io.IOException error) {
            call.reject(error.getMessage(), error);
            return;
        }
        getActivity().runOnUiThread(() -> {
            call.resolve();
            getActivity().finish();
        });
    }
    private final java.util.concurrent.ExecutorService imageEncoder = java.util.concurrent.Executors.newSingleThreadExecutor();

    /** Capture only this app's visible WebView, including Office frames and transparent ink. */
    @PluginMethod
    public void captureFrame(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                if (browsers != null && browsers.capture(call)) return;
                if (!((MainActivity)getActivity()).isBoardUsable()) {
                    call.reject("The whiteboard is still loading; try again shortly"); return;
                }
                android.webkit.WebView view = getBridge().getWebView();
                android.view.Window window = getActivity().getWindow();
                int[] location = new int[2]; view.getLocationInWindow(location);
                JSObject region = call.getObject("region");
                double x = region == null ? 0 : region.optDouble("x", 0);
                double y = region == null ? 0 : region.optDouble("y", 0);
                double w = region == null ? 1 : region.optDouble("width", 1);
                double h = region == null ? 1 : region.optDouble("height", 1);
                if (!Double.isFinite(x + y + w + h) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.001 || y + h > 1.001 || view.getWidth() == 0 || view.getHeight() == 0) {
                    call.reject("Invalid capture area"); return;
                }
                Rect area = new Rect(location[0] + (int)(x * view.getWidth()), location[1] + (int)(y * view.getHeight()), location[0] + (int)((x + w) * view.getWidth()), location[1] + (int)((y + h) * view.getHeight()));
                int maxEdge = Math.max(320, Math.min(1280, call.getInt("maxEdge", 1280)));
                copyFrame(view, window, area, maxEdge, new JSObject(), pixels -> true, call);
            } catch (OutOfMemoryError error) { call.reject("Insufficient device memory; try a smaller capture area"); }
            catch (Exception error) { call.reject("Screen capture failed", error); }
        });
    }
    @PluginMethod
    public void inspectAppScreen(PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> {
            try {
                if (browsers != null && browsers.visual("inspect", call)) return;
                AppVisualControl.Frame frame = activity.visualControl.beginFrame();
                android.view.View view = frame.view();
                int[] origin = new int[2];
                view.getLocationInWindow(origin);
                Rect area = new Rect(origin[0], origin[1], origin[0] + view.getWidth(), origin[1] + view.getHeight());
                int maxSide = 1600;
                double scale = Math.min(1, (double) maxSide / Math.max(area.width(), area.height()));
                JSObject data = frame.info(Math.max(1, (int)(area.width() * scale)), Math.max(1, (int)(area.height() * scale)));
                copyFrame(view, frame.window(), area, maxSide, data,
                    pixels -> activity.visualControl.publish(frame, pixels), call);
            } catch (OutOfMemoryError | RuntimeException error) {
                call.reject("The visible app window cannot be captured");
            }
        });
    }

    @PluginMethod
    public void touchAppScreen(PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> {
            if (browsers == null || !browsers.visual("touch", call)) activity.visualControl.touch(call);
        });
    }

    @PluginMethod
    public void cancelAppTouch(PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> {
            if (browsers == null || !browsers.visual("cancelTouch", call)) activity.visualControl.cancel(call);
        });
    }

    private void copyFrame(android.view.View view, android.view.Window window, Rect area, int maxSide,
                           JSObject data, java.util.function.Predicate<Bitmap> accept, PluginCall call) {
        copyFrame(imageEncoder, view, window, area, maxSide, data, accept, new AppVisualControl.Response() {
            public void resolve(JSObject result) { call.resolve(result); }
            public void reject(String reason) { call.reject(reason); }
        });
    }

    static void copyFrame(java.util.concurrent.ExecutorService imageEncoder, android.view.View view,
                          android.view.Window window, Rect area, int maxSide, JSObject data,
                          java.util.function.Predicate<Bitmap> accept, AppVisualControl.Response call) {
        double scale = Math.min(1, (double) maxSide / Math.max(area.width(), area.height()));
        Bitmap bitmap = Bitmap.createBitmap(Math.max(1, (int)(area.width() * scale)),
            Math.max(1, (int)(area.height() * scale)), Bitmap.Config.ARGB_8888);
        java.util.function.IntConsumer captured = status -> {
            try {
                if (status != PixelCopy.SUCCESS || !accept.test(bitmap)) {
                    bitmap.recycle();
                    call.reject("The screen is not ready; inspect it again");
                    return;
                }
            } catch (RuntimeException | OutOfMemoryError error) {
                bitmap.recycle();
                call.reject("The screen is not ready; inspect it again");
                return;
            }
            try {
                imageEncoder.execute(() -> {
                    try {
                        ByteArrayOutputStream output = new ByteArrayOutputStream();
                        for (int quality = 85; ; quality -= 20) {
                            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, quality, output)) {
                                call.reject("Screen encoding failed");
                                return;
                            }
                            // Live JPEG events have a 256000-character base64 budget.
                            if (maxSide != 720 || output.size() <= 192000 || quality <= 45) break;
                            output.reset();
                        }
                        data.put("image", "data:image/jpeg;base64," + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP));
                        call.resolve(data);
                    } catch (OutOfMemoryError error) { call.reject("Insufficient device memory; try a smaller capture area"); }
                    catch (RuntimeException error) { call.reject("Screen capture failed"); }
                    finally { bitmap.recycle(); }
                });
            } catch (java.util.concurrent.RejectedExecutionException closed) {
                bitmap.recycle();
                call.reject("The screen is no longer available");
            }
        };
        try {
            copyWindowPixels(view, window, area, bitmap, captured);
        } catch (RuntimeException | OutOfMemoryError error) {
            bitmap.recycle();
            call.reject("This screen cannot be captured; try again shortly");
        }
    }

    static void copyWindowPixels(android.view.View view, android.view.Window window, Rect area,
                                 Bitmap bitmap, java.util.function.IntConsumer captured) {
        if (view.isHardwareAccelerated()) {
            Handler main = new Handler(Looper.getMainLooper());
            copyPresentedWindow(window, area, bitmap, captured, main, true);
        } else {
            int[] location = new int[2];
            view.getLocationInWindow(location);
            android.graphics.Canvas canvas = new android.graphics.Canvas(bitmap);
            canvas.scale((float) bitmap.getWidth() / area.width(), (float) bitmap.getHeight() / area.height());
            canvas.translate(-(area.left - location[0]), -(area.top - location[1]));
            view.draw(canvas);
            canvas.drawColor(android.graphics.Color.WHITE, PorterDuff.Mode.DST_OVER);
            captured.accept(PixelCopy.SUCCESS);
        }
    }

    private static void copyPresentedWindow(android.view.Window window, Rect area, Bitmap bitmap,
            java.util.function.IntConsumer captured, Handler main, boolean retry) {
        PixelCopy.request(window, new Rect(area), bitmap, status -> {
            if (status == PixelCopy.SUCCESS) {
                // The window has transparent holes where SurfaceFlinger displays retained ink.
                List<NativeCanvasView> scenes = new ArrayList<>();
                collectSceneSurfaces(window.getDecorView(), scenes);
                copySceneSurfaces(scenes, area, bitmap, captured, main);
            } else if (retry && (status == PixelCopy.ERROR_SOURCE_NO_DATA || status == PixelCopy.ERROR_TIMEOUT)) {
                main.postDelayed(() -> {
                    try { copyPresentedWindow(window, area, bitmap, captured, main, false); }
                    catch (RuntimeException failure) { captured.accept(PixelCopy.ERROR_SOURCE_INVALID); }
                }, 32);
            } else {
                captured.accept(status);
            }
        }, main);
    }

    private static void collectSceneSurfaces(View view, List<NativeCanvasView> scenes) {
        if (!view.isShown()) return;
        if (view instanceof NativeCanvasView) {
            NativeCanvasView surface = (NativeCanvasView) view;
            if (surface.hasPresentedFrame()) scenes.add(surface);
        }
        else if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) collectSceneSurfaces(group.getChildAt(i), scenes);
        }
    }

    private static void copySceneSurfaces(List<NativeCanvasView> scenes, Rect area, Bitmap image,
                                          java.util.function.IntConsumer done, Handler main) {
        while (!scenes.isEmpty()) {
            NativeCanvasView scene = scenes.remove(scenes.size() - 1);
            Rect source = new Rect();
            if (!scene.getLocalVisibleRect(source)) continue;
            int[] origin = new int[2];
            scene.getLocationInWindow(origin);
            source.offset(origin[0], origin[1]);
            if (!source.intersect(area)) continue;
            float sx = (float) image.getWidth() / area.width();
            float sy = (float) image.getHeight() / area.height();
            RectF dest = new RectF((source.left - area.left) * sx, (source.top - area.top) * sy,
                (source.right - area.left) * sx, (source.bottom - area.top) * sy);
            source.offset(-origin[0], -origin[1]);
            Bitmap layer = null;
            try {
                layer = Bitmap.createBitmap(Math.max(1, Math.round(dest.width())),
                    Math.max(1, Math.round(dest.height())), Bitmap.Config.ARGB_8888);
                Bitmap pixels = layer;
                PixelCopy.request(scene, source, pixels, status -> {
                    try {
                        if (status == PixelCopy.SUCCESS) {
                            Paint behind = new Paint(Paint.FILTER_BITMAP_FLAG);
                            behind.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.DST_OVER));
                            new Canvas(image).drawBitmap(pixels, null, dest, behind);
                        }
                    } catch (RuntimeException | OutOfMemoryError failure) {
                        done.accept(PixelCopy.ERROR_UNKNOWN);
                        return;
                    } finally { pixels.recycle(); }
                    if (status == PixelCopy.SUCCESS) copySceneSurfaces(scenes, area, image, done, main);
                    else done.accept(status);
                }, main);
            } catch (RuntimeException | OutOfMemoryError failure) {
                if (layer != null) layer.recycle();
                done.accept(PixelCopy.ERROR_SOURCE_INVALID);
            }
            return;
        }
        // JPEG drops alpha. Resolve transparent gaps against the app background.
        new Canvas(image).drawColor(android.graphics.Color.WHITE, PorterDuff.Mode.DST_OVER);
        done.accept(PixelCopy.SUCCESS);
    }

    private File directory() {
        File dir = new File(getContext().getFilesDir(), "fcboard-uploads");
        if (!dir.exists()) { dir.mkdirs(); }
        return dir;
    }

    @PluginMethod public void setPageLocalization(PluginCall call) {
        try { PageLocalization.configure(call.getObject("localization")); call.resolve(); }
        catch (Exception error) { call.reject(error.getMessage(), error); }
    }

    @PluginMethod
    public synchronized void startReceiver(PluginCall call) {
        try {
            PageLocalization.configure(call.getObject("localization"));
            List<String> addresses = NetworkPlugin.lanAddresses(getContext());
            if (addresses.isEmpty()) { call.reject("Connect to a LAN using Wi-Fi or Ethernet"); return; }
            if (receiver == null) {
                String transferPage;
                try (InputStream input = getContext().getAssets().open("transfer.html")) { java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream(); byte[] buffer = new byte[8192]; int count; while ((count = input.read(buffer)) != -1) bytes.write(buffer, 0, count); transferPage = bytes.toString("UTF-8"); }
                receiver = new Receiver(directory(), (item) -> {
                    JSObject file = new JSObject();
                    file.put("id", item.getName().substring(0, 36));
                    file.put("name", item.getName().substring(37));
                    file.put("path", item.getAbsolutePath()); file.put("size", item.length());
                    notifyListeners("fileReceived", file, true);
                }, transferPage);
                receiver.start(15000, true);
            }
            JSArray urls = new JSArray();
            for (String address : addresses) { urls.put("http://" + address + ":" + receiver.getListeningPort() + "/" + receiver.token + "/"); }
            JSObject result = new JSObject(); result.put("urls", urls); call.resolve(result);
        } catch (Exception error) {
            if (receiver != null) { receiver.stop(); receiver = null; }
            call.reject("Unable to start LAN file reception: " + error.getMessage());
        }
    }

    @PluginMethod
    public synchronized void stopReceiver(PluginCall call) {
        if (receiver != null) { receiver.stop(); receiver = null; }
        call.resolve();
    }

    @PluginMethod
    public void listUploads(PluginCall call) {
        JSArray files = new JSArray();
        File[] items = directory().listFiles();
        if (items != null) {
            java.util.Arrays.sort(items, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
            for (File item : items) {
                if (!item.isFile() || !item.getName().matches("[a-f0-9-]{36}_.+")) { continue; }
                JSObject file = new JSObject();
                file.put("id", item.getName().substring(0, 36)); file.put("name", item.getName().substring(37));
                file.put("path", item.getAbsolutePath()); file.put("size", item.length()); files.put(file);
            }
        }
        JSObject result = new JSObject(); result.put("files", files); call.resolve(result);
    }

    @PluginMethod
    public void deleteUpload(PluginCall call) {
        String id = call.getString("id", "");
        if (!id.matches("[a-f0-9-]{36}")) { call.reject("Invalid file ID"); return; }
        File[] files = directory().listFiles();
        if (files != null) {
            for (File file : files) {
                if (file.getName().startsWith(id + "_") && !file.delete()) { call.reject("Unable to delete the file"); return; }
            }
        }
        call.resolve();
    }

    private void closeSignalResource() {
        SignalResourceDialog resource = signalResource;
        signalResource = null;
        if (resource != null) getActivity().runOnUiThread(() -> { if (resource.isShowing()) resource.dismiss(); });
    }

    @Override
    protected void handleOnPause() {
        closeSignalResource();
        noteBackground = true;
        notifyListeners("noteBackground", new JSObject().put("epoch", ++noteEpoch));
    }

    @Override
    protected void handleOnResume() {
        noteBackground = false;
        for (String id : new ArrayList<>(notes.keySet())) finishNote(id);
    }

    @Override
    protected synchronized void handleOnDestroy() {
        getContext().getApplicationContext().unregisterComponentCallbacks(modelMemory);
        getActivity().runOnUiThread(() -> {
            for (NoteTransfer transfer : notes.values()) if (transfer.note != null) transfer.note.remove();
            notes.clear();
            if (browsers != null) browsers.close();
            browsers = null;
        });
        if (VoiceWakeService.host == this) {
            VoiceWakeService.host = null;
            VoiceWakeService.hostCapturing = false;
        }
        synchronized (requests) {
            for (NetworkRequest request : new ArrayList<>(requests.values())) request.cancel();
        }
        closeSignalResource();
        stopBoardShare();
        inputDiscovery.shutdownNow();
        systemVoice.shutdownNow();
        imageEncoder.shutdownNow();
        if (receiver != null) { receiver.stop(); receiver = null; }
    }

    static final class Receiver extends NanoHTTPD {
        final String token = UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        private final File directory;
        private final AtomicInteger receiving = new AtomicInteger();
        private final java.util.function.Consumer<File> onReceived;
        private final String page;
        Receiver(File directory, java.util.function.Consumer<File> onReceived, String page) {
            super("0.0.0.0", 0); this.directory = directory; this.onReceived = onReceived; this.page = page;
        }

        private Response reply(Response.Status status, String mime, String body) {
            Response response = newFixedLengthResponse(status, mime, body);
            response.addHeader("Cache-Control", "no-store");
            response.addHeader("X-Content-Type-Options", "nosniff");
            response.addHeader("Referrer-Policy", "no-referrer");
            return response;
        }

        @Override
        public Response serve(IHTTPSession session) {
            String base = "/" + token + "/";
            if (!session.getUri().equals(base) && !session.getUri().equals(base + "upload")) { return reply(Response.Status.NOT_FOUND, MIME_PLAINTEXT, "The reception address is invalid or closed"); }
            if (session.getMethod() == Method.GET && session.getUri().equals(base)) {
                return reply(Response.Status.OK, "text/html; charset=utf-8", PageLocalization.render(page));
            }
            if (session.getMethod() != Method.POST || !session.getUri().equals(base + "upload")) { return reply(Response.Status.METHOD_NOT_ALLOWED, MIME_PLAINTEXT, "Unsupported operation"); }
            String name = session.getParms().get("name");
            if (name == null || name.length() > 160 || !name.toLowerCase(java.util.Locale.ROOT).matches(".+\\.(ppt|pptx|pps|ppsx|doc|docx|xls|xlsx|csv|odt|ods|odp|rtf|txt|pdf|png|jpg|jpeg|webp|gif)") || name.contains("/") || name.contains("\\") || name.chars().anyMatch(c -> c < 32)) { return reply(Response.Status.BAD_REQUEST, MIME_PLAINTEXT, "Unsupported filename or file format"); }
            long length;
            try { length = Long.parseLong(session.getHeaders().getOrDefault("content-length", "0")); } catch (NumberFormatException error) { length = 0; }
            if (length <= 0 || length > 104857600) { return reply(Response.Status.BAD_REQUEST, MIME_PLAINTEXT, "The file is empty or exceeds 100 MB"); }
            if (directory.getUsableSpace() < length + 52428800) { return reply(Response.Status.INTERNAL_ERROR, MIME_PLAINTEXT, "Insufficient whiteboard storage"); }
            if (!receiving.compareAndSet(0, 1)) { return reply(Response.Status.SERVICE_UNAVAILABLE, MIME_PLAINTEXT, "The board is receiving a file; try again shortly"); }
            File target = new File(directory, UUID.randomUUID().toString() + "_" + name);
            try {
                File pending = new File(directory, ".pending-" + UUID.randomUUID());
                try (FileOutputStream output = new FileOutputStream(pending)) {
                    InputStream input = session.getInputStream();
                    byte[] buffer = new byte[65536];
                    long remaining = length;
                    while (remaining > 0) {
                        int read = input.read(buffer, 0, (int) Math.min(buffer.length, remaining));
                        if (read < 0) { throw new IOException("Incomplete file transfer"); }
                        output.write(buffer, 0, read);
                        remaining -= read;
                    }
                } catch (IOException error) {
                    pending.delete();
                    throw error;
                }
                if (!pending.renameTo(target)) { pending.delete(); throw new IOException("Unable to save the file"); }
                if (onReceived != null) { onReceived.accept(target); }
                return reply(Response.Status.OK, MIME_PLAINTEXT, "Upload complete");
            } catch (IOException error) {
                target.delete();
                return reply(Response.Status.INTERNAL_ERROR, MIME_PLAINTEXT, "Upload failed; retry");
            } finally { receiving.set(0); }
        }
    }
}
