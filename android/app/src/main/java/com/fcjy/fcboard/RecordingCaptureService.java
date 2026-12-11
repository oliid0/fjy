package com.fcjy.fcboard;

import android.Manifest;
import android.app.*;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.hardware.camera2.*;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.MediaRecorder;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.*;
import android.os.Process;
import android.util.Range;
import android.util.Size;
import android.view.Surface;
import java.io.File;
import java.io.IOException;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.UUID;

/** The display compositor and the camera feed encoder surfaces directly. */
public final class RecordingCaptureService extends Service {
    static final int READY = 1, PCM = 2, FINISHED = 3, FAILED = 4, CHANGED = 5, CAMERA_FORMAT = 6;
    static final int STOP = 10, PAUSE = 11, RESUME = 12, DISCARD = 13, PREVIEW = 14;
    private HandlerThread thread;
    private Handler capture;
    private Messenger commands;
    private Messenger client;
    private IBinder.DeathRecipient clientDeath;
    private String id;
    private String mode;
    private boolean lowRam;
    private boolean started;
    private boolean finishing;
    private int rotation;
    private RecordingAudio sound;
    private MediaRecorder screen;
    private MediaRecorder camera;
    private MediaProjection projection;
    private VirtualDisplay display;
    private CameraDevice device;
    private CameraCaptureSession session;
    private Surface screenInput;
    private Surface cameraInput;
    private Surface preview;
    private Range<Integer> frameRate;
    private int cameraConfiguration;
    private Size cameraPreviewSize;
    private int previewSensorOrientation;
    private File soundFile, screenFile, cameraFile, joinedFile;
    private long began, pausedAt, pausedFor;
    private final RecordingPcmQueue pcm = new RecordingPcmQueue();
    private final Runnable startDeadline = () -> fail(new IOException("Recording capture did not start"));
    private final Runnable storageCheck = this::checkStorage;
    private final Runnable previewUpdate = () -> {
        if (device != null && !finishing) configureCamera(started);
    };

    @Override public void onCreate() {
        super.onCreate();
        thread = new HandlerThread("recording-capture", Process.THREAD_PRIORITY_BACKGROUND);
        thread.start();
        capture = new Handler(thread.getLooper(), this::command);
        commands = new Messenger(capture);
    }

    @Override public IBinder onBind(Intent intent) { return commands.getBinder(); }

    @Override public int onStartCommand(Intent intent, int flags, int request) {
        if (intent == null) { stopSelf(request); return START_NOT_STICKY; }
        if ("stop".equals(intent.getAction())) {
            capture.post(() -> finish(false));
            return START_NOT_STICKY;
        }
        Messenger receiver = parcelable(intent, "reply", Messenger.class);
        if (id != null) {
            Bundle rejected = new Bundle();
            rejected.putString("id", intent.getStringExtra("id"));
            rejected.putString("error", "A recording is already active");
            send(receiver, FAILED, rejected);
            return START_NOT_STICKY;
        }
        id = intent.getStringExtra("id");
        client = receiver;
        try {
            if (client != null) {
                clientDeath = () -> capture.post(() -> finish(true));
                client.getBinder().linkToDeath(clientDeath, 0);
            }
        } catch (RemoteException gone) { clientDeath = null; stopSelf(); return START_NOT_STICKY; }
        mode = intent.getStringExtra("mode");
        rotation = intent.getIntExtra("rotation", 0);
        try {
            showNotification();
            lowRam = FcboardApplication.constrainedDevice(this);
            capture.post(() -> prepare(intent));
            capture.postDelayed(startDeadline, 15000);
        } catch (RuntimeException failure) {
            capture.post(() -> fail(failure));
        }
        return START_NOT_STICKY;
    }

    @SuppressWarnings("deprecation")
    private static <T extends Parcelable> T parcelable(Intent intent, String key, Class<T> type) {
        return Build.VERSION.SDK_INT >= 33 ? intent.getParcelableExtra(key, type) : intent.getParcelableExtra(key);
    }

    private boolean hasScreen() { return "screen".equals(mode) || "combined".equals(mode); }
    private boolean hasCamera() { return "camera".equals(mode) || "combined".equals(mode); }

