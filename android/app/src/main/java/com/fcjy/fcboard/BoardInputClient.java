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
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.function.IntConsumer;

/** The UI reads snapshots. Binding, Binder calls and all device work are outside the UI thread. */
final class BoardInputClient {
    private static final int MAX_PENDING = 12;
    private static final long DEADLINE_MS = 1200;
    private static final int[] EMPTY = new int[0];

    private final Context context;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ThreadPoolExecutor ipc = new ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS,
        new ArrayBlockingQueue<>(MAX_PENDING * 2), task -> new Thread(task, "board-input-ipc"));
    private final Set<Long> pending = new HashSet<>();
    private final Set<Long> captured = new HashSet<>();
    private IBoardInput remote;
    private boolean started, foreground, shortcuts, healthy;
    private int generation, lockRevision;
    private int[] routes = EMPTY, locked = EMPTY;
    private long sequence;
    private Consumer<String> actions;
    private Consumer<int[]> locks;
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
        int revision = lockRevision;
        trySend(service, target -> {
            if (reset) target.setHostState(false, false);
            target.setListener(callback(ticket));
            int[] snapshot = target.lockedDevices();
            ui.post(() -> {
                if (!reset && ticket == generation && revision == lockRevision) applyLocks(snapshot);
            });
        });
        sendState();
    }
    void start() {
        if (started) return;
        started = true;
        bind(false);
    }
    private void bind(boolean replace) {
        ipc.execute(() -> {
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
    void setInkListeners(Consumer<String> actions, Consumer<int[]> locks, IntConsumer removed) {
        this.actions = actions;
        this.locks = locks;
        this.removed = removed;
        if (locks != null) locks.accept(locked);
    }
    void setPenListener(Consumer<JSObject> listener) {
        pen = listener;
        if (pen != null) pen.accept(penState);
    }
    JSObject penSnapshot() { return penState; }
    void setForeground(boolean value) {
        if (foreground == value) return;
        foreground = value;
        if (!value) {
            pending.clear();
            captured.clear();
            applyLocks(EMPTY);
        }
        sendState();
    }
    void setShortcuts(boolean value) {
        if (shortcuts == value) return;
        shortcuts = value;
        sendState();
    }
    private void sendState() {
        boolean active = foreground, enabled = shortcuts;
        trySend(remote, target -> target.setHostState(active, enabled));
    }

    private interface RemoteCall { void send(IBoardInput target) throws RemoteException; }
    private boolean trySend(IBoardInput target, RemoteCall call) {
        if (target == null) return false;
        try {
            ipc.execute(() -> {
                try { call.send(target); }
                catch (RemoteException failure) {
                    ui.post(() -> { if (target == remote) disconnected(); });
                }
            });
            return true;
        } catch (RejectedExecutionException activity) {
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
        applyLocks(EMPTY);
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
            @Override public void onLocksChanged(int[] devices) { post(() -> applyLocks(devices)); }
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
    private void applyLocks(int[] next) {
        lockRevision++;
        locked = foreground ? next : EMPTY;
        if (locks != null) locks.accept(locked);
        ui.removeCallbacks(checkLockedService);
        if (locked.length != 0) ui.postDelayed(checkLockedService, DEADLINE_MS);
    }
    private final Runnable checkLockedService = new Runnable() {
        @Override public void run() {
            if (locked.length == 0 || !healthy) return;
            long seq = ++sequence;
            if (trySend(remote, target -> target.ping(seq))) {
                expectAck(seq);
                ui.postDelayed(this, DEADLINE_MS);
            } else {
                applyLocks(EMPTY);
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
                applyLocks(EMPTY);
                subscribe(remote, true);
            }
        }, DEADLINE_MS);
    }

    /** Only consumes routes explicitly published by the adapter, preserving ordinary keyboards. */
    boolean dispatchKey(KeyEvent event) {
        int device = event.getDeviceId(), code = event.getKeyCode();
        long identity = ((long) device << 32) | (code & 0xffffffffL);
        if (event.getAction() == KeyEvent.ACTION_UP) return captured.remove(identity);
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
