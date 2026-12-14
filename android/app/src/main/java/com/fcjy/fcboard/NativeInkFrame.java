package com.fcjy.fcboard;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.hardware.display.DisplayManager;
import android.view.Display;
import android.view.View;
import java.util.Arrays;
import java.util.BitSet;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/** A frame owns immutable output tiles. Input never waits for a surface buffer. */
final class NativeInkFrame {
    static final long SURFACE_PIXELS = 3840L * 2160;
    static final int TILE = NativeScene.SIZE;
    final int width, height;
    final Rect damage;
    final boolean ready;
    final long sceneVersion;
    final long sampleTime;
    final int baseColor, columns;
    private final Bitmap[] tiles;
    // Tokens identify the exact texture baseline without retaining a chain of frames.
    final Object token = new Object();
    private final Object baseline;
    private final Rect[] patches;

    Rect uploadPatch(int index, Object uploadedToken) {
        return uploadedToken != null && uploadedToken == baseline && patches != null ? patches[index] : null;
    }

    NativeInkFrame(int width, int height, Bitmap[] tiles, int baseColor, Rect damage, boolean ready) {
        this(width, height, tiles, baseColor, damage, ready, 0, 0, null, null);
    }

    private NativeInkFrame(int width, int height, Bitmap[] tiles, int baseColor, Rect damage, boolean ready,
            long sceneVersion, long sampleTime, Object baseline, Rect[] patches) {
        this.baseline = baseline;
        this.patches = patches;
        this.width = width;
        this.height = height;
        this.tiles = tiles;
        this.damage = damage;
        this.ready = ready;
        this.sceneVersion = sceneVersion;
        this.sampleTime = sampleTime;
        this.baseColor = baseColor;
        columns = (width + TILE - 1) / TILE;
    }

    int tileCount() { return tiles.length; }
    Bitmap tileAt(int index) { return tiles[index]; }

    void draw(Canvas canvas, Rect area, Paint sampling) {
        int right = Math.min(area.right, width);
        int bottom = Math.min(area.bottom, height);
        Rect destination = new Rect();
        Paint background = null;
        if (baseColor != Color.TRANSPARENT) {
            background = new Paint();
            background.setColor(baseColor);
        }
        for (int y = Math.max(0, area.top) / TILE; y * TILE < bottom; y++) {
            for (int x = Math.max(0, area.left) / TILE; x * TILE < right; x++) {
                Bitmap tile = tiles[y * columns + x];
                destination.set(x * TILE, y * TILE, Math.min(width, (x + 1) * TILE), Math.min(height, (y + 1) * TILE));
                if (tile != null) {
                    canvas.drawBitmap(tile, null, destination, sampling);
                } else if (background != null) canvas.drawRect(destination, background);
            }
        }
    }

    // Only valid when output tiles and scene cells are pixel-aligned.
    interface TileBackground {
        int baseColor();
        boolean isBlank(int column, int row);
        default boolean inputWaiting() { return false; }
    }

    static final class Producer {
        private final ScheduledExecutorService worker;
        private final Consumer<Canvas> paint;
        private final BooleanSupplier ready;
        private final Consumer<NativeInkFrame> publish;
        private final Supplier<Integer> uniformColor;
        private final BooleanSupplier presentationAvailable;
        private final LongSupplier sceneVersion;
        private final TileBackground background;
        private int viewWidth, viewHeight, width, height, generation;
        private boolean scheduled;
        private long frameIntervalNanos = Math.round(1_000_000_000d / 60);
        private long lastCaptureNanos;
        private long lastSampleTime;
        private BitSet dirty = new BitSet();
        // A null entry for a dirty tile means the entire tile needs repainting.
        private Rect[] clips = new Rect[0];
        private final Rect damage = new Rect();
        private NativeInkFrame previous;
        // Only the Surface consumer retires frames. Web overlays can retain a
        // bitmap in a display list and therefore never feed this pool.
        private static final class Spare {
            Bitmap bitmap;
            Object baseline;
            int index;
            Rect missing;
        }
        // 24 changed cells at p95 on the six-contact trace. Lazy slots cap
        // retained ARGB pixels at 6 MiB even on full-screen invalidations.
        private final Spare[] spare = new Spare[24];
        private final Paint copy = new Paint();
        private final Canvas tileCanvas = new Canvas();
        // Worker-only scratch. Never mutate a published frame's patch.
        private final Rect repair = new Rect();

