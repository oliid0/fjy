package com.fcjy.fcboard;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Rect;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.PixelCopy;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.Window;
import android.view.WindowManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;

/** Grounds touch in the same app window and rectangle shown to the model. */
final class AppVisualControl {
    static final int TOUCH_DEVICE = -16;
    private static final float TOUCH_PRESSURE = .317f;
    private static final int SAMPLE_MAX_SIDE = 400;
    private final Activity activity;
    private final java.util.function.BooleanSupplier available;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ArrayList<WeakReference<Dialog>> dialogs = new ArrayList<>();
    private final Map<NativeInputStream, Window> physical = new HashMap<>();
    private long touchRevision;
    private final LinkedHashMap<String, Frame> frames = new LinkedHashMap<>();
    private Gesture gesture;

    interface Response {
        void resolve(JSObject result);
        void reject(String reason);
    }

    AppVisualControl(MainActivity activity) {
        this(activity, () -> MainActivity.isForeground() && activity.isBoardUsable());
    }

    AppVisualControl(Activity activity, java.util.function.BooleanSupplier available) {
        this.activity = activity;
        this.available = available;
    }


    void track(VisualDialog dialog) {
        dialogs.removeIf(entry -> entry.get() == null);
        dialogs.add(new WeakReference<>(dialog));
    }

    private Surface surface() {
        if (!available.getAsBoolean()) return null;
        for (int i = dialogs.size() - 1; i >= 0; i--) {
            Dialog dialog = dialogs.get(i).get();
            if (dialog != null && dialog.isShowing() && usable(dialog.getWindow())) {
                return new Surface(dialog.getWindow(), dialog);
            }
        }
        Window board = activity.getWindow();
        return usable(board) ? new Surface(board, null) : null;
    }

    private static boolean usable(Window window) {
        View decor = window == null ? null : window.peekDecorView();
        return decor != null && decor.isShown() && decor.hasWindowFocus()
                && decor.getWidth() > 0 && decor.getHeight() > 0
                && (window.getAttributes().flags & (WindowManager.LayoutParams.FLAG_SECURE
                    | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE)) == 0;
    }

    private final class Surface {
        final Window window;
        final Dialog dialog;
        final View view;
        Surface(Window window, Dialog dialog) {
            this.window = window;
            this.dialog = dialog;
            view = window.getDecorView();
        }
        Rect screenBounds() {
            int[] location = new int[2];
            view.getLocationOnScreen(location);
            return new Rect(location[0], location[1], location[0] + view.getWidth(), location[1] + view.getHeight());
        }
        Rect windowBounds() {
            int[] origin = new int[2];
            view.getLocationInWindow(origin);
            return new Rect(origin[0], origin[1], origin[0] + view.getWidth(), origin[1] + view.getHeight());
        }
        boolean dispatch(MotionEvent event) {
            return dialog == null ? activity.dispatchTouchEvent(event) : dialog.dispatchTouchEvent(event);
        }
    }

    final class Frame {
        final String id = UUID.randomUUID().toString();
        final Surface surface;
        final Rect bounds;
        final long revision = touchRevision;
        final long created = SystemClock.uptimeMillis();
        int sampleWidth, sampleHeight;
        int[] samples;
        Frame(Surface surface) {
            this.surface = surface;
            bounds = surface.screenBounds();
        }
        JSObject info(int width, int height) {
            return new JSObject().put("frameId", id).put("width", width).put("height", height)
                .put("window", surface.dialog == null ? "whiteboard" : "dialog");
        }
        Window window() { return surface.window; }
        View view() { return surface.view; }
        Rect windowBounds() { return surface.windowBounds(); }
        void remember(Bitmap image) {
            float scale = Math.min(1f, SAMPLE_MAX_SIDE / (float) Math.max(image.getWidth(), image.getHeight()));
            sampleWidth = Math.max(1, Math.round(image.getWidth() * scale));
            sampleHeight = Math.max(1, Math.round(image.getHeight() * scale));
            samples = new int[sampleWidth * sampleHeight];
            Bitmap scaled = Bitmap.createScaledBitmap(image, sampleWidth, sampleHeight, true);
            try { scaled.getPixels(samples, 0, sampleWidth, 0, 0, sampleWidth, sampleHeight); }
            finally { if (scaled != image) scaled.recycle(); }
        }
        boolean targetUnchanged(Bitmap current, float screenX, float screenY) {
            int x = Math.round((screenX - bounds.left) * (sampleWidth - 1) / Math.max(1, bounds.width() - 1));
            int y = Math.round((screenY - bounds.top) * (sampleHeight - 1) / Math.max(1, bounds.height() - 1));
            int changed = 0, total = 0;
            // Ignore minor resampling differences, but reject a changed control
            // or a new overlay around where the finger would actually land.
            for (int row = Math.max(0, y - 6); row <= Math.min(sampleHeight - 1, y + 6); row++) {
                for (int col = Math.max(0, x - 6); col <= Math.min(sampleWidth - 1, x + 6); col++) {
                    int old = samples[row * sampleWidth + col];
                    int next = current.getPixel(col, row);
                    int difference = Math.abs(Color.red(old) - Color.red(next))
                        + Math.abs(Color.green(old) - Color.green(next))
                        + Math.abs(Color.blue(old) - Color.blue(next));
                    if (difference > 110) changed++;
                    total++;
                }
            }
            return changed * 5 <= total;
        }
    }

