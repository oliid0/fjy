package com.fcjy.fcboard;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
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

    static final class Producer {
        private final ScheduledExecutorService worker;
        private final Consumer<Canvas> paint;
        private final BooleanSupplier ready;
        private final Consumer<NativeInkFrame> publish;
        private final Supplier<Integer> uniformColor;
        private final BooleanSupplier presentationAvailable;
        private final LongSupplier sceneVersion;
        private int viewWidth, viewHeight, width, height, generation;
        private boolean scheduled;
        private volatile boolean frontBuffered;
        private long composeNanos;

        void setFrontBuffered(boolean active) { frontBuffered = active; }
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
        private final java.util.ArrayDeque<Bitmap> spare = new java.util.ArrayDeque<>();
        private final Paint copy = new Paint();
        private final Canvas tileCanvas = new Canvas();

        void retire(NativeInkFrame old, NativeInkFrame shown) {
            if (old == null || old.width != shown.width || old.height != shown.height) return;
            synchronized (spare) {
                for (int i = 0; i < old.tiles.length && spare.size() < 16; i++) {
                    Bitmap tile = old.tiles[i];
                    if (tile != null && tile != shown.tiles[i] && tile.getWidth() == TILE
                            && tile.getHeight() == TILE) spare.addLast(tile);
                }
            }
        }

        private Bitmap acquire(int w, int h) {
            if (w == TILE && h == TILE) {
                synchronized (spare) {
                    Bitmap tile = spare.pollLast();
                    if (tile != null) return tile;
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
            this.worker = worker;
            this.paint = paint;
            this.ready = ready;
            this.uniformColor = uniformColor;
            this.publish = publish;
            this.presentationAvailable = presentationAvailable;
            this.sceneVersion = sceneVersion;
            copy.setXfermode(new android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.SRC));
        }

        synchronized void setRefreshRate(float refreshRate) {
            frameIntervalNanos = Math.round(1_000_000_000d / refreshRate);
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
                // A front-buffer flush does not queue a window buffer. Allow a second
                // tip update per refresh only while the worker has spare capacity.
                boolean tip = frontBuffered && lastSampleTime != 0 && dirty.cardinality() <= 4
                    && composeNanos < frameIntervalNanos / 3;
                long interval = tip ? Math.max(8_333_333L, frameIntervalNanos / 2) : frameIntervalNanos;
                long delay = lastCaptureNanos == 0 ? 0 :
                    Math.max(0, interval - (System.nanoTime() - lastCaptureNanos));
                try { worker.schedule(this::render, delay, TimeUnit.NANOSECONDS); }
                catch (java.util.concurrent.RejectedExecutionException closing) { scheduled = false; }
            }
        }

        private void render() {
            final BitSet regions;
            final Rect[] patches;
            final int w, h, logicalWidth, logicalHeight, columns, stamp, baseColor;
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
                tiles = previous == null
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
                renderTiles(regions, patches, w, h, logicalWidth, logicalHeight, columns, stamp,
                    tiles, baseColor, frameDamage, version, sampleTime);
            }
        }

        private void renderTiles(BitSet regions, Rect[] patches, int w, int h, int logicalWidth, int logicalHeight,
                int columns, int stamp, Bitmap[] tiles, int baseColor, Rect damage, long version, long sampleTime) {
            synchronized (this) {
                if (stamp != generation) { scheduled = false; if (!dirty.isEmpty()) schedule(); return; }
            }
            long deadline = android.os.SystemClock.uptimeMillis() + 6;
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
                    // Retain pixels outside this finger's damage, even when another
                    // pointer at the opposite edge invalidates the same frame.
                    Bitmap previousTile = tiles[index];
                    Bitmap tile = acquire(right - left, bottom - top);
                    Canvas canvas = tileCanvas;
                    canvas.setBitmap(tile);
                    if (partial) {
                        if (previousTile == null) tile.eraseColor(baseColor);
                        else canvas.drawBitmap(previousTile, 0, 0, copy);
                        canvas.clipRect(patch.left - left, patch.top - top, patch.right - left, patch.bottom - top);
                        canvas.drawColor(Color.TRANSPARENT, android.graphics.PorterDuff.Mode.CLEAR);
                    } else tile.eraseColor(Color.TRANSPARENT);
                    canvas.translate(-left, -top);
                    canvas.scale((float)w / logicalWidth, (float)h / logicalHeight);
                    paint.accept(canvas);
                    canvas.setBitmap(null);
                    tiles[index] = tile;
                    regions.clear(index);
                    if (!regions.isEmpty() && android.os.SystemClock.uptimeMillis() >= deadline) {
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
                    composeNanos = System.nanoTime() - lastCaptureNanos;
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