        void retire(NativeInkFrame old, NativeInkFrame shown) {
            if (old == null || old.width != shown.width || old.height != shown.height) return;
            synchronized (spare) {
                int next = 0;
                for (int i = 0; i < old.tiles.length; i++) {
                    Bitmap tile = old.tiles[i];
                    if (tile == null || tile == shown.tiles[i]) continue;
                    while (next < spare.length && spare[next] != null && spare[next].bitmap != null) next++;
                    if (next == spare.length) break;
                    if (spare[next] == null) spare[next] = new Spare();
                    Spare slot = spare[next++];
                    slot.bitmap = tile;
                    slot.index = i;
                    slot.baseline = shown.token;
                    slot.missing = shown.uploadPatch(i, old.token);
                }
            }
        }

        private Bitmap acquire(int index, int w, int h, NativeInkFrame source) {
            Object baseline = source == null ? null : source.token;
            repair.setEmpty();
            synchronized (spare) {
                Spare found = null;
                for (Spare slot : spare) {
                    if (slot == null || slot.bitmap == null ||
                            slot.bitmap.getWidth() != w || slot.bitmap.getHeight() != h) continue;
                    if (slot.index == index && slot.missing != null && source != null) {
                        if (slot.baseline == baseline) {
                            repair.set(slot.missing);
                            found = slot;
                            break;
                        }
                        // The producer can be one frame ahead of EGL. A retired
                        // bitmap A repaired against B can also serve C if both
                        // A→B and B→C have exact, partial damage. Never infer
                        // a delta across a reset, full redraw or skipped swap.
                        Rect delta = source.uploadPatch(index, slot.baseline);
                        if (delta != null) {
                            repair.set(slot.missing);
                            repair.union(delta);
                            found = slot;
                            break;
                        }
                    }
                    // Prefer stale or already passed cells for a generic copy.
                    // Keep later exact patch matches available for this frame.
                    if (found == null || slot.baseline != baseline || slot.missing == null || slot.index < index) found = slot;
                }
                if (found != null) {
                    Bitmap tile = found.bitmap;
                    found.bitmap = null;
                    found.baseline = null;
                    found.missing = null;
                    return tile;
                }
            }
            return Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        }

        Producer(ScheduledExecutorService worker, Consumer<Canvas> paint, BooleanSupplier ready,
                Consumer<NativeInkFrame> publish) {
            this(worker, paint, ready, () -> null, publish);
        }

        Producer(ScheduledExecutorService worker, Consumer<Canvas> paint, BooleanSupplier ready,
                Supplier<Integer> uniformColor, Consumer<NativeInkFrame> publish) {
            this(worker, paint, ready, uniformColor, publish, () -> true, () -> 0);
        }

        Producer(ScheduledExecutorService worker, Consumer<Canvas> paint, BooleanSupplier ready,
                Supplier<Integer> uniformColor, Consumer<NativeInkFrame> publish, BooleanSupplier presentationAvailable,
                LongSupplier sceneVersion) {
            this(worker, paint, ready, uniformColor, publish, presentationAvailable, sceneVersion, null);
        }

