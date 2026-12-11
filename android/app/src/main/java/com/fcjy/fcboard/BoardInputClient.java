package com.fcjy.fcboard;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.RemoteException;
import android.view.KeyEvent;

import com.getcapacitor.JSObject;

import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import java.util.function.IntConsumer;

/** Local calls enqueue device work on BoardInputService's worker. The UI uses published snapshots. */
final class BoardInputClient {
    private static final int MAX_PENDING = 12;
    private static final long DEADLINE_MS = 1200;
    private static final int[] EMPTY = new int[0];

    private final Context context;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ThreadPoolExecutor bindings = new ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS,
        new ArrayBlockingQueue<>(MAX_PENDING * 2), task -> new Thread(task, "board-input-binding"));
    private final Set<Long> pending = new HashSet<>();
    private final Set<Long> captured = new HashSet<>();
    private IBoardInput remote;
    private boolean started, visible, foreground, shortcuts, healthy, panelLocked;
    private int generation;
    private int[] routes = EMPTY, locked = EMPTY;
    private long sequence;
    private Consumer<String> actions;
    private BiConsumer<Boolean, int[]> locks;
    private IntConsumer removed;
    private Consumer<JSObject> pen;
    private JSObject penState = penStatus(false, -1, "");

    BoardInputClient(Context context) { this.context = context.getApplicationContext(); }

    private final ServiceConnection connection = new ServiceConnection() {
        @Override public void onServiceConnected(ComponentName name, IBinder binder) {
            IBoardInput service = IBoardInput.Stub.asInterface(binder);
            remote = service;
            subscribe(service, false);
        }
        @Override public void onServiceDisconnected(ComponentName name) { disconnected(); }
        @Override public void onBindingDied(ComponentName name) { reconnect(); }
        @Override public void onNullBinding(ComponentName name) { reconnect(); }
    };

    private void subscribe(IBoardInput service, boolean reset) {
        int ticket = ++generation;
        boolean shown = visible;
        trySend(service, target -> {
            // Retire stale shortcuts without remapping the visible firmware touch surface.
            if (reset) target.setHostState(shown, false, false);
            target.setListener(callback(ticket));
        });
        sendState();
    }
    private void bind(boolean replace) {
        bindings.execute(() -> {
            if (replace) {
                try { context.unbindService(connection); }
                catch (IllegalArgumentException alreadyUnbound) { /* Binding was lost. */ }
            }
            try {
                if (!context.bindService(new Intent(context, BoardInputService.class), connection, Context.BIND_AUTO_CREATE)) {
                    ui.post(this::disconnected);
                }
            } catch (RuntimeException unavailable) {
                ui.post(this::disconnected);
            }
        });
    }
    private void reconnect() {
        disconnected();
        ui.postDelayed(() -> bind(true), 500);
    }
    void setInkListeners(Consumer<String> actions, BiConsumer<Boolean, int[]> locks, IntConsumer removed) {
        this.actions = actions;
        this.locks = locks;
        this.removed = removed;
        if (locks != null) locks.accept(panelLocked, locked);
    }
    void setPenListener(Consumer<JSObject> listener) {
        pen = listener;
        if (pen != null) pen.accept(penState);
    }
    JSObject penSnapshot() { return penState; }
    void setVisible(boolean value) {
        if (visible == value) return;
        visible = value;
        if (visible && !started) {
            // Firmware touch mapping follows the Activity even before ink or WebView is ready.
            started = true;
            bind(false);
        }
        if (!visible) applyLocks(false, EMPTY);
        sendState();
    }
    void setForeground(boolean value) {
        if (foreground == value) return;
        foreground = value;
        if (!value) {
            pending.clear();
            captured.clear();
            applyLocks(panelLocked && locked.length == 0, EMPTY);
        }
        sendState();
    }
    void setShortcuts(boolean value) {
        if (shortcuts == value) return;
        shortcuts = value;
        sendState();
    }
    void recheckTouchMapping() {
        if (visible && foreground) trySend(remote, IBoardInput::recheckTouchMapping);
    }
    private void sendState() {
        boolean shown = visible, active = foreground, enabled = shortcuts;
        trySend(remote, target -> target.setHostState(shown, active, enabled));
    }

    private interface DeviceCall { void send(IBoardInput target) throws RemoteException; }
    private boolean trySend(IBoardInput target, DeviceCall call) {
        if (target == null) return false;
        try {
            call.send(target);
            return true;
        } catch (RemoteException failure) {
            if (target == remote) disconnected();
            return false;
        }
    }
    private void disconnected() {
        generation++;
        remote = null;
        pending.clear();
        captured.clear();
        routes = EMPTY;
        healthy = false;
        applyLocks(false, EMPTY);
        publishPen(penStatus(false, -1, ""));
    }

    private IBoardInputListener callback(int ticket) {
        return new IBoardInputListener.Stub() {
            private void post(Runnable event) { ui.post(() -> { if (ticket == generation) event.run(); }); }
            @Override public void onAction(String action) {
                post(() -> { if (foreground && healthy && actions != null) actions.accept(action); });
            }
            @Override public void onKeyRoutes(int[] next) {
                post(() -> { routes = next; healthy = true; });
            }
            @Override public void onLocksChanged(boolean locked, int[] devices) { post(() -> applyLocks(locked, devices)); }
            @Override public void onDeviceRemoved(int id) {
                post(() -> { if (removed != null) removed.accept(id); });
            }
            @Override public void onAcknowledged(long seq) { post(() -> pending.remove(seq)); }
            @Override public void onPenState(boolean connected, int battery, String error) {
                post(() -> publishPen(penStatus(connected, battery, error)));
            }
            @Override public void onPenAction(String action) {
                post(() -> {
                    if (foreground && pen != null) pen.accept(new JSObject().put("kind", action));
                });
            }
        };
    }
    private void applyLocks(boolean state, int[] next) {
        panelLocked = visible && state;
        locked = foreground ? next : EMPTY;
        if (locks != null) locks.accept(panelLocked, locked);
        ui.removeCallbacks(checkLockedService);
        if (panelLocked) ui.postDelayed(checkLockedService, DEADLINE_MS);
    }
    private final Runnable checkLockedService = new Runnable() {
        @Override public void run() {
            if (!panelLocked || !healthy) return;
            long seq = ++sequence;
            if (trySend(remote, target -> target.ping(seq))) {
                expectAck(seq);
                ui.postDelayed(this, DEADLINE_MS);
            } else {
                applyLocks(false, EMPTY);
            }
        }
    };
    private void expectAck(long seq) {
        pending.add(seq);
        ui.postDelayed(() -> {
            if (pending.remove(seq)) {
                routes = EMPTY;
                healthy = false;
                pending.clear();
                applyLocks(false, EMPTY);
                subscribe(remote, true);
            }
        }, DEADLINE_MS);
    }

    /** Only consumes routes explicitly published by the adapter, preserving ordinary keyboards. */
    boolean dispatchKey(KeyEvent event) {
        int device = event.getDeviceId(), code = event.getKeyCode();
        long identity = ((long) device << 32) | (code & 0xffffffffL);
        String xbh = NativeBoardKeys.xbhAction(code);
        if (event.getAction() == KeyEvent.ACTION_UP) {
            boolean owned = captured.remove(identity);
            if (owned && xbh != null && code != 1019 && foreground && shortcuts && actions != null && !event.isCanceled()) {
                actions.accept(xbh);
            }
            return owned;
        }
        if (xbh != null && event.getAction() == KeyEvent.ACTION_DOWN && foreground && shortcuts && actions != null) {
            if (event.getRepeatCount() == 0 && captured.add(identity) && code == 1019) actions.accept(xbh);
            return captured.contains(identity);
        }
        if (event.getAction() != KeyEvent.ACTION_DOWN || !foreground || !healthy) return false;
        if (event.getRepeatCount() != 0) return captured.contains(identity);
        if (pending.size() >= MAX_PENDING) return false;
        int meta = KeyEvent.normalizeMetaState(event.getMetaState()), scan = event.getScanCode();
        for (int i = 0; i + 3 < routes.length; i += 4) {
            if (device != routes[i] || code != routes[i + 1] ||
                (routes[i + 2] != 0 && scan != routes[i + 2]) ||
                (meta & routes[i + 3]) != routes[i + 3]) continue;
            long seq = ++sequence, time = event.getEventTime();
            if (!trySend(remote, target -> target.keyDown(seq, device, code, scan, meta, time))) return false;
            captured.add(identity);
            expectAck(seq);
            return true;
        }
        return false;
    }
    private void publishPen(JSObject status) {
        penState = status;
        if (pen != null) pen.accept(status);
    }
    private static JSObject penStatus(boolean connected, int battery, String error) {
        JSObject status = new JSObject().put("kind", "state").put("connected", connected).put("error", error);
        if (battery >= 0) status.put("battery", battery);
        return status;
    }
}
