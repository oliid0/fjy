package com.fcjy.fcboard;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.Region;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** The fallback for a control outside the board with no semantic action. */
final class ExternalVisualControl {
    private static final int MAX_SIDE = 1280;
    private static final long FRAME_LIFETIME_MS = 30000;
    private final AccessibilityService service;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final AtomicReference<Frame> latest = new AtomicReference<>();
    private final Set<String> cancelled = new LinkedHashSet<>();
    private Touch pending;

    ExternalVisualControl(AccessibilityService service) { this.service = service; }

    private record Window(int id, String packageName, Rect bounds) {}
    private record Frame(String id, Window window, long created, Bitmap pixels) {}
    private record Touch(String id, CompletableFuture<Boolean> done) {}

    private record ScreenPoint(int x, int y) {
        static ScreenPoint from(Rect bounds, double x, double y) {
            return new ScreenPoint(bounds.left + (int) Math.round((bounds.width() - 1) * x / 1000),
                bounds.top + (int) Math.round((bounds.height() - 1) * y / 1000));
        }
    }

    @android.annotation.TargetApi(34)
    private Window activeWindow() {
        AccessibilityNodeInfo root = service.getRootInActiveWindow();
        if (root == null) throw new IllegalStateException("No active Android application window");
        try {
            AccessibilityWindowInfo window = root.getWindow();
            if (window == null) throw new IllegalStateException("The active window is unavailable");
            try {
                String packageName = String.valueOf(root.getPackageName());
                Rect bounds = new Rect();
                window.getBoundsInScreen(bounds);
                if (window.getType() != AccessibilityWindowInfo.TYPE_APPLICATION
                        || !window.isActive() || window.getDisplayId() != Display.DEFAULT_DISPLAY
                        || packageName.equals(service.getPackageName()) || bounds.isEmpty()) {
                    throw new IllegalStateException("No foreground external application window to inspect");
                }
                return new Window(window.getId(), packageName, bounds);
            } finally { window.recycle(); }
        } finally { root.recycle(); }
    }

    @android.annotation.TargetApi(34)
    private Bitmap capture(Window window) throws Exception {
        CompletableFuture<AccessibilityService.ScreenshotResult> shot = new CompletableFuture<>();
        service.takeScreenshotOfWindow(window.id(), service.getMainExecutor(), new AccessibilityService.TakeScreenshotCallback() {
            public void onSuccess(AccessibilityService.ScreenshotResult result) {
                if (!shot.complete(result)) result.getHardwareBuffer().close();
            }
            public void onFailure(int code) {
                shot.completeExceptionally(new IOException("Android could not capture this window (" + code + ")"));
            }
        });
        AccessibilityService.ScreenshotResult result;
        try {
            result = shot.get(3, TimeUnit.SECONDS);
        } catch (Exception failure) {
            // If the callback won a timeout race, close its otherwise unowned buffer.
            if (!shot.completeExceptionally(failure)) {
                shot.thenAccept(late -> late.getHardwareBuffer().close());
            }
            throw failure;
        }
        try (android.hardware.HardwareBuffer buffer = result.getHardwareBuffer()) {
            Bitmap view = Bitmap.wrapHardwareBuffer(buffer, result.getColorSpace());
            if (view == null) throw new IOException("Android returned an unreadable window image");
            try {
                if (!window.equals(activeWindow()) || view.getWidth() != window.bounds().width()
                        || view.getHeight() != window.bounds().height()) {
                    throw new IOException("Android window geometry changed. Inspect it again");
                }
                double scale = Math.min(1d, MAX_SIDE / (double) Math.max(view.getWidth(), view.getHeight()));
                Bitmap scaled = Bitmap.createScaledBitmap(view,
                    Math.max(1, (int) Math.round(view.getWidth() * scale)),
                    Math.max(1, (int) Math.round(view.getHeight() * scale)), true);
                try {
                    Bitmap pixels = scaled.copy(Bitmap.Config.ARGB_8888, false);
                    if (pixels == null) throw new IOException("Android could not copy the window image");
                    return pixels;
                } finally { if (scaled != view) scaled.recycle(); }
            } finally { view.recycle(); }
        }
    }

    ParcelFileDescriptor inspect(Bundle info) throws Exception {
        if (Build.VERSION.SDK_INT < 34) {
            throw new IllegalStateException("Visual control of other apps requires Android 14 or later");
        }
        Window window = activeWindow();
        Bitmap pixels = capture(window);
        File image = null;
        try {
            image = File.createTempFile("voice-window-", ".jpg", service.getCacheDir());
            try (FileOutputStream out = new FileOutputStream(image)) {
                if (!pixels.compress(Bitmap.CompressFormat.JPEG, 83, out)) {
                    throw new IOException("Android window image could not be encoded");
                }
            }
            String id = UUID.randomUUID().toString();
            info.putString("frameId", id);
            info.putString("packageName", window.packageName());
            info.putInt("width", pixels.getWidth());
            info.putInt("height", pixels.getHeight());
            ParcelFileDescriptor file = ParcelFileDescriptor.open(image, ParcelFileDescriptor.MODE_READ_ONLY);
            Frame previous = latest.getAndSet(new Frame(id, window, SystemClock.uptimeMillis(), pixels));
            if (previous != null) previous.pixels().recycle();
            pixels = null;
            return file;
        } finally {
            if (pixels != null) pixels.recycle();
            if (image != null) image.delete();
        }
    }