        Producer(ScheduledExecutorService worker, Consumer<Canvas> paint, BooleanSupplier ready,
                Supplier<Integer> uniformColor, Consumer<NativeInkFrame> publish, BooleanSupplier presentationAvailable,
                LongSupplier sceneVersion, TileBackground background) {
            this.worker = worker;
            this.paint = paint;
            this.ready = ready;
            this.uniformColor = uniformColor;
            this.publish = publish;
            this.presentationAvailable = presentationAvailable;
            this.sceneVersion = sceneVersion;
            this.background = background;
            copy.setXfermode(new android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.SRC));
        }

        // Adaptive displays can change cadence without resizing the Surface.
        // Track them on the UI thread, never query a display on MOVE.
        void followDisplay(View view) {
            class Refresh implements View.OnAttachStateChangeListener, DisplayManager.DisplayListener {
                final DisplayManager manager = view.getContext().getSystemService(DisplayManager.class);
                private void update(Display display) {
                    if (display == null) return;
                    float rate = display.getRefreshRate();
                    if (Float.isFinite(rate) && rate > 0) {
                        synchronized (Producer.this) {
                            frameIntervalNanos = Math.round(1_000_000_000d / rate);
                        }
                    }
                }
                @Override public void onViewAttachedToWindow(View v) {
                    if (manager != null) {
                        if (android.os.Build.VERSION.SDK_INT >= 36) {
                            manager.registerDisplayListener(v.getContext().getMainExecutor(),
                                DisplayManager.EVENT_TYPE_DISPLAY_REFRESH_RATE, this);
                        } else manager.registerDisplayListener(this, v.getHandler());
                    }
                    update(v.getDisplay());
                }
                @Override public void onViewDetachedFromWindow(View v) {
                    if (manager != null) manager.unregisterDisplayListener(this);
                }
                @Override public void onDisplayChanged(int id) {
                    Display display = view.getDisplay();
                    if (display != null && display.getDisplayId() == id) update(display);
                }
                @Override public void onDisplayAdded(int id) {}
                @Override public void onDisplayRemoved(int id) {}
            }
            view.addOnAttachStateChangeListener(new Refresh());
        }

        synchronized void presentationStarted() { schedule(); }

        synchronized void restart() {
            generation++;
            previous = null;
            lastSampleTime = 0;
            invalidate(null);
        }

        synchronized void resize(int viewWidth, int viewHeight, int width, int height) {
            if (this.viewWidth == viewWidth && this.viewHeight == viewHeight &&
                    this.width == width && this.height == height) return;
            this.viewWidth = viewWidth;
            this.viewHeight = viewHeight;
            this.width = width;
            this.height = height;
            generation++;
            previous = null;
            lastSampleTime = 0;
            dirty.clear();
            invalidate(null);
        }

        void invalidate(RectF area) {
            invalidate(area, false);
        }

        synchronized void invalidate(RectF area, boolean exactTileBounds) {
            invalidate(area, exactTileBounds, 0);
        }

        synchronized void invalidateInk(RectF area, long sampleTime) {
            invalidate(area, false, sampleTime);
        }

        private void invalidate(RectF area, boolean exactTileBounds, long sampleTime) {
            if (width <= 0 || height <= 0 || viewWidth <= 0 || viewHeight <= 0) return;
            int columns = (width + TILE - 1) / TILE;
            int rows = (height + TILE - 1) / TILE;
            if (area == null) {
                dirty.set(0, columns * rows);
                clips = new Rect[columns * rows];
                damage.set(0, 0, width, height);
            } else {
                // A replaced, pixel-aligned scene tile cannot affect its eight neighbours.
                // Resampling and live stroke geometry still need the antialias fringe.
                int fringe = exactTileBounds && width == viewWidth && height == viewHeight ? 0 : 1;
                int left = Math.max(0, (int)Math.floor(area.left * width / viewWidth - fringe));
                int right = Math.min(width, (int)Math.ceil(area.right * width / viewWidth + fringe));
                int top = Math.max(0, (int)Math.floor(area.top * height / viewHeight - fringe));
                int bottom = Math.min(height, (int)Math.ceil(area.bottom * height / viewHeight + fringe));
                if (left >= right || top >= bottom) return;
                lastSampleTime = Math.max(lastSampleTime, sampleTime);
                damage.union(left, top, right, bottom);
                for (int row = top / TILE; row <= (bottom - 1) / TILE; row++) {
                    for (int col = left / TILE; col <= (right - 1) / TILE; col++) {
                        int index = row * columns + col;
                        if (!dirty.get(index)) {
                            dirty.set(index);
                            clips[index] = new Rect(left, top, right, bottom);
                        } else if (clips[index] != null) {
                            clips[index].union(left, top, right, bottom);
                        }
                    }
                }
            }
            schedule();
        }

