package com.fcjy.fcboard;

import static org.junit.Assert.*;

import android.os.SystemClock;
import android.view.MotionEvent;
import android.view.Window;
import android.widget.FrameLayout;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class AppVisualControlTest {
    private static final class Reply extends PluginCall {
        private final CountDownLatch done = new CountDownLatch(1);
        JSObject result;
        String error;

        Reply(String method, JSObject input) {
            super(null, "FcboardClassroom", method, method, input);
        }

        @Override public void resolve(JSObject data) {
            result = data;
            done.countDown();
        }

        @Override public void reject(String message, String code, Exception exception, JSObject data) {
            error = message;
            done.countDown();
        }

        void await() throws InterruptedException {
            assertTrue("Native visual command did not return", done.await(10, TimeUnit.SECONDS));
        }
    }

    @Test public void dispatchesSameFrameCoordinatesAndMultitouchThroughTheFocusedDialog() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            Reply inspected = null;
            for (int i = 0; i < 60; i++) {
                Reply candidate = new Reply("inspectAppScreen", new JSObject());
                scenario.onActivity(activity -> plugin(activity).inspectAppScreen(candidate));
                candidate.await();
                if (candidate.result != null) {
                    inspected = candidate;
                    break;
                }
                Thread.sleep(250);
            }
            if (inspected == null) {
                scenario.onActivity(activity -> {
                    android.view.View decor = activity.getWindow().getDecorView();
                    fail("Whiteboard unavailable: foreground=" + MainActivity.isForeground()
                        + " ready=" + activity.isBoardUsable() + " focus=" + decor.hasWindowFocus()
                        + " shown=" + decor.isShown() + " flags=" + activity.getWindow().getAttributes().flags);
                });
            }
            assertEquals("whiteboard", inspected.result.getString("window"));

            List<Integer> actions = new ArrayList<>();
            List<Float> firstDown = new ArrayList<>();
            CountDownLatch focused = new CountDownLatch(1);
            AtomicReference<FrameLayout> target = new AtomicReference<>();
            scenario.onActivity(activity -> {
                VisualDialog dialog = new VisualDialog(activity);
                dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
                FrameLayout panel = new FrameLayout(activity);
                target.set(panel);
                panel.setBackgroundColor(0xff186489);
                panel.setOnTouchListener((view, event) -> {
                    actions.add(event.getActionMasked());
                    if (event.getActionMasked() == MotionEvent.ACTION_DOWN && firstDown.isEmpty()) {
                        firstDown.add(event.getX() / view.getWidth());
                        firstDown.add(event.getY() / view.getHeight());
                    }
                    return true;
                });
                panel.getViewTreeObserver().addOnWindowFocusChangeListener(hasFocus -> {
                    if (hasFocus) focused.countDown();
                });
                dialog.setContentView(panel);
                dialog.show();
                dialog.getWindow().setLayout(360, 260);
            });
            assertTrue("App dialog must gain window focus", focused.await(10, TimeUnit.SECONDS));

            String boardFrame = inspected.result.getString("frameId");
            Reply staleBoard = new Reply("touchAppScreen", gesture(boardFrame));
            scenario.onActivity(activity -> plugin(activity).touchAppScreen(staleBoard));
            staleBoard.await();
            assertNotNull("A frame cannot target another foreground window", staleBoard.error);

            Reply visible = new Reply("inspectAppScreen", new JSObject());
            long inspection = SystemClock.uptimeMillis();
            scenario.onActivity(activity -> plugin(activity).inspectAppScreen(visible));
            visible.await();
            android.util.Log.i("FcboardVisualTest", "captureMs=" + (SystemClock.uptimeMillis() - inspection));
            assertNull(visible.error);
            assertEquals("dialog", visible.result.getString("window"));
            assertTrue(visible.result.getInteger("width") > 0);
            assertTrue(visible.result.getString("image").startsWith("data:image/jpeg;base64,"));

            String dialogFrame = visible.result.getString("frameId");
            Reply pinch = new Reply("touchAppScreen", gesture(dialogFrame));
            long gestureStart = SystemClock.uptimeMillis();
            scenario.onActivity(activity -> plugin(activity).touchAppScreen(pinch));
            pinch.await();
            android.util.Log.i("FcboardVisualTest", "pinchMs=" + (SystemClock.uptimeMillis() - gestureStart));
            assertNull(pinch.error);
            assertEquals("delivered", pinch.result.getString("status"));
            assertTrue(pinch.result.getInteger("dispatched") >= 5);
            assertEquals(Arrays.asList(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN),
                actions.subList(0, 2));
            assertTrue(actions.contains(MotionEvent.ACTION_MOVE));
            assertEquals(Arrays.asList(MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_UP),
                actions.subList(actions.size() - 2, actions.size()));
            assertEquals(.25f, firstDown.get(0), .06f);
            assertEquals(.5f, firstDown.get(1), .06f);

            Reply replay = new Reply("touchAppScreen", gesture(dialogFrame));
            scenario.onActivity(activity -> plugin(activity).touchAppScreen(replay));
            replay.await();
            assertNotNull("Each visual frame authorizes one gesture", replay.error);

            Reply beforeChange = new Reply("inspectAppScreen", new JSObject());
            scenario.onActivity(activity -> plugin(activity).inspectAppScreen(beforeChange));
            beforeChange.await();
            assertNull(beforeChange.error);
            CountDownLatch changed = new CountDownLatch(1);
            scenario.onActivity(activity -> {
                FrameLayout panel = target.get();
                panel.getViewTreeObserver().addOnDrawListener(() -> panel.postOnAnimation(changed::countDown));
                panel.setBackgroundColor(0xffed3820);
            });
            assertTrue("The new pixels must be rendered", changed.await(5, TimeUnit.SECONDS));
            int priorActions = actions.size();
            Reply invalid = new Reply("touchAppScreen", gesture(beforeChange.result.getString("frameId")));
            scenario.onActivity(activity -> plugin(activity).touchAppScreen(invalid));
            invalid.await();
            assertNotNull("The coordinate still exists but its visible target changed", invalid.error);
            assertEquals(priorActions, actions.size());
        }
    }

    private static JSObject gesture(String frameId) {
        return new JSObject()
            .put("frameId", frameId).put("id", "instrumented-gesture").put("durationMs", 96)
            .put("paths", new JSArray()
                .put(new JSONArray().put(new JSONArray().put(250).put(500)).put(new JSONArray().put(375).put(500)))
                .put(new JSONArray().put(new JSONArray().put(750).put(500)).put(new JSONArray().put(625).put(500))));
    }

    private static ClassroomPlugin plugin(MainActivity activity) {
        return (ClassroomPlugin) activity.getBridge().getPlugin("FcboardClassroom").getInstance();
    }
}