    @android.annotation.TargetApi(34)
    private boolean unobscured(Window target, Rect area) {
        List<AccessibilityWindowInfo> windows = service.getWindows();
        try {
            Region region = new Region();
            for (AccessibilityWindowInfo window : windows) {
                window.getRegionInScreen(region);
                if (window.getId() == target.id()) {
                    return !new Region(area).op(region, Region.Op.DIFFERENCE);
                }
                if (region.op(area, Region.Op.INTERSECT)) return false;
            }
            return false;
        } finally { for (AccessibilityWindowInfo window : windows) window.recycle(); }
    }

    boolean touch(String id, String frameId, double[] points, int taps) throws Exception {
        if (Build.VERSION.SDK_INT < 34 || points == null || (points.length != 2 && points.length != 4)
                || (taps != 1 && !(taps == 2 && points.length == 2))) {
            throw new IllegalArgumentException("Invalid Android window gesture");
        }
        for (double coordinate : points) {
            if (!Double.isFinite(coordinate) || coordinate < 0 || coordinate > 1000) {
                throw new IllegalArgumentException("Invalid Android window gesture coordinate");
            }
        }
        boolean swipe = points.length == 4;
        Touch touch = new Touch(id, new CompletableFuture<>());
        synchronized (this) {
            if (cancelled.remove(id)) return false;
            if (pending != null) throw new IllegalStateException("An Android window gesture is already pending");
            pending = touch;
        }
        Frame frame = null;
        try {
            Frame candidate = latest.get();
            if (candidate == null || !candidate.id().equals(frameId) || !latest.compareAndSet(candidate, null)) {
                throw new IOException("The Android window snapshot is out of date. Inspect it again");
            }
            frame = candidate;
            Window target = frame.window();
            if (SystemClock.uptimeMillis() - frame.created() > FRAME_LIFETIME_MS || !target.equals(activeWindow())) {
                throw new IOException("The Android window changed. Inspect it again");
            }
            Bitmap check = capture(target);
            try {
                if (!targetUnchanged(frame.pixels(), check, points[0], points[1])
                        || (swipe && !targetUnchanged(frame.pixels(), check, points[2], points[3]))) {
                    throw new IOException("The requested gesture area changed. Inspect it again");
                }
            } finally { check.recycle(); }

            ScreenPoint start = ScreenPoint.from(target.bounds(), points[0], points[1]);
            ScreenPoint end = swipe ? ScreenPoint.from(target.bounds(), points[2], points[3]) : start;
            if (swipe && start.equals(end)) throw new IllegalArgumentException("A swipe must move across the screen");
            Rect area = new Rect(Math.min(start.x(), end.x()), Math.min(start.y(), end.y()),
                Math.max(start.x(), end.x()) + 1, Math.max(start.y(), end.y()) + 1);
            main.post(() -> {
                if (touch.done().isDone()) return;
                try {
                    if (!target.equals(activeWindow()) || !unobscured(target, area)) {
                        throw new IllegalStateException("Another window covers the requested gesture area");
                    }
                    Path path = new Path();
                    path.moveTo(start.x(), start.y());
                    if (swipe) path.lineTo(end.x(), end.y());
                    GestureDescription.Builder builder = new GestureDescription.Builder()
                        .addStroke(new GestureDescription.StrokeDescription(path, 0, swipe ? 300 : 48));
                    if (taps == 2) builder.addStroke(new GestureDescription.StrokeDescription(path, 140, 48));
                    GestureDescription gesture = builder.build();
                    if (touch.done().isDone()) return;
                    if (!service.dispatchGesture(gesture, new AccessibilityService.GestureResultCallback() {
                        @Override public void onCompleted(GestureDescription gesture) { touch.done().complete(true); }
                        @Override public void onCancelled(GestureDescription gesture) { touch.done().complete(false); }
                    }, main)) touch.done().complete(false);
                } catch (RuntimeException failure) { touch.done().completeExceptionally(failure); }
            });
            return touch.done().get(2, TimeUnit.SECONDS);
        } finally {
            touch.done().complete(false);
            synchronized (this) { if (pending == touch) pending = null; }
            if (frame != null) frame.pixels().recycle();
        }
    }

    synchronized void cancel(String id) {
        if (pending != null && pending.id().equals(id)) {
            pending.done().complete(false);
            return;
        }
        // Cancellation can cross Binder before a queued gesture starts.
        cancelled.add(id);
        if (cancelled.size() > 32) cancelled.remove(cancelled.iterator().next());
    }

    synchronized void invalidate() {
        Frame frame = latest.getAndSet(null);
        if (frame != null) frame.pixels().recycle();
    }

    private static boolean targetUnchanged(Bitmap before, Bitmap after, double x, double y) {
        int width = before.getWidth(), height = before.getHeight();
        if (width != after.getWidth() || height != after.getHeight()) return false;
        int pixelX = (int) Math.round((width - 1) * x / 1000);
        int pixelY = (int) Math.round((height - 1) * y / 1000);
        int changed = 0, total = 0;
        for (int row = Math.max(0, pixelY - 12); row <= Math.min(height - 1, pixelY + 12); row++) {
            for (int column = Math.max(0, pixelX - 12); column <= Math.min(width - 1, pixelX + 12); column++) {
                int a = before.getPixel(column, row), b = after.getPixel(column, row);
                int difference = Math.abs(Color.red(a) - Color.red(b))
                    + Math.abs(Color.green(a) - Color.green(b)) + Math.abs(Color.blue(a) - Color.blue(b));
                if (difference > 110) changed++;
                total++;
            }
        }
        return changed * 5 <= total;
    }
}