        private void schedule() {
            if (!scheduled && !dirty.isEmpty() && presentationAvailable.getAsBoolean() && !worker.isShutdown()) {
                scheduled = true;
                // NativeCanvasView already gates production to a single
                // successor while EGL presents. A second frame timer here
                // delays DOWN and quick turns even when the output is idle.
                // Web overlays have no presentation signal and still pace to vblank.
                long delay = background != null || lastCaptureNanos == 0 ? 0 :
                    Math.max(0, frameIntervalNanos - (System.nanoTime() - lastCaptureNanos));
                try { worker.schedule(this::render, delay, TimeUnit.NANOSECONDS); }
                catch (java.util.concurrent.RejectedExecutionException closing) { scheduled = false; }
            }
        }

        private void render() {
            final BitSet regions;
            final Rect[] patches;
            final int w, h, logicalWidth, logicalHeight, columns, stamp, baseColor;
            final boolean fresh;
            final Bitmap[] tiles;
            final Rect frameDamage;
            final long version, sampleTime;
            synchronized (this) {
                if (dirty.isEmpty() || !ready.getAsBoolean()) { scheduled = false; return; }
                lastCaptureNanos = System.nanoTime();
                regions = dirty;
                patches = clips;
                clips = new Rect[patches.length];
                dirty = new BitSet();
                frameDamage = new Rect(damage);
                damage.setEmpty();
                stamp = generation;
                version = sceneVersion.getAsLong();
                sampleTime = lastSampleTime;
                lastSampleTime = 0;
                w = width;
                h = height;
                logicalWidth = viewWidth;
                logicalHeight = viewHeight;
                columns = (w + TILE - 1) / TILE;
                fresh = previous == null;
                tiles = fresh
                    ? new Bitmap[columns * ((h + TILE - 1) / TILE)]
                    : previous.tiles.clone();
                baseColor = previous == null ? Color.TRANSPARENT : previous.baseColor;
            }
            if (android.os.Build.VERSION.SDK_INT >= 29 && android.os.Trace.isEnabled()) {
                android.os.Trace.setCounter("Fcboard dirty ink tiles", regions.cardinality());
            }
            Integer color = uniformColor.get();
            if (color != null) {
                Arrays.fill(tiles, null);
                publishFrame(w, h, stamp, tiles, color, frameDamage, version, sampleTime, null);
            } else {
                // A page replacement starts with a full invalidation. Empty
                // cells can share the clear color instead of allocating a
                // bitmap and uploading a solid texture for every cell.
                int clear = fresh && background != null ? background.baseColor() : baseColor;
                renderTiles(regions, patches, w, h, logicalWidth, logicalHeight, columns, stamp,
                    tiles, clear, frameDamage, version, sampleTime);
            }
        }