    private void showNotification() {
        NotificationChannel channel = new NotificationChannel("recording", getString(R.string.recording_notification_title), NotificationManager.IMPORTANCE_LOW);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
        PendingIntent stop = PendingIntent.getService(this, 720,
            new Intent(this, RecordingCaptureService.class).setAction("stop"),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification note = new Notification.Builder(this, channel.getId())
            .setContentTitle(getString(R.string.recording_notification_title))
            .setSmallIcon(android.R.drawable.presence_video_online)
            .setOngoing(true).setShowWhen(true).setUsesChronometer(true)
            .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_pause, getString(R.string.recording_notification_stop), stop).build())
            .build();
        if (Build.VERSION.SDK_INT >= 30) {
            int types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            if (hasScreen()) types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION;
            if (hasCamera()) types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
            startForeground(720, note, types);
        } else if (Build.VERSION.SDK_INT >= 29 && hasScreen()) {
            startForeground(720, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        } else startForeground(720, note);
    }

    private RecordingStorage storage() { return new RecordingStorage(getNoBackupFilesDir()); }

    private void prepare(Intent intent) {
        try {
            soundFile = storage().start(getCacheDir());
            if (hasScreen()) {
                MediaProjectionManager manager = getSystemService(MediaProjectionManager.class);
                Intent grant = parcelable(intent, "grant", Intent.class);
                projection = manager.getMediaProjection(Activity.RESULT_OK, grant);
                if (projection == null) throw new IOException("Screen recording permission expired");
                projection.registerCallback(new MediaProjection.Callback() {
                    @Override public void onStop() { finish(false); }
                }, capture);
                int sourceWidth = intent.getIntExtra("width", 1280);
                int sourceHeight = intent.getIntExtra("height", 720);
                double scale = Math.min(1, (lowRam ? 768.0 : 1280.0) / Math.max(sourceWidth, sourceHeight));
                int width = Math.max(16, ((int) (sourceWidth * scale)) & ~15);
                int height = Math.max(16, ((int) (sourceHeight * scale)) & ~15);
                screenFile = storage().start(getCacheDir());
                screen = recorder(screenFile, new Size(width, height), lowRam ? 12 : 20, lowRam ? 850000 : 1500000, 0);
                screenInput = screen.getSurface();
                int density = intent.getIntExtra("density", getResources().getDisplayMetrics().densityDpi);
                display = projection.createVirtualDisplay("Fcboard recording", width, height,
                    Math.max(1, (int) (density * scale)), DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                    screenInput, null, capture);
                if (display == null) throw new IOException("Unable to create recording display");
            }
            if (hasCamera()) openCamera();
            else begin();
        } catch (IOException | RuntimeException | CameraAccessException failure) { fail(failure); }
    }

