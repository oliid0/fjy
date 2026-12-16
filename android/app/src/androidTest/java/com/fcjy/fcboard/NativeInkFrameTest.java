package com.fcjy.fcboard;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.RectF;
import android.media.Image;
import android.media.ImageReader;
import android.os.SystemClock;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import java.util.concurrent.Executors;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class NativeInkFrameTest {
    @Test public void repairUsesOnlyMissingSwapsAndFallsBackWhenAgeIsUnknown() {
        java.util.ArrayDeque<java.util.BitSet> history = new java.util.ArrayDeque<>();
        history.add(java.util.BitSet.valueOf(new long[]{2}));
        history.add(java.util.BitSet.valueOf(new long[]{4}));
        java.util.BitSet changed = java.util.BitSet.valueOf(new long[]{1});
        for (int age = 0; age <= 4; age++) {
            int expected = new int[]{15, 1, 3, 7, 15}[age];
            assertEquals(expected, NativeInkOutput.repairTiles(changed, history, age, 4).toLongArray()[0]);
        }
        assertEquals(1, changed.cardinality());
        int[] damage = new int[4];
        assertEquals(1, NativeInkOutput.damageRectangles(history.getFirst(), 2, 300, 270, damage));
        assertArrayEquals(new int[]{256, 14, 44, 256}, damage);
    }

    @Test public void sparsePageOnlyPaintsOccupiedTilesAndClearsRemovedContent() throws Exception {
        ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
        try {
            int edge = NativeInkFrame.TILE;
            LinkedBlockingQueue<NativeInkFrame> frames = new LinkedBlockingQueue<>();
            AtomicInteger painted = new AtomicInteger();
            AtomicInteger occupied = new AtomicInteger(0);
            NativeInkFrame.Producer producer = new NativeInkFrame.Producer(worker, canvas -> {
                painted.incrementAndGet();
                canvas.drawColor(Color.BLUE);
            }, () -> true, () -> null, frames::add, () -> true, () -> 0, new NativeInkFrame.TileBackground() {
                @Override public int baseColor() { return Color.WHITE; }
                @Override public boolean isBlank(int column, int row) { return column != occupied.get() || row != 0; }
            });
            producer.resize(3840, 2160, 3840, 2160);
            NativeInkFrame page = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(page);
            assertEquals(Color.WHITE, page.baseColor);
            assertEquals(1, painted.get());
            assertEquals(Color.BLUE, page.tileAt(0).getPixel(2, 2));
            assertNull(page.tileAt(1));

            occupied.set(1);
            producer.invalidate(new RectF(0, 0, 2 * edge, edge), true);
            NativeInkFrame moved = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(moved);
            assertNull(moved.tileAt(0));
            assertEquals(Color.BLUE, moved.tileAt(1).getPixel(2, 2));
            assertEquals(2, painted.get());
            assertEquals(Color.BLUE, page.tileAt(0).getPixel(2, 2));

            // A scaled output cell can sample several source cells.
            producer.resize(4 * edge, 2 * edge, 2 * edge, edge);
            NativeInkFrame scaled = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(scaled);
            assertNotNull(scaled.tileAt(0));
            assertNotNull(scaled.tileAt(1));
            assertEquals(4, painted.get());
        } finally { worker.shutdownNow(); }
    }

    @Test public void alternatingTinyEditsPreserveDistantInkAndBlankBackgroundAcrossSwaps() throws Exception {
        int edge = NativeInkFrame.TILE;
        int width = 3 * edge;
        Bitmap left = Bitmap.createBitmap(edge, edge, Bitmap.Config.ARGB_8888);
        Bitmap right = Bitmap.createBitmap(edge, edge, Bitmap.Config.ARGB_8888);
        left.eraseColor(Color.RED);
        right.eraseColor(Color.BLUE);
        try (ImageReader reader = ImageReader.newInstance(width, edge, PixelFormat.RGBA_8888, 3)) {
            NativeInkOutput output = new NativeInkOutput(reader.getSurface());
            try {
                java.util.concurrent.atomic.AtomicInteger acquired = new java.util.concurrent.atomic.AtomicInteger();
                for (int i = 0; i < 12; i++) {
                    boolean ink = (i & 1) == 0;
                    NativeInkFrame frame = new NativeInkFrame(width, edge, new Bitmap[]{left, null, ink ? right : null},
                        Color.WHITE, new Rect(2 * edge, 0, width, edge), true);
                    assertSame(frame, output.present(() -> {
                        acquired.incrementAndGet();
                        return frame;
                    }));
                    assertEquals(i + 1, acquired.get());
                    try (Image image = nextImage(reader)) {
                        assertPixel(image, 8, 8, Color.RED);
                        assertPixel(image, edge + 8, 8, Color.WHITE);
                        assertPixel(image, 2 * edge + 8, 8, ink ? Color.BLUE : Color.WHITE);
                    }
                }
            } finally { output.release(); }
        } finally { left.recycle(); right.recycle(); }
    }

    @Test public void nativeOutputKeepsUpdatedTilesAlignedAndClearsRetiredTiles() throws Exception {
        int edge = NativeInkFrame.TILE;
        int width = edge + 20;
        Rect area = new Rect(0, 0, width, edge);
        Bitmap left = Bitmap.createBitmap(edge, edge, Bitmap.Config.ARGB_8888);
        Bitmap updated = Bitmap.createBitmap(edge, edge, Bitmap.Config.ARGB_8888);
        Bitmap right = Bitmap.createBitmap(20, edge, Bitmap.Config.ARGB_8888);
        left.eraseColor(Color.BLUE);
        android.graphics.Paint paint = new android.graphics.Paint();
        paint.setColor(Color.RED);
        new Canvas(left).drawRect(0, 0, edge, edge / 2f, paint);
        updated.eraseColor(Color.GREEN);
        right.eraseColor(Color.YELLOW);
        try (ImageReader reader = ImageReader.newInstance(width, edge, PixelFormat.RGBA_8888, 2)) {
            NativeInkOutput output = new NativeInkOutput(reader.getSurface());
            try {
                output.prepare();
                assertNull(reader.acquireNextImage());
                output.present(() -> new NativeInkFrame(width, edge, new Bitmap[]{left, null}, Color.WHITE, area, true));
                try (Image image = nextImage(reader)) {
                    assertPixel(image, 8, 8, Color.RED);
                    assertPixel(image, 8, edge - 8, Color.BLUE);
                    assertPixel(image, edge + 8, 8, Color.WHITE);
                }
                output.present(() -> new NativeInkFrame(width, edge, new Bitmap[]{updated, right}, Color.WHITE, area, true));
                try (Image image = nextImage(reader)) {
                    assertPixel(image, 8, 8, Color.GREEN);
                    assertPixel(image, edge + 8, 8, Color.YELLOW);
                }
                output.present(() -> new NativeInkFrame(width, edge, new Bitmap[]{null, right}, Color.WHITE, area, true));
                try (Image image = nextImage(reader)) {
                    assertPixel(image, 8, 8, Color.WHITE);
                    assertPixel(image, edge + 8, 8, Color.YELLOW);
                }
                output.present(() -> new NativeInkFrame(width, edge, new Bitmap[]{null, null}, Color.WHITE, area, true));
                try (Image image = nextImage(reader)) {
                    assertPixel(image, 8, 8, Color.WHITE);
                    assertPixel(image, edge + 8, 8, Color.WHITE);
                }
            } finally {
                output.release();
            }
        } finally {
            left.recycle();
            updated.recycle();
            right.recycle();
        }
    }

    private static Image nextImage(ImageReader reader) {
        long deadline = SystemClock.uptimeMillis() + 3000;
        do {
            Image image = reader.acquireNextImage();
            if (image != null) return image;
            SystemClock.sleep(5);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError("No native ink frame arrived");
    }

    private static void assertPixel(Image image, int x, int y, int argb) {
        Image.Plane plane = image.getPlanes()[0];
        java.nio.ByteBuffer bytes = plane.getBuffer();
        int index = y * plane.getRowStride() + x * plane.getPixelStride();
        assertEquals(argb, Color.argb(bytes.get(index + 3) & 255, bytes.get(index) & 255,
            bytes.get(index + 1) & 255, bytes.get(index + 2) & 255));
    }

    @Test public void uniformFirstFrameKeepsPixelsWhenTheFirstStrokeDamagesOneTile() throws Exception {
        ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
        try {
            int edge = NativeScene.SIZE;
            LinkedBlockingQueue<NativeInkFrame> frames = new LinkedBlockingQueue<>();
            AtomicBoolean blank = new AtomicBoolean(true);
            AtomicInteger paintedTiles = new AtomicInteger();
            NativeInkFrame.Producer producer = new NativeInkFrame.Producer(worker, canvas -> {
                paintedTiles.incrementAndGet();
                canvas.drawColor(Color.WHITE);
                android.graphics.Paint paint = new android.graphics.Paint();
                paint.setColor(Color.BLACK);
                canvas.drawRect(10, 10, 15, 15, paint);
            }, () -> true, () -> blank.get() ? Color.WHITE : null, frames::add);
            producer.resize(edge * 2, edge, edge * 2, edge);
            NativeInkFrame first = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(first);
            assertEquals(0, paintedTiles.get());

            worker.execute(() -> {
                blank.set(false);
                producer.invalidate(new RectF(10, 10, 15, 15));
            });
            NativeInkFrame stroke = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(stroke);
            assertEquals(1, paintedTiles.get());
            assertEquals(new Rect(9, 9, 16, 16), stroke.damage);
            try (ImageReader reader = ImageReader.newInstance(edge * 2, edge, PixelFormat.RGBA_8888, 2)) {
                NativeInkOutput surface = new NativeInkOutput(reader.getSurface());
                try {
                    surface.present(() -> first);
                    try (Image image = nextImage(reader)) {
                        assertPixel(image, edge + 12, 12, Color.WHITE);
                    }
                    for (int i = 0; i < 3; i++) {
                        surface.present(() -> stroke);
                        try (Image image = nextImage(reader)) {
                            assertPixel(image, 12, 12, Color.BLACK);
                            assertPixel(image, edge + 12, 12, Color.WHITE);
                        }
                        surface.present(() -> first);
                        try (Image image = nextImage(reader)) {
                            assertPixel(image, 12, 12, Color.WHITE);
                            assertPixel(image, edge + 12, 12, Color.WHITE);
                        }
                    }
                } finally {
                    surface.release();
                }
            }
            Bitmap output = Bitmap.createBitmap(edge * 2, edge, Bitmap.Config.ARGB_8888);
            try {
                Rect area = new Rect(0, 0, output.getWidth(), output.getHeight());
                Canvas canvas = new Canvas(output);
                stroke.draw(canvas, area, null);
                assertEquals(Color.BLACK, output.getPixel(12, 12));
                assertEquals(Color.WHITE, output.getPixel(edge + 12, 12));
                first.draw(canvas, area, null);
                assertEquals(Color.WHITE, output.getPixel(12, 12));
            } finally {
                output.recycle();
            }
        } finally {
            worker.shutdownNow();
        }
    }

    @Test public void fullRepaintYieldsToPendingInputBeforePublishing() throws Exception {
        ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
        CountDownLatch entered = new CountDownLatch(1), resume = new CountDownLatch(1), published = new CountDownLatch(1);
        AtomicInteger tiles = new AtomicInteger();
        AtomicBoolean inputConsumed = new AtomicBoolean(), publishedAfterInput = new AtomicBoolean();
        try {
            NativeInkFrame.Producer producer = new NativeInkFrame.Producer(worker, canvas -> {
                if (tiles.getAndIncrement() != 0) return;
                entered.countDown();
                try { resume.await(3, TimeUnit.SECONDS); }
                catch (InterruptedException closing) { Thread.currentThread().interrupt(); }
                android.os.SystemClock.sleep(8);
            }, () -> true, frame -> {
                publishedAfterInput.set(inputConsumed.get());
                published.countDown();
            });
            int edge = NativeScene.SIZE;
            producer.resize(6 * edge, edge, 6 * edge, edge);
            assertTrue(entered.await(3, TimeUnit.SECONDS));
            worker.execute(() -> inputConsumed.set(true));
            resume.countDown();
            assertTrue(published.await(3, TimeUnit.SECONDS));
            assertTrue(publishedAfterInput.get());
            assertEquals(6, tiles.get());
        } finally {
            resume.countDown();
            worker.shutdownNow();
        }
    }

    @Test public void queuedInputRunsBetweenTilesWithoutDroppingTheRemainingDamage() throws Exception {
        ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
        try {
            int edge = NativeInkFrame.TILE;
            LinkedBlockingQueue<NativeInkFrame> frames = new LinkedBlockingQueue<>();
            AtomicInteger painted = new AtomicInteger(), atInput = new AtomicInteger();
            AtomicBoolean queued = new AtomicBoolean();
            NativeInkFrame.Producer producer = new NativeInkFrame.Producer(worker, canvas -> {
                canvas.drawColor(Color.BLUE);
                if (painted.incrementAndGet() == 1) {
                    queued.set(true);
                    worker.execute(() -> {
                        atInput.set(painted.get());
                        queued.set(false);
                    });
                }
            }, () -> true, () -> null, frames::add, () -> true, () -> 0, new NativeInkFrame.TileBackground() {
                @Override public int baseColor() { return Color.WHITE; }
                @Override public boolean isBlank(int column, int row) { return false; }
                @Override public boolean inputWaiting() { return queued.get(); }
            });
            producer.resize(3*edge, edge, 3*edge, edge);
            NativeInkFrame result = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(result);
            assertEquals(1, atInput.get());
            assertEquals(3, painted.get());
            for (int i = 0; i < 3; i++) assertEquals(Color.BLUE, result.tileAt(i).getPixel(1,1));
        } finally { worker.shutdownNow(); }
    }

    @Test public void oppositeCornersStayIncrementalButPageReplacementDoesNot() throws Exception {
        ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
        try {
            int size = 3 * NativeInkFrame.TILE;
            LinkedBlockingQueue<NativeInkFrame> frames = new LinkedBlockingQueue<>();
            NativeInkFrame.Producer producer = new NativeInkFrame.Producer(worker,
                canvas -> canvas.drawColor(Color.WHITE), () -> true, frames::add);
            producer.resize(size, size, size, size);
            NativeInkFrame initial = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(initial);
            worker.execute(() -> {
                producer.invalidateInk(new RectF(0, 0, 4, 4), 1);
                producer.invalidateInk(new RectF(size - 4, size - 4, size, size), 2);
            });
            NativeInkFrame tips = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(tips);
            assertEquals(new Rect(0, 0, size, size), tips.damage);
            assertNotNull(tips.uploadPatch(0, initial.token));
            assertNotNull(tips.uploadPatch(8, initial.token));
            assertNull(tips.uploadPatch(0, new Object()));
            assertSame(initial.tileAt(4), tips.tileAt(4));
            producer.invalidate(null);
            NativeInkFrame page = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(page);
            assertNull(page.uploadPatch(0, tips.token));
        } finally {
            worker.shutdownNow();
        }
    }

    @Test public void disjointPointerDamageReusesUntouchedTilesAndKeepsPreviousFrame() throws Exception {
        ScheduledExecutorService worker=Executors.newSingleThreadScheduledExecutor();
        try{
            int edge=NativeScene.SIZE;
            LinkedBlockingQueue<NativeInkFrame> frames=new LinkedBlockingQueue<>();
            AtomicInteger color=new AtomicInteger(Color.RED), tiles=new AtomicInteger();
            AtomicLong sceneVersion = new AtomicLong(1);
            AtomicBoolean presentationAvailable = new AtomicBoolean(true);
            NativeInkFrame.Producer producer=new NativeInkFrame.Producer(worker,
                canvas->{tiles.incrementAndGet();canvas.drawColor(color.get());},()->true,
                () -> null,frames::add,presentationAvailable::get,sceneVersion::get);
            producer.resize(3*edge,edge,3*edge,edge);
            NativeInkFrame before=frames.poll(3,TimeUnit.SECONDS);
            assertNotNull(before);
            assertEquals(1L, before.sceneVersion);
            assertEquals(3,tiles.getAndSet(0));

            presentationAvailable.set(false);
            worker.execute(()->{
                color.set(Color.BLUE);
                sceneVersion.set(2);
                producer.invalidateInk(new RectF(3,3,9,9), 18);
                producer.invalidateInk(new RectF(2*edge+3,3,2*edge+9,9), 21);
            });
            assertNull(frames.poll(120, TimeUnit.MILLISECONDS));
            assertEquals(0,tiles.get());
            presentationAvailable.set(true);
            producer.presentationStarted();
            NativeInkFrame after=frames.poll(3,TimeUnit.SECONDS);
            assertNotNull(after);
            assertEquals(2L, after.sceneVersion);
            assertEquals(21L, after.sampleTime);
            Rect leftPatch = after.uploadPatch(0, before.token);
            Rect rightPatch = after.uploadPatch(2, before.token);
            assertNotNull(leftPatch);
            assertNotNull(rightPatch);
            assertTrue(leftPatch.contains(3, 3, 9, 9));
            assertTrue(rightPatch.contains(2 * edge + 3, 3, 2 * edge + 9, 9));
            assertTrue(leftPatch.width() < edge && rightPatch.width() < edge);
            assertNull(after.uploadPatch(0, new Object()));
            assertNull(after.uploadPatch(1, before.token));
            assertEquals(2,tiles.get());
            tiles.set(0);
            producer.invalidate(new RectF(edge, 0, 2 * edge, edge), true);
            NativeInkFrame canonical = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(canonical);
            assertEquals(0L, canonical.sampleTime);
            assertNull(canonical.uploadPatch(1, after.token));
            assertEquals(1, tiles.get());
            assertSame(after.tileAt(0), canonical.tileAt(0));
            assertSame(after.tileAt(2), canonical.tileAt(2));
            Bitmap output=Bitmap.createBitmap(3*edge,edge,Bitmap.Config.ARGB_8888);
            try{
                Rect area=new Rect(0,0,output.getWidth(),output.getHeight());
                Canvas canvas=new Canvas(output);
                after.draw(canvas, area, null);
                assertEquals(Color.BLUE,output.getPixel(5,5));
                assertEquals(Color.RED,output.getPixel(edge+5,5));
                assertEquals(Color.BLUE,output.getPixel(2*edge+5,5));
                before.draw(canvas, area, null);
                assertEquals(Color.RED,output.getPixel(5,5));
                assertEquals(Color.RED,output.getPixel(2*edge+5,5));
            }finally{output.recycle();}
        }finally{worker.shutdownNow();}
    }

    @Test public void repeatedTipsRepairLocalCoordinatesAndSkippedFramesCopyAllChanges() throws Exception {
        ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
        try {
            int edge = NativeInkFrame.TILE;
            int width = edge + 90;
            LinkedBlockingQueue<NativeInkFrame> frames = new LinkedBlockingQueue<>();
            AtomicInteger color = new AtomicInteger(Color.RED);
            NativeInkFrame.Producer producer = new NativeInkFrame.Producer(worker,
                canvas -> canvas.drawColor(color.get()), () -> true, frames::add);
            producer.resize(width, edge, width, edge);
            NativeInkFrame a = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(a);
            color.set(Color.BLUE);
            producer.invalidateInk(new RectF(edge+5, 10, edge+15, 20), 1);
            NativeInkFrame b = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(b);
            producer.retire(a, b);
            color.set(Color.GREEN);
            producer.invalidateInk(new RectF(edge+30, 10, edge+40, 20), 2);
            NativeInkFrame c = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(c);
            assertSame(a.tileAt(1), c.tileAt(1));
            assertEquals(Color.BLUE, c.tileAt(1).getPixel(10, 15));
            assertEquals(Color.GREEN, c.tileAt(1).getPixel(35, 15));
            // Consumer skipped c. A repair based only on d would lose the green tip.
            color.set(Color.YELLOW);
            producer.invalidateInk(new RectF(edge+50, 10, edge+60, 20), 3);
            NativeInkFrame d = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(d);
            producer.retire(b, d);
            color.set(Color.WHITE);
            producer.invalidateInk(new RectF(edge+70, 10, edge+80, 20), 4);
            NativeInkFrame e = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(e);
            assertSame(b.tileAt(1), e.tileAt(1));
            assertEquals(Color.GREEN, e.tileAt(1).getPixel(35, 15));
            assertEquals(Color.YELLOW, e.tileAt(1).getPixel(55, 15));
            assertEquals(Color.WHITE, e.tileAt(1).getPixel(75, 15));
            assertEquals(Color.RED, d.tileAt(1).getPixel(75, 15));
        } finally { worker.shutdownNow(); }
    }

    @Test public void overlappingPresentationRepairsBothPreviousTips() throws Exception {
        ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
        try {
            int size = NativeInkFrame.TILE;
            LinkedBlockingQueue<NativeInkFrame> frames = new LinkedBlockingQueue<>();
            AtomicInteger color = new AtomicInteger(Color.WHITE);
            NativeInkFrame.Producer producer = new NativeInkFrame.Producer(worker,
                canvas -> canvas.drawColor(color.get()), () -> true, frames::add);
            producer.resize(size, size, size, size);
            NativeInkFrame a = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(a);
            color.set(Color.RED);
            producer.invalidate(new RectF(10, 10, 20, 20));
            NativeInkFrame b = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(b);
            color.set(Color.GREEN);
            producer.invalidate(new RectF(30, 10, 40, 20));
            NativeInkFrame c = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(c);
            // EGL only releases A after the worker has already composed C.
            producer.retire(a, b);
            color.set(Color.BLUE);
            producer.invalidate(new RectF(50, 10, 60, 20));
            NativeInkFrame d = frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(d);
            assertSame(a.tileAt(0), d.tileAt(0));
            assertEquals(Color.RED, d.tileAt(0).getPixel(15, 15));
            assertEquals(Color.GREEN, d.tileAt(0).getPixel(35, 15));
            assertEquals(Color.BLUE, d.tileAt(0).getPixel(55, 15));
            assertEquals(Color.WHITE, d.tileAt(0).getPixel(75, 15));
            assertEquals(Color.WHITE, c.tileAt(0).getPixel(55, 15));
        } finally { worker.shutdownNow(); }
    }

    @Test public void tipDamageIsClippedAndOnlyReleasedTilesAreReused() throws Exception {
        ScheduledExecutorService worker=Executors.newSingleThreadScheduledExecutor();
        try {
            int size=NativeInkFrame.TILE;
            LinkedBlockingQueue<NativeInkFrame> frames=new LinkedBlockingQueue<>();
            AtomicInteger color=new AtomicInteger(Color.RED);
            NativeInkFrame.Producer producer=new NativeInkFrame.Producer(worker,
                canvas -> canvas.drawColor(color.get()), () -> true, frames::add);
            producer.resize(size,size,size,size);
            NativeInkFrame a=frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(a);
            color.set(Color.BLUE);
            producer.invalidate(new RectF(10,10,20,20));
            NativeInkFrame b=frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(b);
            assertEquals(Color.RED,a.tileAt(0).getPixel(15,15));
            assertEquals(Color.BLUE,b.tileAt(0).getPixel(15,15));
            assertEquals(Color.RED,b.tileAt(0).getPixel(40,40));
            producer.retire(a,b);
            color.set(Color.GREEN);
            producer.invalidate(new RectF(30,30,50,50));
            NativeInkFrame c=frames.poll(3, TimeUnit.SECONDS);
            assertNotNull(c);
            assertSame(a.tileAt(0),c.tileAt(0));
            assertEquals(Color.RED,b.tileAt(0).getPixel(40,40));
            assertEquals(Color.BLUE,c.tileAt(0).getPixel(15,15));
            assertEquals(Color.GREEN,c.tileAt(0).getPixel(40,40));
        } finally { worker.shutdownNow(); }
    }
}
