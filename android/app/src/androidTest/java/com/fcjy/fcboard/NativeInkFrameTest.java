package com.fcjy.fcboard;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.RectF;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import java.util.concurrent.Executors;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class NativeInkFrameTest {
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

    @Test public void disjointPointerDamageReusesUntouchedTilesAndKeepsPreviousFrame() throws Exception {
        ScheduledExecutorService worker=Executors.newSingleThreadScheduledExecutor();
        try{
            int edge=NativeScene.SIZE;
            LinkedBlockingQueue<NativeInkFrame> frames=new LinkedBlockingQueue<>();
            AtomicInteger color=new AtomicInteger(Color.RED), tiles=new AtomicInteger();
            NativeInkFrame.Producer producer=new NativeInkFrame.Producer(worker,
                canvas->{tiles.incrementAndGet();canvas.drawColor(color.get());},()->true,frames::add);
            producer.resize(3*edge,edge,3*edge,edge);
            NativeInkFrame before=frames.poll(3,TimeUnit.SECONDS);
            assertNotNull(before);
            assertEquals(3,tiles.getAndSet(0));

            worker.execute(()->{
                color.set(Color.BLUE);
                producer.invalidate(new RectF(3,3,9,9));
                producer.invalidate(new RectF(2*edge+3,3,2*edge+9,9));
            });
            NativeInkFrame after=frames.poll(3,TimeUnit.SECONDS);
            assertNotNull(after);
            assertEquals(2,tiles.get());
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
}