    @SuppressWarnings("deprecation")
    private MediaRecorder recorder(File output, Size size, int fps, int bitrate, int orientation) throws IOException {
        MediaRecorder encoder = Build.VERSION.SDK_INT >= 31 ? new MediaRecorder(this) : new MediaRecorder();
        try {
            encoder.setVideoSource(MediaRecorder.VideoSource.SURFACE);
            encoder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            encoder.setOutputFile(output.getPath());
            encoder.setVideoEncoder(MediaRecorder.VideoEncoder.H264);
            encoder.setVideoSize(size.getWidth(), size.getHeight());
            encoder.setVideoFrameRate(fps);
            encoder.setVideoEncodingBitRate(bitrate);
            encoder.setOrientationHint(orientation);
            encoder.setMaxFileSize(RecordingPackage.MAX_BYTES - 48L * 1024 * 1024);
            encoder.setOnErrorListener((source, what, extra) -> capture.post(() -> fail(new IOException("Video encoder error " + what + ":" + extra))));
            encoder.setOnInfoListener((source, what, extra) -> {
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_APPROACHING ||
                    what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_REACHED) capture.post(() -> finish(false));
            });
            encoder.prepare();
            return encoder;
        } catch (IOException | RuntimeException failure) {
            encoder.release();
            throw failure;
        }
    }

    private void openCamera() throws CameraAccessException, IOException {
        CameraManager manager = getSystemService(CameraManager.class);
        String selected = null;
        CameraCharacteristics specs = null;
        for (String candidate : manager.getCameraIdList()) {
            CameraCharacteristics info = manager.getCameraCharacteristics(candidate);
            if (info.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP) == null) continue;
            if (selected == null || Integer.valueOf(CameraCharacteristics.LENS_FACING_FRONT).equals(info.get(CameraCharacteristics.LENS_FACING))) {
                selected = candidate;
                specs = info;
                if (Integer.valueOf(CameraCharacteristics.LENS_FACING_FRONT).equals(info.get(CameraCharacteristics.LENS_FACING))) break;
            }
        }
        if (specs == null || checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED)
            throw new IOException("No camera is available");
        StreamConfigurationMap map = specs.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
        Size[] sizes = map.getOutputSizes(MediaRecorder.class);
        int maxSide = lowRam || hasScreen() ? 640 : 1280;
        Comparator<Size> pixels = Comparator.comparingLong(value -> (long) value.getWidth() * value.getHeight());
        Size size = sizes == null ? null : Arrays.stream(sizes)
            .filter(value -> Math.max(value.getWidth(), value.getHeight()) <= maxSide)
            .max(pixels).orElseGet(() -> Arrays.stream(sizes).min(pixels).orElse(null));
        if (size == null) throw new IOException("No supported recording camera size");
        Size[] previews = map.getOutputSizes(android.graphics.SurfaceTexture.class);
        final double aspect = (double) size.getWidth() / size.getHeight();
        cameraPreviewSize = previews == null ? size : Arrays.stream(previews)
            .filter(value -> value.getWidth() >= 240 && value.getWidth() <= size.getWidth() &&
                value.getHeight() <= size.getHeight())
            .min(Comparator.comparingDouble((Size value) ->
                Math.abs((double)value.getWidth() / value.getHeight() - aspect))
                .thenComparingLong(value -> (long)value.getWidth() * value.getHeight())).orElse(size);
        int wanted = lowRam || hasScreen() ? 15 : 24;
        Range<Integer>[] rates = specs.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES);
        frameRate = rates == null ? null : Arrays.stream(rates).min(Comparator.comparingInt(
            rate -> Math.abs(rate.getUpper() - wanted) * 2 + Math.abs(rate.getLower() - wanted))).orElse(null);
        Integer sensor = specs.get(CameraCharacteristics.SENSOR_ORIENTATION);
        previewSensorOrientation = sensor == null ? 0 : sensor;
        boolean front = Integer.valueOf(CameraCharacteristics.LENS_FACING_FRONT).equals(specs.get(CameraCharacteristics.LENS_FACING));
        int orientation = (previewSensorOrientation + (front ? rotation : -rotation) + 360) % 360;
        Bundle format = new Bundle();
        format.putInt("previewWidth", cameraPreviewSize.getWidth());
        format.putInt("previewHeight", cameraPreviewSize.getHeight());
        format.putInt("previewSensorOrientation", previewSensorOrientation);
        event(CAMERA_FORMAT, format);
        manager.openCamera(selected, new CameraDevice.StateCallback() {
            @Override public void onOpened(CameraDevice opened) {
                if (finishing) { opened.close(); return; }
                device = opened;
                configureCamera(false);
            }
            @Override public void onDisconnected(CameraDevice lost) {
                lost.close();
                if (!finishing) finish(false);
            }
            @Override public void onError(CameraDevice lost, int error) {
                lost.close();
                fail(new IOException("Camera disconnected: " + error));
            }
        }, capture);
        cameraFile = storage().start(getCacheDir());
        camera = recorder(cameraFile, size, frameRate == null ? wanted : frameRate.getUpper(),
            lowRam || hasScreen() ? 550000 : 1500000, orientation);
        cameraInput = camera.getSurface();
    }

    @SuppressWarnings("deprecation")
    private void configureCamera(boolean changing) {
        Surface monitor = preview;
        if (monitor != null && !monitor.isValid()) monitor = null;
        final Surface view = monitor;
        int configuration = ++cameraConfiguration;
        try {
            CaptureRequest.Builder request = device.createCaptureRequest(CameraDevice.TEMPLATE_RECORD);
            request.addTarget(cameraInput);
            if (view != null) request.addTarget(view);
            if (frameRate != null) request.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, frameRate);
            CaptureRequest frames = request.build();
            device.createCaptureSession(view == null ? Collections.singletonList(cameraInput) : Arrays.asList(cameraInput, view),
                new CameraCaptureSession.StateCallback() {
                    @Override public void onConfigured(CameraCaptureSession open) {
                        if (finishing || configuration != cameraConfiguration) { open.close(); return; }
                        session = open;
                        try {
                            session.setRepeatingRequest(frames, null, capture);
                            if (!changing) begin();
                        } catch (CameraAccessException | RuntimeException error) {
                            if (view == null) fail(error);
                            else { preview = null; configureCamera(changing); }
                        }
                    }
                    @Override public void onConfigureFailed(CameraCaptureSession open) {
                        open.close();
                        if (finishing || configuration != cameraConfiguration) return;
                        if (view == null) fail(new IOException("Unable to configure the recording camera"));
                        else { preview = null; configureCamera(changing); }
                    }
                }, capture);
        } catch (CameraAccessException | RuntimeException failure) {
            if (view == null) fail(failure);
            else { preview = null; configureCamera(changing); }
        }
    }

    private void begin() {
        if (finishing) return;
        try {
            began = SystemClock.elapsedRealtime();
            if (screen != null) screen.start();
            if (camera != null) camera.start();
            sound = new RecordingAudio(this, android.media.MediaRecorder.AudioSource.VOICE_RECOGNITION, soundFile, bytes -> {
                if (pcm.offer(bytes)) capture.post(this::sendNextPcm);
            }, failure -> capture.post(() -> fail(failure)));
            if (screen == null && camera == null) began = sound.startedAt;
            started = true;
            capture.removeCallbacks(startDeadline);
            capture.postDelayed(storageCheck, 15000);
            event(READY, new Bundle());
        } catch (IOException | RuntimeException failure) { fail(failure); }
    }

    private void sendNextPcm() {
        byte[] bytes = pcm.next();
        if (bytes != null && !sendPcm(bytes)) pcm.close(false);
    }

    private boolean sendPcm(byte[] bytes) {
        Bundle packet = new Bundle();
        packet.putByteArray("pcm", bytes);
        return event(PCM, packet);
    }

    private void checkStorage() {
        File video = hasScreen() ? screenFile : cameraFile;
        long bytes = soundFile.length() + (video == null ? 0 : video.length());
        if (bytes >= RecordingPackage.MAX_BYTES - 4L * 1024 * 1024) finish(false);
        else capture.postDelayed(storageCheck, 15000);
    }

    private boolean command(Message message) {
        Bundle data = message.getData();
        if (!java.util.Objects.equals(id, data.getString("id"))) return true;
        try {
            switch (message.what) {
                case PCM: sendNextPcm(); break;
                case STOP: finish(false); break;
                case DISCARD: finish(true); break;
                case PREVIEW:
                    if (preview != null) preview.release();
                    preview = data.getParcelable("surface");
                    capture.removeCallbacks(previewUpdate);
                    capture.postDelayed(previewUpdate, preview == null ? 100 : 0);
                    break;
                case PAUSE:
                case RESUME:
                    if (!started || finishing) throw new IOException("No active recording");
                    boolean pause = message.what == PAUSE;
                    if (pause != (pausedAt != 0)) {
                        long now = SystemClock.elapsedRealtime();
                        sound.pause(pause);
                        if (screen != null) { if (pause) screen.pause(); else screen.resume(); }
                        if (camera != null) { if (pause) camera.pause(); else camera.resume(); }
                        if (pause) pausedAt = now;
                        else { pausedFor += now - pausedAt; pausedAt = 0; }
                    }
                    Bundle answer = new Bundle();
                    answer.putBoolean("paused", pause);
                    event(CHANGED, answer);
                    break;
                default: break;
            }
        } catch (IOException | RuntimeException failure) { fail(failure); }
        return true;
    }

    private void fail(Throwable failure) {
        if (finishing) return;
        shutdown(true, failure);
    }

    private void finish(boolean discard) {
        if (finishing) return;
        shutdown(discard, !discard && !started ? new IOException("Recording stopped before becoming ready") : null);
    }

    private void shutdown(boolean discard, Throwable failure) {
        finishing = true;
        capture.removeCallbacks(startDeadline);
        capture.removeCallbacks(storageCheck);
        capture.removeCallbacks(previewUpdate);
        Bundle saved = null;
        Bundle savedCamera = null;
        String mime = hasScreen() || hasCamera() ? "video/mp4" : "audio/mp4";
        try {
            long end = pausedAt == 0 ? SystemClock.elapsedRealtime() : pausedAt;
            boolean keep = started && !discard && failure == null;
            if (sound != null) sound.close();
            for (byte[] bytes : pcm.close(keep)) {
                if (!sendPcm(bytes)) break;
            }
            try {
                if (keep && screen != null) screen.stop();
            } finally {
                if (keep && camera != null) camera.stop();
            }
            releaseVideo();
            if (failure != null) {
                sendFailure(failure);
                return;
            }
            if (!keep) {
                Bundle notice = new Bundle();
                notice.putBoolean("discarded", true);
                event(FINISHED, notice);
                return;
            }
            sound.check();
            File primary = hasScreen() ? screenFile : cameraFile;
            if (primary == null) primary = soundFile;
            else {
                joinedFile = storage().start(getCacheDir());
                RecordingMux.join(primary, soundFile, joinedFile, Math.max(0, sound.startedAt - began) * 1000);
                primary = joinedFile;
            }
            saved = store(primary, mime);
            if (hasScreen() && hasCamera()) savedCamera = store(cameraFile, "video/mp4");
            Bundle output = new Bundle();
            output.putBundle("blob", saved);
            if (savedCamera != null) output.putBundle("cameraBlob", savedCamera);
            output.putDouble("duration", (end - began - pausedFor) / 1000.0);
            if (!"audio".equals(mode)) {
                File video = storage().open(saved.getString("storedId"), mime, saved.getLong("size"));
                try { output.putString("thumbnail", RecordingFrames.jpeg(video, 0, 144)); }
                catch (IOException | RuntimeException | OutOfMemoryError ignored) { }
            }
            if (event(FINISHED, output)) {
                saved = null;
                savedCamera = null;
            }
        } catch (IOException | RuntimeException failureWhileSaving) { sendFailure(failureWhileSaving); }
        finally {
            pcm.close(false);
            releaseVideo();
            for (File file : new File[]{soundFile, screenFile, cameraFile, joinedFile}) {
                if (file != null) file.delete();
            }
            try {
                if (saved != null) storage().delete(saved.getString("storedId"), mime);
                if (savedCamera != null) storage().delete(savedCamera.getString("storedId"), "video/mp4");
            } catch (IOException ignored) { }
            if (clientDeath != null) {
                client.getBinder().unlinkToDeath(clientDeath, 0);
                clientDeath = null;
            }
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
        }
    }

    private Bundle store(File source, String mime) throws IOException {
        String track = UUID.randomUUID().toString();
        long size = source.length();
        if (size < 1 || size > RecordingPackage.MAX_BYTES) throw new IOException("Invalid recording file size");
        storage().finish(source, track, mime);
        Bundle data = new Bundle();
        data.putString("storedId", track);
        data.putString("type", mime);
        data.putLong("size", size);
        return data;
    }

    private void releaseVideo() {
        if (session != null) { session.close(); session = null; }
        if (device != null) { device.close(); device = null; }
        if (display != null) { display.release(); display = null; }
        if (projection != null) { projection.stop(); projection = null; }
        if (screen != null) { screen.release(); screen = null; }
        if (camera != null) { camera.release(); camera = null; }
        if (screenInput != null) { screenInput.release(); screenInput = null; }
        if (cameraInput != null) { cameraInput.release(); cameraInput = null; }
        if (preview != null) { preview.release(); preview = null; }
    }

    private void sendFailure(Throwable error) {
        Bundle data = new Bundle();
        data.putString("error", error.getMessage() == null ? error.toString() : error.getMessage());
        event(FAILED, data);
    }

    private boolean event(int type, Bundle data) {
        data.putString("id", id);
        return send(client, type, data);
    }

    private boolean send(Messenger receiver, int type, Bundle data) {
        if (receiver == null) return false;
        Message event = Message.obtain(null, type);
        event.setData(data);
        event.replyTo = commands;
        try { receiver.send(event); return true; }
        catch (RemoteException closed) { return false; }
    }

    @Override public void onDestroy() {
        capture.post(() -> {
            if (!finishing) shutdown(true, null);
            thread.quitSafely();
        });
        super.onDestroy();
    }
}
