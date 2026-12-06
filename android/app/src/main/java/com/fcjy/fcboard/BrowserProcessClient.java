package com.fcjy.fcboard;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

/** Coordinates the two browser windows and receives their state over Binder. */
final class BrowserProcessClient implements AutoCloseable {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Activity activity;
    private final WebView board;
    private final Consumer<JSObject> selected, searchState;
    private final Map<String, Window> windows = new HashMap<>();
    private String lostSearch = "";
    private JSObject searchBounds;
    private Window visualOwner;
    private final Map<String, Window> opening = new HashMap<>();

    private final class Window {
        final String kind, token = UUID.randomUUID().toString(), searchId;
        final PluginCall openCall;
        final Map<String, PluginCall> pending = new HashMap<>();
        final Runnable expired = () -> close("Browser process did not respond");
        final IBinder.DeathRecipient death = () -> main.post(() -> lost(this, "Browser process ended"));
        Messenger remote;
        BrowserDropTarget drop;
        boolean closed, reported;

        Window(String kind, PluginCall call) {
            this.kind = kind;
            openCall = call;
            searchId = call.getString("id", "");
        }

        void close(String reason) {
            if (closed) return;
            closed = true;
            windows.remove(kind, this);
            if (remote != null) {
                transmit(remote, "", "closeWindow", new JSObject());
                remote.getBinder().unlinkToDeath(death, 0);
            }
            if (drop != null) drop.close();
            if (reported) {
                opening.remove(token);
                main.removeCallbacks(expired);
            }
            if (!reported) openCall.reject(reason);
            for (PluginCall call : new ArrayList<>(pending.values())) call.reject(reason);
            pending.clear();
        }
    }

    BrowserProcessClient(Activity activity, WebView board, Consumer<JSObject> selected, Consumer<JSObject> searchState) {
        this.activity = activity;
        this.board = board;
        this.selected = selected;
        this.searchState = searchState;
    }

    private final Messenger receiver = new Messenger(new Handler(Looper.getMainLooper(), this::receive));

    private boolean receive(Message message) {
        Bundle data = message.getData();
        Window window = opening.get(data.getString("window"));
        if (window == null) return true;
        try {
            switch (data.getString("event", "")) {
                case "ready":
                    if (window.closed || message.replyTo == null) {
                        if (message.replyTo != null) transmit(message.replyTo, "", "closeWindow", new JSObject());
                        opening.remove(window.token);
                        break;
                    }
                    window.remote = message.replyTo;
                    window.remote.getBinder().linkToDeath(window.death, 0);
                    window.reported = true;
                    main.removeCallbacks(window.expired);
                    window.openCall.resolve();
                    break;
                case "selection":
                    if (!window.closed) selected.accept(SpeechMessage.read(data));
                    break;
                case "search":
                    if (!window.closed) searchState.accept(SpeechMessage.read(data));
                    break;
                case "result":
                    PluginCall call = window.pending.remove(data.getString("id"));
                    if (call != null) {
                        String error = data.getString("error");
                        if (error == null) call.resolve(SpeechMessage.read(data));
                        else call.reject(error);
                    }
                    break;
                case "closed":
                    lost(window, data.getString("error", "Browser closed"));
                    opening.remove(window.token);
                    break;
                default: break;
            }
        } catch (Exception error) {
            lost(window, error.getMessage());
        }
        return true;
    }

    void open(String kind, PluginCall call) {
        Window current = windows.get(kind);
        if (current != null) current.close("Browser replaced");
        Window window = new Window(kind, call);
        windows.put(kind, window);
        opening.put(window.token, window);
        try {
            Intent intent = new Intent(activity, WebSandboxActivity.class).putExtra("kind", kind)
                .putExtra("window", window.token).putExtra("config", call.getData().toString()).putExtra("reply", receiver);
            if ("search".equals(kind) && searchBounds != null) intent.putExtra("bounds", searchBounds.toString());
            if ("website".equals(kind)) {
                window.drop = new BrowserDropTarget(board, window.token, position -> {
                    if (window.remote != null) transmit(window.remote, "", "drag", new JSObject().put("position", position));
                });
            }
            activity.startActivity(intent);
            main.postDelayed(window.expired, 12000);
            main.postDelayed(() -> {
                if (window.closed && !window.reported) opening.remove(window.token);
            }, 15000);
        } catch (Exception error) {
            window.close(error.getMessage());
            opening.remove(window.token);
        }
    }

