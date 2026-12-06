package com.fcjy.fcboard;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Messenger;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.FrameLayout;
import com.getcapacitor.JSObject;
import java.util.Locale;

/** Only the search rectangle or the browser dialog receives touch input. */
public final class WebSandboxActivity extends Activity {
    final AppVisualControl visual = new AppVisualControl(this, () -> !isFinishing());
    private final java.util.concurrent.ExecutorService imageEncoder = java.util.concurrent.Executors.newSingleThreadExecutor();
    private Messenger board;
    private String token;
    private SearchBrowser search;
    private WebResourceDialog website;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final IBinder.DeathRecipient boardLost = () -> main.post(this::finish);
    private final Messenger request = new Messenger(new Handler(Looper.getMainLooper(), message -> {
        Bundle data = message.getData();
        String method = data.getString("method");
        String id = data.getString("id", "");
        try {
            if ("closeWindow".equals(method)) {
                finish();
            } else if ("drag".equals(method)) {
                if (website != null) website.finishDrag(SpeechMessage.read(data).getJSObject("position"));
            } else if ("capture".equals(method)) {
                capture(SpeechMessage.read(data), response(id));
            } else if ("inspect".equals(method)) {
                inspect(response(id));
            } else if ("touch".equals(method)) {
                visual.touch(SpeechMessage.read(data), response(id));
            } else if ("cancelTouch".equals(method)) {
                visual.cancel(SpeechMessage.read(data).optString("id"));
                reply("result", id, new JSObject(), null);
            } else if (search != null) {
                search.apply(method, SpeechMessage.read(data));
                reply("result", id, new JSObject(), null);
            } else if ("controls".equals(method) && website != null) {
                website.action(SpeechMessage.read(data), response(id));
            }
        } catch (Exception error) { reply("result", id, new JSObject(), error.getMessage()); }
        return true;
    }));

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        token = getIntent().getStringExtra("window");
        board = getIntent().getParcelableExtra("reply");
        if (token == null || board == null) { finish(); return; }
        try {
            board.getBinder().linkToDeath(boardLost, 0);
            JSObject config = new JSObject(getIntent().getStringExtra("config"));
            FrameLayout root = new FrameLayout(this);
            root.setBackgroundColor(Color.TRANSPARENT);
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE);
            getWindow().setGravity(Gravity.TOP | Gravity.LEFT);
            setContentView(root);
            if ("search".equals(getIntent().getStringExtra("kind"))) {
                getWindow().setLayout(1, 1);
                search = new SearchBrowser(this, root, config.getString("id"), value -> reply("search", "", value, null));
                String bounds = getIntent().getStringExtra("bounds");
                if (bounds != null) search.apply("layout", new JSObject(bounds));
                if ("navigate".equals(config.optString("action"))) search.apply("navigate", config);
            } else {
                String url = WebResourceDialog.checkedUrl(config.getString("url"));
                website = new WebResourceDialog(this, url, config.optString("language", Locale.getDefault().toLanguageTag()),
                    value -> reply("selection", "", value, null), config.optBoolean("teaching"), config.getString("browserKeyword"));
                website.dragToken(token);
                website.setOnDismissListener(dialog -> finish());
                website.show();
            }
            reply("ready", "", new JSObject(), null);
        } catch (Exception error) {
            reply("closed", "", new JSObject(), error.getMessage());
            finish();
        }
    }

    private AppVisualControl.Response response(String id) {
        return new AppVisualControl.Response() {
            public void resolve(JSObject value) { reply("result", id, value, null); }
            public void reject(String error) { reply("result", id, new JSObject(), error); }
        };
    }

    private void inspect(AppVisualControl.Response call) {
        AppVisualControl.Frame frame = visual.beginFrame();
        Rect area = frame.windowBounds();
        int limit = 1600;
        double scale = Math.min(1, (double)limit / Math.max(area.width(), area.height()));
        ClassroomPlugin.copyFrame(imageEncoder, frame.view(), frame.window(), area, limit,
            frame.info(Math.max(1, (int)(area.width() * scale)), Math.max(1, (int)(area.height() * scale))),
            pixels -> visual.publish(frame, pixels), call);
    }

    private void capture(JSObject args, AppVisualControl.Response call) {
        if (website == null || website.web == null || !website.isShowing()) {
            call.reject("The browser is not visible");
            return;
        }
        android.webkit.WebView view = website.web;
        JSObject region = args.getJSObject("region");
        double x = region == null ? 0 : region.optDouble("x", 0);
        double y = region == null ? 0 : region.optDouble("y", 0);
        double w = region == null ? 1 : region.optDouble("width", 1);
        double h = region == null ? 1 : region.optDouble("height", 1);
        if (!Double.isFinite(x + y + w + h) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
                x + w > 1.001 || y + h > 1.001 || view.getWidth() <= 0 || view.getHeight() <= 0) {
            call.reject("Invalid capture area");
            return;
        }
        int[] origin = new int[2];
        view.getLocationInWindow(origin);
        Rect area = new Rect(origin[0] + (int)(x * view.getWidth()), origin[1] + (int)(y * view.getHeight()),
            origin[0] + (int)((x + w) * view.getWidth()), origin[1] + (int)((y + h) * view.getHeight()));
        ClassroomPlugin.copyFrame(imageEncoder, view, website.getWindow(), area, 1280, new JSObject(), bitmap -> true, call);
    }

    @Override public boolean dispatchTouchEvent(android.view.MotionEvent event) {
        visual.physicalTouch(getWindow(), event);
        return super.dispatchTouchEvent(event);
    }

    private void reply(String kind, String id, JSObject value, String error) {
        if (board == null) return;
        Bundle data = new Bundle();
        data.putString("event", kind);
        data.putString("id", id);
        data.putString("window", token);
        if (error != null) data.putString("error", error);
        try {
            SpeechMessage.put(this, data, value);
            SpeechMessage.send(board, "ready".equals(kind) ? request : null, data);
        } catch (Exception errorSending) { finish(); }
    }

    @Override protected void onDestroy() {
        visual.pause();
        imageEncoder.shutdown();
        if (search != null) search.close();
        if (website != null) website.dismiss();
        if (board != null) {
            reply("closed", "", new JSObject(), null);
            board.getBinder().unlinkToDeath(boardLost, 0);
            board = null;
        }
        super.onDestroy();
    }
}
