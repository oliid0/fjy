package com.fcjy.fcboard;

import static org.junit.Assert.*;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Validates the actual WebView/PixelCopy bridge used for document recording and AI vision. */
@RunWith(AndroidJUnit4.class)
public class ClassroomCaptureTest {
    @Test public void capturesVisibleAppPixelsWithoutAnExternalScreenService() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            boolean ready = false;
            for (int attempt = 0; attempt < 60 && !ready; attempt++) {
                CountDownLatch checked = new CountDownLatch(1);
                AtomicReference<String> result = new AtomicReference<>();
                scenario.onActivity(activity -> {
                    if (!activity.isBoardUsable()) { checked.countDown(); return; }
                    activity.getBridge().getWebView().evaluateJavascript(
                        "(() => { const pen = document.querySelector('.fc-unified-toolbar [data-toolbar-pen]');" +
                        "if (!pen) return false; const r = pen.getBoundingClientRect();" +
                        "return r.width > 0 && r.height > 0 && pen.contains(" +
                        "document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()",
                        value -> { result.set(value); checked.countDown(); });
                });
                assertTrue(checked.await(5, TimeUnit.SECONDS));
                if (result.get() != null) {
                    assertEquals("Pen hit target must exist at first reveal", "true", result.get());
                    ready = true;
                }
                if (!ready) Thread.sleep(500);
            }
            assertTrue("Production whiteboard must load", ready);
            CountDownLatch captured = new CountDownLatch(1);
            AtomicReference<String> image = new AtomicReference<>();
            AtomicReference<String> error = new AtomicReference<>();
            scenario.onActivity(activity -> {
                ClassroomPlugin plugin = (ClassroomPlugin) activity.getBridge().getPlugin("FcboardClassroom").getInstance();
                PluginCall call = new PluginCall(null, "FcboardClassroom", "test", "captureFrame", new JSObject()) {
                    @Override public void resolve(JSObject data) { image.set(data.getString("image")); captured.countDown(); }
                    @Override public void reject(String message, String code, Exception exception, JSObject data) { error.set(message); captured.countDown(); }
                };
                plugin.captureFrame(call);
            });
            assertTrue(captured.await(15, TimeUnit.SECONDS));
            assertNull(error.get());
            assertNotNull(image.get());
            byte[] bytes = Base64.decode(image.get().substring(image.get().indexOf(',') + 1), Base64.DEFAULT);
            Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            assertNotNull(bitmap);
            assertTrue(bitmap.getWidth() > 100 && bitmap.getWidth() <= 1280);
            assertTrue(bitmap.getHeight() > 100);
            int firstPixel = bitmap.getPixel(0, 0);
            boolean varied = false;
            for (int y = 0; y < bitmap.getHeight() && !varied; y += 8) {
                for (int x = 0; x < bitmap.getWidth(); x += 8) {
                    if (bitmap.getPixel(x, y) != firstPixel) { varied = true; break; }
                }
            }
            assertTrue("Capture must contain actual app pixels, not an empty software frame", varied);
            bitmap.recycle();
        }
    }
}
