package com.fcjy.fcboard;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.graphics.Point;
import android.graphics.Rect;
import android.graphics.SurfaceTexture;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.os.*;
import android.util.Base64;
import android.view.Gravity;
import android.view.Surface;
import android.view.TextureView;
import android.view.WindowManager;
import android.widget.FrameLayout;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.Arrays;

@CapacitorPlugin(name = "FcboardRecordingCapture", permissions = {
    @Permission(alias = "microphone", strings = Manifest.permission.RECORD_AUDIO),
    @Permission(alias = "camera", strings = Manifest.permission.CAMERA)
})
public final class RecordingCapturePlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Messenger replies = new Messenger(new Handler(Looper.getMainLooper(), this::receive));
    private String id;
    private String mode;
    private Messenger service;
    private IBinder.DeathRecipient serviceDeath;
    private PluginCall opening;
    private PluginCall changing;
    private boolean paused;
    private TextureView monitor;
    private String previewOwner;
    private JSObject previewBounds;
    private JSObject previewOcclusion;
    private FrameLayout previewLayer;
    private final Rect previewHole = new Rect();
    private Surface monitorSurface;
    private int previewWidth, previewHeight, previewSensorOrientation;
    private final Runnable expired = () -> {
        fail("Recording service did not respond");
        getContext().stopService(new Intent(getContext(), RecordingCaptureService.class));
    };

    @PluginMethod public void start(PluginCall call) {
        main.post(() -> {
            String requested = call.getString("mode", "");
            if (id != null || !Arrays.asList("audio", "screen", "camera", "combined").contains(requested)) {
                call.reject("Recording is already active or the mode is invalid");
                return;
            }
            id = call.getString("id");
            if (!RecordingPackage.validId(id)) { id = null; call.reject("Invalid recording identifier"); return; }
            mode = requested;
            opening = call;
            String[] permissions = hasCamera() ? new String[]{"microphone", "camera"} : new String[]{"microphone"};
            boolean ready = true;
            for (String alias : permissions) ready &= getPermissionState(alias) == PermissionState.GRANTED;
            if (ready) permitted(call);
            else requestPermissionForAliases(permissions, call, "permitted");
        });
    }

    private boolean hasCamera() { return "camera".equals(mode) || "combined".equals(mode); }
    private boolean hasScreen() { return "screen".equals(mode) || "combined".equals(mode); }

    @PermissionCallback private void permitted(PluginCall call) {
        if (opening != call) return;
        if (getPermissionState("microphone") != PermissionState.GRANTED ||
            hasCamera() && getPermissionState("camera") != PermissionState.GRANTED) {
            fail("Allow microphone and camera access to record");
            return;
        }
        if (!hasScreen()) { launch(null); return; }
        try {
            MediaProjectionManager manager = getContext().getSystemService(MediaProjectionManager.class);
            Intent consent = Build.VERSION.SDK_INT >= 34
                ? manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
                : manager.createScreenCaptureIntent();
            startActivityForResult(call, consent, "screenConsent");
        } catch (RuntimeException failure) { fail(failure.toString()); }
    }

    @ActivityCallback private void screenConsent(PluginCall call, ActivityResult result) {
        if (call == null || opening != call) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            fail("Screen recording permission was not granted");
        } else launch(result.getData());
    }

    @SuppressWarnings("deprecation")
    private void launch(Intent consent) {
        Intent command = new Intent(getContext(), RecordingCaptureService.class)
            .putExtra("id", id).putExtra("mode", mode).putExtra("reply", replies)
            .putExtra("grant", consent).putExtra("density", getContext().getResources().getDisplayMetrics().densityDpi);
        android.view.WindowManager windows = getActivity().getWindowManager();
        Point dimensions = new Point();
        if (Build.VERSION.SDK_INT >= 30) {
            Rect bounds = windows.getMaximumWindowMetrics().getBounds();
            dimensions.set(bounds.width(), bounds.height());
        } else windows.getDefaultDisplay().getRealSize(dimensions);
        command.putExtra("width", dimensions.x).putExtra("height", dimensions.y)
            .putExtra("rotation", windows.getDefaultDisplay().getRotation() * 90);
        try {
            getContext().startForegroundService(command);
            main.postDelayed(expired, 22000);
        } catch (RuntimeException failure) { fail(failure.toString()); }
    }

    @PluginMethod public void control(PluginCall call) {
        main.post(() -> {
            String action = call.getString("action", "");
            if (id == null || !id.equals(call.getString("id"))) { call.reject("No active recording"); return; }
            if ("discard".equals(action)) {
                if (service == null) {
                    getContext().stopService(new Intent(getContext(), RecordingCaptureService.class));
                    fail("Recording was cancelled");
                } else if (!send(RecordingCaptureService.DISCARD, new Bundle())) fail("Recording stopped");
                call.resolve();
                return;
            }
            int command;
            switch (action) {
                case "stop": command = RecordingCaptureService.STOP; break;
                case "pause": command = RecordingCaptureService.PAUSE; break;
                case "resume": command = RecordingCaptureService.RESUME; break;
                default: call.reject("Unknown recording command"); return;
            }
            if (command == RecordingCaptureService.STOP) {
                if (!send(command, new Bundle())) { fail("Recording stopped"); call.reject("Recording stopped"); return; }
                main.removeCallbacks(expired);
                main.postDelayed(expired, 120000);
                call.resolve();
            } else if (changing == null) {
                changing = call;
                if (!send(command, new Bundle())) fail("Recording stopped");
            } else call.reject("A recording command is pending");
        });
    }

    @PluginMethod public void acknowledge(PluginCall call) {
        main.post(() -> {
            if (id != null && id.equals(call.getString("id"))) send(RecordingCaptureService.PCM, new Bundle());
            call.resolve();
        });
    }

    @PluginMethod public void preview(PluginCall call) {
        main.post(() -> {
            String owner = call.getString("id", "");
            JSObject rect = call.getObject("bounds");
            if (RecordingPackage.validId(owner) && (id == null || id.equals(owner))) {
                if (rect != null) {
                    previewOwner = owner;
                    previewBounds = rect;
                    previewOcclusion = call.getObject("occlusion");
                    placePreview();
                } else if (owner.equals(previewOwner)) {
                    previewOwner = null;
                    previewBounds = null;
                    previewOcclusion = null;
                    closePreview();
                }
            }
            call.resolve(new JSObject().put("aspect", previewAspect()));
        });
    }

    private double previewAspect() {
        if (previewWidth <= 0 || previewHeight <= 0) return 0;
        android.view.Display display = getBridge().getWebView().getDisplay();
        int rotation = display == null ? 0 : display.getRotation() * 90;
        boolean turns = (previewSensorOrientation + rotation) % 180 != 0;
        return turns ? (double) previewHeight / previewWidth : (double) previewWidth / previewHeight;
    }

    private void placePreview() {
        JSObject rect = previewBounds;
        if (rect == null || id == null || !id.equals(previewOwner) || !hasCamera() ||
                previewWidth < 1 || previewHeight < 1) return;
        WindowManager windows = getActivity().getWindowManager();
        IBinder token = getBridge().getWebView().getWindowToken();
        if (token == null || getActivity().isFinishing()) return;
        double viewport = rect.optDouble("viewport", 0);
        double scale = viewport > 0 ? getBridge().getWebView().getWidth() / viewport : 0;
        int width = (int) Math.round(rect.optDouble("width", 0) * scale);
        int height = (int) Math.round(rect.optDouble("height", 0) * scale);
        if (width < 1 || height < 1) {
            closePreview();
            return;
        }
        int[] board = new int[2];
        getBridge().getWebView().getLocationOnScreen(board);
        int x = (int) Math.round(rect.optDouble("x", 0) * scale);
        int y = (int) Math.round(rect.optDouble("y", 0) * scale);
        int flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
            | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
            | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED;
        // The combined recording stores the camera track independently. Keep
        // its monitor out of the display projection so replay shows one copy.
        if (hasScreen()) flags |= WindowManager.LayoutParams.FLAG_SECURE;
        WindowManager.LayoutParams window = new WindowManager.LayoutParams(width, height,
            WindowManager.LayoutParams.TYPE_APPLICATION_PANEL, flags, PixelFormat.TRANSLUCENT);
        window.token = token;
        window.gravity = Gravity.TOP | Gravity.LEFT;
        window.x = board[0] + x;
        window.y = board[1] + y;
        window.setTitle("Fcboard camera monitor");
        if (monitor == null) {
            previewLayer = new FrameLayout(getActivity()) {
                @Override protected void dispatchDraw(android.graphics.Canvas canvas) {
                    int saved = canvas.save();
                    if (!previewHole.isEmpty()) canvas.clipOutRect(previewHole);
                    super.dispatchDraw(canvas);
                    canvas.restoreToCount(saved);
                }
            };
            monitor = new TextureView(getActivity());
            monitor.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
                public void onSurfaceTextureAvailable(SurfaceTexture texture, int width, int height) {
                    if (previewWidth > 0 && previewHeight > 0) {
                        texture.setDefaultBufferSize(previewWidth, previewHeight);
                    }
                    monitorSurface = new Surface(texture);
                    setPreview(monitorSurface);
                }
                public void onSurfaceTextureSizeChanged(SurfaceTexture texture, int width, int height) { }
                public void onSurfaceTextureUpdated(SurfaceTexture texture) { }
                public boolean onSurfaceTextureDestroyed(SurfaceTexture texture) {
                    releaseMonitorSurface();
                    return true;
                }
            });
        }
        // TextureView applies the sensor transform to the buffer. The
        // view still needs the display rotation and a centered fit.
        boolean sensorTurns = previewSensorOrientation % 180 != 0;
        int contentWidth = sensorTurns ? previewHeight : previewWidth;
        int contentHeight = sensorTurns ? previewWidth : previewHeight;
        android.view.Display display = getBridge().getWebView().getDisplay();
        int rotation = display == null ? 0 : display.getRotation() * 90;
        boolean displayTurns = rotation % 180 != 0;
        double fit = Math.min((double) width / (displayTurns ? contentHeight : contentWidth),
            (double) height / (displayTurns ? contentWidth : contentHeight));
        int fittedWidth = Math.max(1, (int) Math.round(contentWidth * fit));
        int fittedHeight = Math.max(1, (int) Math.round(contentHeight * fit));
        monitor.setRotation(-rotation);
        FrameLayout.LayoutParams place = new FrameLayout.LayoutParams(fittedWidth, fittedHeight);
        place.leftMargin = (width - fittedWidth) / 2;
        place.topMargin = (height - fittedHeight) / 2;
        if (previewOcclusion == null) {
            previewHole.setEmpty();
        } else {
            int left = (int) Math.round(previewOcclusion.optDouble("x") * scale) - x;
            int top = (int) Math.round(previewOcclusion.optDouble("y") * scale) - y;
            previewHole.set(left, top, left + (int)Math.round(previewOcclusion.optDouble("width") * scale),
                top + (int)Math.round(previewOcclusion.optDouble("height") * scale));
        }
        if (monitor.getParent() == null) previewLayer.addView(monitor, place);
        else monitor.setLayoutParams(place);
        try {
            if (previewLayer.getParent() == null) windows.addView(previewLayer, window);
            else windows.updateViewLayout(previewLayer, window);
            previewLayer.invalidate();
        } catch (WindowManager.BadTokenException | IllegalArgumentException unavailable) {
            closePreview();
        }
    }

    private void setPreview(Surface surface) {
        Bundle data = new Bundle();
        if (surface != null) data.putParcelable("surface", surface);
        send(RecordingCaptureService.PREVIEW, data);
    }

    private void closePreview() {
        if (previewLayer != null) {
            if (previewLayer.getParent() != null) {
                getActivity().getWindowManager().removeViewImmediate(previewLayer);
            }
            previewLayer = null;
            monitor = null;
            previewHole.setEmpty();
            releaseMonitorSurface();
        }
    }

    private void releaseMonitorSurface() {
        if (monitorSurface != null) {
            setPreview(null);
            monitorSurface.release();
            monitorSurface = null;
        }
    }

    private boolean receive(Message event) {
        Bundle data = event.getData();
        if (event.what == RecordingCaptureService.FINISHED && !java.util.Objects.equals(id, data.getString("id"))) {
            releaseTracks(data);
            return true;
        }
        if (id == null || !id.equals(data.getString("id"))) return true;
        switch (event.what) {
            case RecordingCaptureService.CAMERA_FORMAT:
                previewWidth = data.getInt("previewWidth");
                previewHeight = data.getInt("previewHeight");
                previewSensorOrientation = data.getInt("previewSensorOrientation");
                service = event.replyTo;
                placePreview();
                notifyListeners("recordingCameraFormat", new JSObject().put("id", id).put("aspect", previewAspect()));
                break;
            case RecordingCaptureService.READY:
                service = event.replyTo;
                main.removeCallbacks(expired);
                IBinder binder = service.getBinder();
                serviceDeath = () -> main.post(() -> {
                    if (service != null && service.getBinder().equals(binder)) fail("Recording service stopped");
                });
                try { binder.linkToDeath(serviceDeath, 0); }
                catch (RemoteException error) { serviceDeath = null; fail("Recording service stopped"); return true; }
                if (opening != null) { opening.resolve(); opening = null; }
                break;
            case RecordingCaptureService.PCM:
                byte[] bytes = data.getByteArray("pcm");
                if (paused && bytes != null) VoiceWakeService.recordingAudio(bytes);
                if (hasListeners("recordingAudio")) {
                    if (bytes != null) notifyListeners("recordingAudio", new JSObject().put("id", id)
                        .put("pcm", Base64.encodeToString(bytes, Base64.NO_WRAP)));
                } else send(RecordingCaptureService.PCM, new Bundle());
                break;
            case RecordingCaptureService.CHANGED:
                paused = data.getBoolean("paused");
                if (changing != null) { changing.resolve(); changing = null; }
                break;
            case RecordingCaptureService.FINISHED:
                JSObject result = new JSObject().put("id", id).put("duration", data.getDouble("duration"));
                if (data.getBoolean("discarded")) result.put("discarded", true);
                Bundle primary = data.getBundle("blob");
                Bundle camera = data.getBundle("cameraBlob");
                if (primary != null) result.put("blob", track(primary));
                if (camera != null) result.put("cameraBlob", track(camera));
                if (data.getString("thumbnail") != null) result.put("thumbnail", data.getString("thumbnail"));
                if (hasListeners("recordingFinished")) notifyListeners("recordingFinished", result);
                else releaseTracks(data);
                reset();
                break;
            case RecordingCaptureService.FAILED: fail(data.getString("error", "Recording failed")); break;
            default: break;
        }
        return true;
    }

    private void releaseTracks(Bundle data) {
        RecordingStorage storage = new RecordingStorage(getContext().getNoBackupFilesDir());
        for (String key : new String[]{"blob", "cameraBlob"}) {
            Bundle track = data.getBundle(key);
            if (track != null) {
                try { storage.delete(track.getString("storedId"), track.getString("type")); }
                catch (java.io.IOException ignored) { }
            }
        }
    }

    private static JSObject track(Bundle info) {
        return new JSObject().put("storedId", info.getString("storedId"))
            .put("type", info.getString("type")).put("size", info.getLong("size"));
    }

    private boolean send(int command, Bundle data) {
        if (service == null) return false;
        data.putString("id", id);
        Message request = Message.obtain(null, command);
        request.setData(data);
        try { service.send(request); return true; }
        catch (RemoteException gone) { return false; }
    }

    private void fail(String detail) {
        if (opening != null) opening.reject(detail);
        else if (id != null) notifyListeners("recordingFinished", new JSObject().put("id", id).put("error", detail));
        reset();
    }

    private void reset() {
        paused = false;
        main.removeCallbacks(expired);
        closePreview();
        previewOwner = null;
        previewBounds = null;
        previewOcclusion = null;
        previewWidth = previewHeight = previewSensorOrientation = 0;
        if (changing != null) changing.reject("Recording stopped");
        changing = null;
        opening = null;
        if (service != null && serviceDeath != null) service.getBinder().unlinkToDeath(serviceDeath, 0);
        serviceDeath = null;
        service = null;
        id = null;
        mode = null;
    }

    @Override protected void handleOnDestroy() {
        main.post(() -> {
            if (id != null && !send(RecordingCaptureService.DISCARD, new Bundle()))
                getContext().stopService(new Intent(getContext(), RecordingCaptureService.class));
            reset();
        });
    }
}