        private void renderTiles(BitSet regions, Rect[] patches, int w, int h, int logicalWidth, int logicalHeight,
                int columns, int stamp, Bitmap[] tiles, int baseColor, Rect damage, long version, long sampleTime) {
            final NativeInkFrame source;
            final long deadline;
            synchronized (this) {
                if (stamp != generation) { scheduled = false; if (!dirty.isEmpty()) schedule(); return; }
                source = previous;
                deadline = System.nanoTime() + Math.min(6_000_000L, frameIntervalNanos / 3);
            }
            android.os.Trace.beginSection("NativeInk.composeTiles");
            try {
                for (int index = regions.nextSetBit(0); index >= 0; index = regions.nextSetBit(index + 1)) {
                    int left = (index % columns) * TILE;
                    int top = (index / columns) * TILE;
                    int right = Math.min(left + TILE, w);
                    int bottom = Math.min(top + TILE, h);
                    Rect patch = patches[index];
                    boolean partial = patch != null && patch.intersect(left, top, right, bottom)
                        && patch.width() * patch.height() < (right - left) * (bottom - top);
                    if (!partial) patches[index] = null;
                    if (!partial && background != null && w == logicalWidth && h == logicalHeight
                            && baseColor == background.baseColor() && background.isBlank(index % columns, index / columns)) {
                        tiles[index] = null;
                        regions.clear(index);
                        continue;
                    }
                    // Retain pixels outside this finger's damage, even when another
                    // pointer at the opposite edge invalidates the same frame.
                    Bitmap previousTile = tiles[index];
                    Bitmap tile = acquire(index, right - left, bottom - top, source);
                    Canvas canvas = tileCanvas;
                    canvas.setBitmap(tile);
                    if (partial) {
                        if (previousTile == null) tile.eraseColor(baseColor);
                        else if (repair.isEmpty()) canvas.drawBitmap(previousTile, 0, 0, copy);
                        else if (!patch.contains(repair)) {
                            repair.offset(-left, -top);
                            canvas.drawBitmap(previousTile, repair, repair, copy);
                        }
                        canvas.clipRect(patch.left - left, patch.top - top, patch.right - left, patch.bottom - top);
                        if (background == null) canvas.drawColor(Color.TRANSPARENT, android.graphics.PorterDuff.Mode.CLEAR);
                    } else if (background == null) tile.eraseColor(Color.TRANSPARENT);
                    canvas.translate(-left, -top);
                    canvas.scale((float)w / logicalWidth, (float)h / logicalHeight);
                    paint.accept(canvas);
                    canvas.setBitmap(null);
                    tiles[index] = tile;
                    regions.clear(index);
                    if (!regions.isEmpty() && ((background != null && background.inputWaiting())
                            || System.nanoTime() >= deadline)) {
                        // Input already queued on this worker can run between tile slices.
                        try {
                            worker.execute(() -> renderTiles(regions, patches, w, h, logicalWidth, logicalHeight,
                                columns, stamp, tiles, baseColor, damage, version, sampleTime));
                        } catch (java.util.concurrent.RejectedExecutionException closing) { /* Worker shutdown. */ }
                        return;
                    }
                }
            } finally {
                android.os.Trace.endSection();
            }
            publishFrame(w, h, stamp, tiles, baseColor, damage, version, sampleTime, patches);
        }

        private void publishFrame(int w, int h, int stamp, Bitmap[] tiles, int baseColor, Rect damage,
                long version, long sampleTime, Rect[] patches) {
            synchronized (this) {
                if (stamp == generation) {
                    previous = new NativeInkFrame(w, h, tiles, baseColor, damage, ready.getAsBoolean(), version, sampleTime,
                        previous == null ? null : previous.token, patches);
                    publish.accept(previous);
                }
                scheduled = false;
                if (!dirty.isEmpty()) schedule();
            }
        }
    }

    static int bufferWidth(int viewWidth, int viewHeight, long pixelBudget) {
        return Math.max(1, (int)Math.round(viewWidth * scale(viewWidth, viewHeight, pixelBudget)));
    }
    static int bufferHeight(int viewWidth, int viewHeight, long pixelBudget) {
        return Math.max(1, (int)Math.round(viewHeight * scale(viewWidth, viewHeight, pixelBudget)));
    }
    private static double scale(int width, int height, long budget) {
        return Math.min(1, Math.sqrt((double)budget / Math.max(1L, (long)width * height)));
    }
}