    private void lost(Window window, String reason) {
        if (!window.closed && "search".equals(window.kind)) {
            lostSearch = window.searchId;
            searchState.accept(new JSObject().put("id", window.searchId).put("loading", false)
                .put("back", false).put("forward", false).put("error", reason));
        }
        window.close(reason);
    }

    void search(PluginCall call) {
        String action = call.getString("action", "");
        if ("open".equals(action)) {
            lostSearch = "";
            searchBounds = null;
            open("search", call);
            return;
        }
        Window current = windows.get("search");
        if (current == null || !current.searchId.equals(call.getString("id", ""))) {
            if (current == null && !lostSearch.isEmpty() && lostSearch.equals(call.getString("id", ""))) {
                if ("navigate".equals(action)) {
                    lostSearch = "";
                    open("search", call);
                    return;
                }
                if ("close".equals(action)) lostSearch = "";
            }
            call.resolve();
            return;
        }
        if ("close".equals(action)) {
            current.close("Search closed");
            searchBounds = null;
            call.resolve();
            return;
        }
        JSObject input = call.getData();
        if ("layout".equals(action)) {
            int[] origin = new int[2];
            board.getLocationOnScreen(origin);
            double viewport = input.optDouble("viewportWidth", 0);
            if (!Double.isFinite(viewport) || viewport <= 0 || board.getWidth() <= 0) {
                call.resolve();
                return;
            }
            double scale = board.getWidth() / viewport;
            input = new JSObject().put("x", rounded(origin[0] + input.optDouble("x", 0) * scale))
                .put("y", rounded(origin[1] + input.optDouble("y", 0) * scale))
                .put("width", rounded(input.optDouble("width", 0) * scale))
                .put("height", rounded(input.optDouble("height", 0) * scale));
            searchBounds = input;
        } else if ("hide".equals(action)) {
            searchBounds = null;
        }
        invoke(current, action, input, call);
    }

    private static int rounded(double value) {
        return Double.isFinite(value) ? (int)Math.round(Math.max(-100000, Math.min(100000, value))) : 0;
    }

    boolean capture(PluginCall call) {
        Window window = windows.get("website");
        if (window == null) return false;
        invoke(window, "capture", call.getData(), call);
        return true;
    }

    boolean visual(String method, PluginCall call) {
        Window window;
        if ("inspect".equals(method)) {
            visualOwner = windows.get("website");
            if (visualOwner == null) visualOwner = windows.get("search");
        }
        window = visualOwner;
        if (window == null) return false;
        if (window.closed) {
            visualOwner = null;
            if ("touch".equals(method)) {
                call.reject("The browser changed. Inspect again before touching");
                return true;
            }
            return false;
        }
        invoke(window, method, call.getData(), call);
        return true;
    }

    void website(PluginCall call) {
        Window window = windows.get("website");
        if (window == null) call.reject("Open a teaching page first");
        else invoke(window, "controls", call.getData(), call);
    }

    private void invoke(Window window, String method, JSObject value, PluginCall call) {
        if (window.remote == null) {
            call.reject("Browser is opening");
            return;
        }
        String id = UUID.randomUUID().toString();
        window.pending.put(id, call);
        if (!transmit(window.remote, id, method, value)) {
            window.pending.remove(id);
            call.reject("Browser process unavailable");
        }
    }

    private boolean transmit(Messenger receiver, String id, String method, JSObject value) {
        Bundle data = new Bundle();
        data.putString("id", id);
        data.putString("method", method);
        try {
            SpeechMessage.put(activity, data, value);
            SpeechMessage.send(receiver, null, data);
            return true;
        } catch (Exception error) { return false; }
    }

    @Override public void close() {
        for (Window window : new ArrayList<>(windows.values())) window.close("Board closed");
    }
}
