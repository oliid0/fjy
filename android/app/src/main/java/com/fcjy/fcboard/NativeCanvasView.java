package com.fcjy.fcboard;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.PorterDuff;
import android.graphics.Rect;
import android.graphics.RectF;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Parcel;
import android.os.Process;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import java.util.concurrent.ScheduledExecutorService;

/** Compose changed ink tiles on the state worker and present the latest snapshot
 * on a separate surface looper. Surface fences never own ink or scene state. */
abstract class NativeCanvasView extends SurfaceView implements SurfaceHolder.Callback {
    private final Object lifecycle = new Object();
    private final NativeInkFrame.Producer producer;
    private final BoardPerformance.Tier tier;
    private final Rect dirty = new Rect();
    private HandlerThread displayThread;
    private Handler display;
    private Surface surface;
    private NativeInkFrame latest;
    private int bufferWidth, bufferHeight;
    private boolean scheduled, firstPost = true;
    private long generation;

    NativeCanvasView(Context context, ScheduledExecutorService worker) {
        super(context);
        setWillNotDraw(true);
        setFocusable(false);
        tier = new BoardPerformance.Monitor(context).tier;
        producer = worker == null ? null : new NativeInkFrame.Producer(
            worker, this::paintCanvas, this::frameReady, this::publish);
        getHolder().setFormat(PixelFormat.TRANSLUCENT);
        getHolder().addCallback(this);
    }

    protected abstract void paintCanvas(Canvas canvas);
    protected boolean frameReady() { return true; }
    protected void onFramePosted() { }

    final void requestRender() { requestRender(null); }
    final void requestRender(RectF bounds) {
        if (producer != null) producer.invalidate(bounds);
    }

    @Override protected void onSizeChanged(int width, int height, int oldWidth, int oldHeight) {
        super.onSizeChanged(width, height, oldWidth, oldHeight);
        if (producer == null || width <= 0 || height <= 0) return;
        android.view.Display screen = getDisplay();
        if (tier == BoardPerformance.Tier.FAST && screen != null && screen.getRefreshRate() > 0) {
            producer.setFrameInterval(Math.max(8, Math.min(16, Math.round(1000 / screen.getRefreshRate()))));
        }
        getHolder().setFixedSize(
            NativeInkFrame.bufferWidth(width, height, tier.pixels),
            NativeInkFrame.bufferHeight(width, height, tier.pixels));
        int outputWidth, outputHeight;
        synchronized (lifecycle) { outputWidth = bufferWidth; outputHeight = bufferHeight; }
        producer.resize(width, height, outputWidth, outputHeight);
    }

    private void publish(NativeInkFrame frame) {
        synchronized (lifecycle) {
            if (surface == null || frame.width != bufferWidth || frame.height != bufferHeight) return;
            latest = frame;
            dirty.union(frame.damage);
            schedule();
        }
    }

    private void schedule() {
        if (scheduled || display == null || surface == null || latest == null || dirty.isEmpty()) return;
        scheduled = true;
        long stamp = generation;
        display.post(() -> present(stamp));
    }

    private void present(long stamp) {
        NativeInkFrame frame;
        Surface target;
        Rect area;
        boolean hasPresented;
        synchronized (lifecycle) {
            if (stamp != generation || surface == null || latest == null) return;
            target = surface;
            frame = latest;
            area = new Rect(dirty);
            hasPresented = !firstPost;
            dirty.setEmpty();
        }
        boolean posted = false;
        long began = android.os.SystemClock.uptimeMillis();
        android.os.Trace.beginSection("NativeInk.present");
        try {
            Canvas canvas = target.lockCanvas(area);
            try {
                // Android may expand the requested dirty rectangle. Draw every
                // tile in the actual canvas clip from this complete snapshot.
                canvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.SRC);
                if (canvas.getClipBounds(area)) frame.draw(canvas, area);
            } finally {
                target.unlockCanvasAndPost(canvas);
            }
            posted = true;
        } catch (Surface.OutOfResourcesException | IllegalArgumentException | IllegalStateException unavailable) {
            android.util.Log.w("NativeInk", "Surface presentation unavailable", unavailable);
        } finally {
            android.os.Trace.endSection();
            if (hasPresented) BoardPerformance.reportInputDelay(android.os.SystemClock.uptimeMillis() - began);
        }
        boolean first = false;
        synchronized (lifecycle) {
            if (stamp != generation) return;
            scheduled = false;
            if (posted && frame.ready && firstPost) {
                first = true;
                firstPost = false;
            }
            if (!posted) {
                dirty.set(0, 0, frame.width, frame.height);
                display.postDelayed(() -> {
                    synchronized (lifecycle) { if (stamp == generation) schedule(); }
                }, 32);
            } else schedule();
        }
        if (first) {
            onFramePosted();
            MainActivity.startup("surface.posted");
        }
    }

    @Override public void surfaceCreated(SurfaceHolder holder) {
        if (producer == null) return;
        // Use a separate Java Surface reference so acquire/post cannot hold the
        // monitor used by SurfaceView when the Android window relayouts.
        Parcel parcel = Parcel.obtain();
        Surface target;
        try {
            holder.getSurface().writeToParcel(parcel, 0);
            parcel.setDataPosition(0);
            target = Surface.CREATOR.createFromParcel(parcel);
        } finally { parcel.recycle(); }
        synchronized (lifecycle) {
            displayThread = new HandlerThread("native-ink-display", Process.THREAD_PRIORITY_DISPLAY);
            displayThread.start();
            display = new Handler(displayThread.getLooper());
            surface = target;
            generation++;
        }
    }

    @Override public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        if (producer == null) return;
        synchronized (lifecycle) {
            generation++;
            scheduled = false;
            bufferWidth = width;
            bufferHeight = height;
            latest = null;
            dirty.setEmpty();
        }
        producer.resize(getWidth(), getHeight(), width, height);
        producer.invalidate(null);
    }

    @Override public void surfaceDestroyed(SurfaceHolder holder) {
        synchronized (lifecycle) {
            generation++;
            if (display != null) {
                Surface retired = surface;
                display.removeCallbacksAndMessages(null);
                display.post(retired::release);
                displayThread.quitSafely();
            }
            display = null;
            displayThread = null;
            surface = null;
            latest = null;
            scheduled = false;
            dirty.setEmpty();
        }
    }
}
