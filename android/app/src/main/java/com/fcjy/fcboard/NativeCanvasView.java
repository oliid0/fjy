package com.fcjy.fcboard;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.PixelFormat;
import android.graphics.RectF;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Parcel;
import android.os.Process;
import android.os.SystemClock;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import androidx.annotation.OptIn;
import androidx.media3.common.util.GlUtil;
import androidx.media3.common.util.UnstableApi;
import java.util.concurrent.ScheduledExecutorService;

/** Compose changed ink tiles on the state worker and present the latest snapshot
 * on a separate surface looper. Surface fences never own ink or scene state. */
abstract class NativeCanvasView extends SurfaceView implements SurfaceHolder.Callback, NativeInkFrame.TileBackground {
    private final Object lifecycle = new Object();
    private final NativeInkFrame.Producer producer;
    private volatile boolean awaitingPresentation;
    private volatile boolean framePresented;
    private HandlerThread displayThread;
    private Handler display;
    private NativeInkOutput output;
    private NativeInkFrame latest, presented;
    private int bufferWidth, bufferHeight;
    private boolean scheduled, firstPost = true;
    private long generation;

    NativeCanvasView(Context context, ScheduledExecutorService worker) {
        super(context);
        setWillNotDraw(true);
        setFocusable(false);
        producer = worker == null ? null : new NativeInkFrame.Producer(
            worker, this::paintFrame, this::frameReady, this::beginFrame, this::publish,
            () -> !awaitingPresentation, this::sceneVersion, this);
        if (producer != null) producer.followDisplay(this);
        getHolder().setFormat(PixelFormat.TRANSLUCENT);
        getHolder().addCallback(this);
    }

    protected abstract void paintCanvas(Canvas canvas);
    @Override public int baseColor() { return android.graphics.Color.TRANSPARENT; }
    @Override public boolean isBlank(int column, int row) { return false; }
    protected boolean frameReady() { return true; }
    protected Integer beginFrame() { return null; }
    protected void paintFrame(Canvas canvas) { paintCanvas(canvas); }
    protected long sceneVersion() { return 0; }
    protected void onFramePosted(long version) { }
    final boolean hasPresentedFrame() { return framePresented; }

    final void requestRender() { requestRender(null); }
    final void replaceSceneFrame() {
        if (producer != null) producer.restart();
    }
    final void requestRender(RectF bounds) {
        if (producer != null) producer.invalidate(bounds);
    }
    final void requestInkRender(RectF area, long sampleTime) {
        if (producer != null) producer.invalidateInk(area, sampleTime);
    }

    final void requestTileRender(NativeScene.Tile tile) {
        if (producer != null) producer.invalidate(new RectF(tile.x, tile.y,
            tile.x + NativeScene.SIZE, tile.y + NativeScene.SIZE), true);
    }

    @Override protected void onSizeChanged(int width, int height, int oldWidth, int oldHeight) {
        super.onSizeChanged(width, height, oldWidth, oldHeight);
        if (producer == null || width <= 0 || height <= 0) return;
        getHolder().setFixedSize(
            NativeInkFrame.bufferWidth(width, height, NativeInkFrame.SURFACE_PIXELS),
            NativeInkFrame.bufferHeight(width, height, NativeInkFrame.SURFACE_PIXELS));
        int outputWidth, outputHeight;
        synchronized (lifecycle) { outputWidth = bufferWidth; outputHeight = bufferHeight; }
        producer.resize(width, height, outputWidth, outputHeight);
    }

    private void publish(NativeInkFrame frame) {
        synchronized (lifecycle) {
            if (output == null || frame.width != bufferWidth || frame.height != bufferHeight) return;
            latest = frame;
            awaitingPresentation = true;
            schedule();
        }
    }

    private void schedule() {
        if (scheduled || display == null || output == null || latest == null || !awaitingPresentation) return;
        scheduled = true;
        long stamp = generation;
        display.post(() -> present(stamp));
    }

    @OptIn(markerClass = UnstableApi.class)
    private void present(long stamp) {
        NativeInkOutput target;
        synchronized (lifecycle) {
            if (stamp != generation || output == null || latest == null) return;
            target = output;
            awaitingPresentation = false;
        }
        // Compose at most one successor while the display thread waits.
        producer.presentationStarted();
        NativeInkFrame frame = null;
        android.os.Trace.beginSection("NativeInk.present");
        try {
            frame = target.present(() -> {
                synchronized (lifecycle) {
                    if (stamp != generation) return null;
                    awaitingPresentation = false;
                    return latest;
                }
            });
            if (frame == null) return;
            producer.presentationStarted();
            if (frame.sampleTime != 0 && android.os.Build.VERSION.SDK_INT >= 29 && android.os.Trace.isEnabled()) {
                android.os.Trace.setCounter("Fcboard ink submit age ms", SystemClock.uptimeMillis() - frame.sampleTime);
            }
        } catch (GlUtil.GlException | IllegalArgumentException | IllegalStateException unavailable) {
            target.reset();
            android.util.Log.w("NativeInk", "Surface presentation unavailable", unavailable);
        } finally {
            android.os.Trace.endSection();
        }
        boolean posted = frame != null;
        boolean first = false;
        synchronized (lifecycle) {
            if (stamp != generation) return;
            scheduled = false;
            if (posted) {
                producer.retire(presented, frame);
                presented = frame;
            }
            if (posted && frame.ready) {
                framePresented = true;
                first = firstPost;
                firstPost = false;
            }
            if (!posted) {
                awaitingPresentation = true;
                display.postDelayed(() -> {
                    synchronized (lifecycle) { if (stamp == generation) schedule(); }
                }, 32);
            } else schedule();
        }
        if (posted && frame.ready) onFramePosted(frame.sceneVersion);
        if (first) MainActivity.startup("surface.posted");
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
            output = new NativeInkOutput(target);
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
            latest = presented = null;
            awaitingPresentation = false;
            framePresented = false;
            if (display != null) {
                display.post(output::prepare);
            }
        }
        producer.resize(getWidth(), getHeight(), width, height);
        producer.invalidate(null);
    }

    @Override public void surfaceDestroyed(SurfaceHolder holder) {
        synchronized (lifecycle) {
            generation++;
            if (display != null) {
                NativeInkOutput retired = output;
                display.removeCallbacksAndMessages(null);
                display.post(retired::release);
                displayThread.quitSafely();
            }
            display = null;
            displayThread = null;
            output = null;
            latest = presented = null;
            scheduled = false;
            awaitingPresentation = false;
            framePresented = false;
        }
    }
}
