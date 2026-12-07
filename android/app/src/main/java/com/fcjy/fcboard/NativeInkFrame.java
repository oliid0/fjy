package com.fcjy.fcboard;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.graphics.RectF;
import java.util.BitSet;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** A frame owns immutable output tiles. Input never waits for a surface buffer. */
final class NativeInkFrame {
    private static final int TILE = NativeScene.SIZE;
    final int width, height;
    final Rect damage;
    final boolean ready;
    private final Bitmap[] tiles;
    private final int columns;

    NativeInkFrame(int width, int height, Bitmap[] tiles, Rect damage, boolean ready) {
        this.width = width;
        this.height = height;
        this.tiles = tiles;
        this.damage = damage;
        this.ready = ready;
        columns = (width + TILE - 1) / TILE;
    }

    void draw(Canvas canvas, Rect area) {
        int right = Math.min(area.right, width);
        int bottom = Math.min(area.bottom, height);
        Rect destination = new Rect();
        for (int y = Math.max(0, area.top) / TILE; y * TILE < bottom; y++) {
            for (int x = Math.max(0, area.left) / TILE; x * TILE < right; x++) {
                Bitmap tile = tiles[y * columns + x];
                if (tile != null) {
                    destination.set(x*TILE,y*TILE,x*TILE+tile.getWidth(),y*TILE+tile.getHeight());
                    canvas.drawBitmap(tile,null,destination,null);
                }
            }
        }
    }

    static final class Producer {
        private final ScheduledExecutorService worker;
        private final Consumer<Canvas> paint;
        private final BooleanSupplier ready;
        private final Consumer<NativeInkFrame> publish;
        private int viewWidth, viewHeight, width, height, generation;
        private boolean scheduled;
        private int frameIntervalMs = 16;
        private long lastCapture;
        private BitSet dirty = new BitSet();
        private NativeInkFrame previous;

        Producer(ScheduledExecutorService worker, Consumer<Canvas> paint, BooleanSupplier ready,
                Consumer<NativeInkFrame> publish) {
            this.worker = worker;
            this.paint = paint;
            this.ready = ready;
            this.publish = publish;
        }

        synchronized void setFrameInterval(int milliseconds) { frameIntervalMs = milliseconds; }

        synchronized void resize(int viewWidth, int viewHeight, int width, int height) {
            if (this.viewWidth == viewWidth && this.viewHeight == viewHeight &&
                    this.width == width && this.height == height) return;
            this.viewWidth = viewWidth;
            this.viewHeight = viewHeight;
            this.width = width;
            this.height = height;
            generation++;
            previous = null;
            dirty.clear();
            invalidate(null);
        }

        synchronized void invalidate(RectF area) {
            if (width <= 0 || height <= 0 || viewWidth <= 0 || viewHeight <= 0) return;
            int columns = (width + TILE - 1) / TILE;
            int rows = (height + TILE - 1) / TILE;
            if (area == null) dirty.set(0, columns * rows);
            else {
                // Include the antialias fringe and every cell touched by the draw.
                int left = Math.max(0, (int)Math.floor(area.left * width / viewWidth - 1) / TILE);
                int right = Math.min(columns, ((int)Math.ceil(area.right * width / viewWidth + 1) + TILE - 1) / TILE);
                int top = Math.max(0, (int)Math.floor(area.top * height / viewHeight - 1) / TILE);
                int bottom = Math.min(rows, ((int)Math.ceil(area.bottom * height / viewHeight + 1) + TILE - 1) / TILE);
                if (left >= right || top >= bottom) return;
                for (int row = top; row < bottom; row++) dirty.set(row * columns + left, row * columns + right);
            }
            schedule();
        }

        private void schedule() {
            if (!scheduled && !worker.isShutdown()) {
                scheduled = true;
                long now = android.os.SystemClock.uptimeMillis();
                int interval = now < BoardPerformance.inputBusyUntil() ? Math.max(24, frameIntervalMs) : frameIntervalMs;
                long delay = Math.max(0, lastCapture + interval - now);
                try { worker.schedule(this::render, delay, TimeUnit.MILLISECONDS); }
                catch (java.util.concurrent.RejectedExecutionException closing) { scheduled = false; }
            }
        }

        private void render() {
            final BitSet regions;
            final int w, h, logicalWidth, logicalHeight, columns, stamp;
            final Bitmap[] tiles;
            synchronized (this) {
                if (dirty.isEmpty() || !ready.getAsBoolean()) { scheduled = false; return; }
                lastCapture = android.os.SystemClock.uptimeMillis();
                regions = dirty;
                dirty = new BitSet();
                stamp = generation;
                w = width;
                h = height;
                logicalWidth = viewWidth;
                logicalHeight = viewHeight;
                columns = (w + TILE - 1) / TILE;
                tiles = previous == null
                    ? new Bitmap[columns * ((h + TILE - 1) / TILE)]
                    : previous.tiles.clone();
            }
            renderTiles(regions, w, h, logicalWidth, logicalHeight, columns, stamp, tiles, new Rect());
        }

        private void renderTiles(BitSet regions, int w, int h, int logicalWidth, int logicalHeight,
                int columns, int stamp, Bitmap[] tiles, Rect damage) {
            synchronized (this) {
                if (stamp != generation) { scheduled = false; if (!dirty.isEmpty()) schedule(); return; }
            }
            long deadline = android.os.SystemClock.uptimeMillis() + 6;
            for (int index = regions.nextSetBit(0); index >= 0; index = regions.nextSetBit(index + 1)) {
                int left = (index % columns) * TILE;
                int top = (index / columns) * TILE;
                int right = Math.min(left + TILE, w);
                int bottom = Math.min(top + TILE, h);
                Bitmap tile = Bitmap.createBitmap(right - left, bottom - top, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(tile);
                canvas.translate(-left, -top);
                canvas.scale((float)w / logicalWidth, (float)h / logicalHeight);
                paint.accept(canvas);
                tiles[index] = tile;
                damage.union(left, top, right, bottom);
                regions.clear(index);
                if (!regions.isEmpty() && android.os.SystemClock.uptimeMillis() >= deadline) {
                    // Input already queued on this worker can run between tile slices.
                    try {
                        worker.execute(() -> renderTiles(regions, w, h, logicalWidth, logicalHeight,
                            columns, stamp, tiles, damage));
                    } catch (java.util.concurrent.RejectedExecutionException closing) { /* Worker shutdown. */ }
                    return;
                }
            }
            synchronized (this) {
                if (stamp == generation) {
                    previous = new NativeInkFrame(w, h, tiles, damage, ready.getAsBoolean());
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