    Frame beginFrame() {
        Surface current = surface();
        if (current == null) throw new IllegalStateException("No active app window to inspect");
        return new Frame(current);
    }

    boolean publish(Frame captured, Bitmap pixels) {
        Surface current = surface();
        if (current == null || current.window != captured.window()
                || !current.screenBounds().equals(captured.bounds)
                || touchRevision != captured.revision || gesture != null) return false;
        captured.remember(pixels);
        frames.put(captured.id, captured);
        if (frames.size() > 8) frames.remove(frames.keySet().iterator().next());
        return true;
    }

    void physicalTouch(Window window, MotionEvent event) {
        if (event.getDeviceId() == TOUCH_DEVICE) return;
        int action = event.getActionMasked();
        if (action != MotionEvent.ACTION_DOWN && action != MotionEvent.ACTION_UP &&
                action != MotionEvent.ACTION_CANCEL) return;
        NativeInputStream stream = new NativeInputStream(event);
        if (action == MotionEvent.ACTION_DOWN) {
            touchRevision++;
            physical.keySet().removeIf(previous -> previous.device == stream.device && previous.source == stream.source);
            physical.put(stream, window);
            if (gesture != null) gesture.cancel("The user took over the screen");
        } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
            touchRevision++;
            physical.remove(stream);
        }
    }

    void pause() {
        frames.clear();
        physical.clear();
        if (gesture != null) gesture.cancel("The app left the foreground");
    }

    void touch(PluginCall call) {
        touch(call.getData(), new Response() {
            public void resolve(JSObject value) { call.resolve(value); }
            public void reject(String reason) { call.reject(reason); }
        });
    }

    void touch(JSObject data, Response call) {
        String frameId = data.optString("frameId");
        Frame target = frames.get(frameId);
        Surface current = surface();
        if (gesture != null || (current != null && physical.containsValue(current.window))) {
            call.reject("A touch gesture is already in progress");
            return;
        }
        if (target == null || current == null
                || current.window != target.window() || !current.screenBounds().equals(target.bounds)
                || touchRevision != target.revision || SystemClock.uptimeMillis() - target.created > 60000) {
            call.reject("The screen changed. Inspect it again before touching");
            return;
        }
        try {
            gesture = new Gesture(target, data, call);
            frames.remove(frameId);
            gesture.verifyTarget();
        } catch (JSONException | IllegalArgumentException invalid) {
            call.reject("Invalid visual touch gesture");
        }
    }

    void cancel(PluginCall call) {
        cancel(call.getString("id"));
        call.resolve();
    }

    void cancel(String id) {
        if (gesture != null && gesture.id.equals(id)) gesture.cancel("Touch cancelled");
    }

    private final class Gesture {
        final Frame target;
        final Response call;
        final String id;
        final float[][][] paths;
        final int duration;
        final int taps;
        long downTime;
        int contacts;
        int dispatched;
        int completed;
        boolean delivered;
        final Runnable advance = this::step;

        Gesture(Frame target, JSObject data, Response call) throws JSONException {
            this.target = target;
            this.call = call;
            id = data.optString("id");
            JSONArray input = data.optJSONArray("paths");
            if (id.isEmpty() || input == null || input.length() < 1 || input.length() > 2) {
                throw new IllegalArgumentException();
            }
            paths = new float[input.length()][][];
            for (int i = 0; i < paths.length; i++) {
                JSONArray points = input.getJSONArray(i);
                if (points.length() < 1 || points.length() > 128) throw new IllegalArgumentException();
                paths[i] = new float[points.length()][2];
                for (int j = 0; j < points.length(); j++) {
                    JSONArray point = points.getJSONArray(j);
                    if (point.length() != 2) throw new IllegalArgumentException();
                    paths[i][j][0] = target.bounds.left + pixel(point.get(0), target.bounds.width());
                    paths[i][j][1] = target.bounds.top + pixel(point.get(1), target.bounds.height());
                }
            }
            boolean tap = paths.length == 1 && paths[0].length == 1;
            taps = integer(data.opt("taps"), 1, tap ? 2 : 1, 1);
            duration = integer(data.opt("durationMs"), 32, taps == 2 ? 100 : 2000, tap ? 48 : 350);
        }

        void verifyTarget() {
            if (!sameWindow() || !target.surface.screenBounds().equals(target.bounds)) {
                cancel("The app window changed. Inspect it again before touching");
                return;
            }
            Bitmap preview = null;
            try {
                preview = Bitmap.createBitmap(target.sampleWidth, target.sampleHeight, Bitmap.Config.ARGB_8888);
                Bitmap pixels = preview;
                ClassroomPlugin.copyWindowPixels(target.view(), target.window(), target.windowBounds(), pixels, status -> {
                    try {
                        if (gesture != this) return;
                        if (status != PixelCopy.SUCCESS || !sameWindow()
                                || !target.surface.screenBounds().equals(target.bounds)) {
                            cancel("Could not verify the latest touch target. Inspect it again");
                            return;
                        }
                        for (float[][] path : paths) {
                            if (!target.targetUnchanged(pixels, path[0][0], path[0][1])) {
                                cancel("The touch target changed. Inspect it again before touching");
                                return;
                            }
                        }
                        start();
                    } finally { pixels.recycle(); }
                });
            } catch (OutOfMemoryError | RuntimeException error) {
                if (preview != null && !preview.isRecycled()) preview.recycle();
                cancel("Could not verify the latest touch target. Inspect it again");
            }
        }

        void start() {
            if (!sameWindow()) { cancel("The app window changed during touch"); return; }
            downTime = SystemClock.uptimeMillis();
            contacts = 1;
            touchRevision++;
            frames.clear();
            if (!send(MotionEvent.ACTION_DOWN, 0)) {
                cancel("The app did not accept the touch at that position");
                return;
            }
            delivered = true;
            if (paths.length == 2) {
                contacts = 2;
                send(MotionEvent.ACTION_POINTER_DOWN | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT), 0);
            }
            handler.postDelayed(advance, paths.length == 1 && paths[0].length == 1 ? duration : 16);
        }

        boolean sameWindow() {
            Surface current = surface();
            return current != null && current.window == target.window();
        }

        void step() {
            if (!sameWindow()) { cancel("The app window changed during touch"); return; }
            float progress = Math.min(1f, (SystemClock.uptimeMillis() - downTime) / (float) duration);
            if (progress < 1f) {
                send(MotionEvent.ACTION_MOVE, progress);
                handler.postDelayed(advance, 16);
                return;
            }
            if (paths.length > 1 || paths[0].length > 1) send(MotionEvent.ACTION_MOVE, 1);
            if (contacts == 2) {
                send(MotionEvent.ACTION_POINTER_UP | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT), 1);
                contacts = 1;
            }
            send(MotionEvent.ACTION_UP, 1);
            contacts = 0;
            if (++completed < taps) {
                handler.postDelayed(this::startNext, Math.min(90, ViewConfiguration.getDoubleTapTimeout() / 2));
                return;
            }
            gesture = null;
            call.resolve(receipt("delivered"));
        }

        void startNext() { if (gesture == this) verifyTarget(); }

        boolean send(int action, float progress) {
            MotionEvent.PointerProperties[] properties = new MotionEvent.PointerProperties[contacts];
            MotionEvent.PointerCoords[] coordinates = new MotionEvent.PointerCoords[contacts];
            Rect current = target.surface.screenBounds();
            for (int i = 0; i < contacts; i++) {
                properties[i] = new MotionEvent.PointerProperties();
                properties[i].id = i;
                properties[i].toolType = MotionEvent.TOOL_TYPE_FINGER;
                float[][] path = paths[i];
                float index = (path.length - 1) * progress;
                int from = (int) index, to = Math.min(from + 1, path.length - 1);
                float between = index - from;
                MotionEvent.PointerCoords point = coordinates[i] = new MotionEvent.PointerCoords();
                point.x = path[from][0] + between * (path[to][0] - path[from][0]);
                point.y = path[from][1] + between * (path[to][1] - path[from][1]);
                point.pressure = action == MotionEvent.ACTION_UP ? 0f : TOUCH_PRESSURE;
                point.size = .12f;
                point.touchMajor = 8f;
                point.touchMinor = 8f;
            }
            MotionEvent event = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action, contacts,
                properties, coordinates, 0, 0, 1f, 1f, TOUCH_DEVICE, 0, InputDevice.SOURCE_TOUCHSCREEN, 0);
            event.offsetLocation(-current.left, -current.top);
            try {
                dispatched++;
                return target.surface.dispatch(event);
            } finally { event.recycle(); }
        }

        JSObject receipt(String status) {
            return new JSObject().put("status", status).put("dispatched", dispatched).put("frameId", target.id);
        }

        void cancel(String message) {
            handler.removeCallbacks(advance);
            gesture = null;
            if (contacts > 0 && target.surface.view.isAttachedToWindow()) {
                float progress = Math.min(1f, (SystemClock.uptimeMillis() - downTime) / (float) duration);
                send(MotionEvent.ACTION_CANCEL, progress);
            }
            contacts = 0;
            if (delivered) call.resolve(receipt("interrupted").put("reason", message));
            else call.reject(message);
        }
    }

    private static float pixel(Object input, int span) {
        if (!(input instanceof Number)) throw new IllegalArgumentException();
        double value = ((Number) input).doubleValue();
        if (!Double.isFinite(value) || value < 0 || value > 1000) throw new IllegalArgumentException();
        return (float) (value * (span - 1) / 1000);
    }

    private static int integer(Object input, int min, int max, int fallback) {
        if (input == null) return fallback;
        if (!(input instanceof Number)) throw new IllegalArgumentException();
        double value = ((Number) input).doubleValue();
        if (!(value >= min && value <= max && value == Math.rint(value))) throw new IllegalArgumentException();
        return (int) value;
    }
}
