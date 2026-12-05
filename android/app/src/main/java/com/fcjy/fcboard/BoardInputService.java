package com.fcjy.fcboard;

import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.input.InputManager;
import android.hardware.usb.UsbManager;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.SystemClock;
import android.os.RemoteException;
import android.view.InputDevice;
import android.view.KeyEvent;

import androidx.core.content.ContextCompat;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** The device worker owns protocol state and the physical sideboard lock in the board process. */
public final class BoardInputService extends Service implements InputManager.InputDeviceListener {
    private static final int GENERIC = 0;
    static final int CHORD = KeyEvent.META_CTRL_ON | KeyEvent.META_ALT_ON | KeyEvent.META_META_ON;
    private static volatile boolean hostForeground;
    static boolean isHostForeground() { return hostForeground; }

    private static final class Route {
        final int device, key, scan, modifiers;
        final String action;
        final boolean bsd;
        final int[] peers;
        Route(int device, int key, int scan, int modifiers, String action, boolean bsd, int[] peers) {
            this.device = device;
            this.key = key;
            this.scan = scan;
            this.modifiers = modifiers;
            this.action = action;
            this.bsd = bsd;
            this.peers = peers;
        }
        boolean matches(int device, int key, int scan, int modifiers) {
            return this.device == device && this.key == key &&
                (this.scan == 0 || this.scan == scan) && (modifiers & this.modifiers) == this.modifiers;
        }
    }

    private final NativeBoardKeys keys = new NativeBoardKeys();
    private final Map<Integer, InputDevice> devices = new HashMap<>();
    private final List<Route> routes = new ArrayList<>();
    private final Set<Integer> locked = new HashSet<>();
    private volatile int[] lockSnapshot = new int[0];
    private volatile Handler worker;
    private HandlerThread thread;
    private InputManager input;
    private IBoardInputListener client;
    private boolean shortcuts;
    private boolean discovered;
    private BoardEvdev evdev;
    private final BroadcastReceiver attached = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            post(() -> { discovered = false; discoverPen(); });
        }
    };
    private final java.util.function.Consumer<com.getcapacitor.JSObject> pen = event ->
        post(() -> {
            String kind = event.optString("kind");
            if ("state".equals(kind)) {
                send(callback -> callback.onPenState(event.optBoolean("connected"),
                    event.optInt("battery", -1), event.optString("error")));
            } else {
                send(callback -> callback.onPenAction(kind));
            }
        });
    private interface Notify { void send(IBoardInputListener listener) throws RemoteException; }

    private void send(Notify event) {
        if (client == null) return;
        try {
            event.send(client);
        } catch (RemoteException disconnected) {
            client = null;
            reset();
        }
    }
    private void post(Runnable run) {
        Handler handler = worker;
        if (handler != null) handler.post(run);
    }

    private final IBoardInput.Stub binder = new IBoardInput.Stub() {
        @Override public void setListener(IBoardInputListener listener) {
            post(() -> {
                client = listener;
                publishRoutes();
                send(callback -> callback.onLocksChanged(lockSnapshot));
                pen.accept(SkizzePenService.snapshot());
            });
        }
        @Override public void setHostState(boolean foreground, boolean enabled) {
            post(() -> {
                hostForeground = foreground;
                shortcuts = foreground && enabled;
                if (foreground) discoverPen();
                else {
                    discovered = false;
                    reset();
                }
                publishRoutes();
            });
        }
        @Override public int[] lockedDevices() { return lockSnapshot; }
        @Override public void keyDown(long sequence, int device, int key, int scan, int modifiers, long time) {
            post(() -> {
                try {
                    if (!hostForeground || SystemClock.uptimeMillis() - time > 1200) return;
                    for (Route route : routes) {
                        if (!route.matches(device, key, scan, modifiers)) continue;
                        InputDevice physical = devices.get(device);
                        if (physical == null || evdev == null || !evdev.owns(physical, key, route.bsd)) {
                            dispatch(route, time);
                        }
                        break;
                    }
                } finally {
                    send(callback -> callback.onAcknowledged(sequence));
                }
            });
        }
        @Override public void ping(long sequence) {
            post(() -> send(callback -> callback.onAcknowledged(sequence)));
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        thread = new HandlerThread("board-input");
        thread.start();
        worker = new Handler(thread.getLooper());
        SkizzePenService.listen(pen);
        ContextCompat.registerReceiver(this, attached, new IntentFilter(UsbManager.ACTION_USB_DEVICE_ATTACHED),
            ContextCompat.RECEIVER_NOT_EXPORTED);
        post(() -> {
            input = getSystemService(InputManager.class);
            if (input != null) input.registerInputDeviceListener(this, worker);
            refresh();
            evdev = BoardEvdev.open((name, vendor, product, key, scan, modifiers, time) ->
                post(() -> fromLinux(name, vendor, product, key, scan, modifiers, time)),
                () -> post(this::refresh));
        });
    }
    @Override public IBinder onBind(Intent intent) { return binder; }

    private void discoverPen() {
        if (!hostForeground || discovered) return;
        discovered = true;
        try {
            if (SkizzeUsb.available(this)) {
                ContextCompat.startForegroundService(this, new Intent(this, SkizzePenService.class));
            }
        } catch (RuntimeException failure) {
            SkizzePenService.failure(failure.toString());
        }
    }
    private void reset() {
        keys.reset();
        if (!locked.isEmpty()) {
            locked.clear();
            publishLocks();
        }
    }
    private void publishLocks() {
        lockSnapshot = locked.stream().mapToInt(Integer::intValue).sorted().toArray();
        send(callback -> callback.onLocksChanged(lockSnapshot));
        publishRoutes();
    }

    private boolean pointer(InputDevice device) {
        return device.supportsSource(InputDevice.SOURCE_TOUCHSCREEN) ||
            device.supportsSource(InputDevice.SOURCE_STYLUS) || device.supportsSource(InputDevice.SOURCE_MOUSE) ||
            evdev != null && evdev.pointer(device);
    }
    private static boolean thirdBoard(InputDevice device) {
        return (device.getProductId() == 0xba50 || device.getProductId() == 0xba51) &&
            device.getVendorId() == 0x0483 &&
            "InfraredMultiTouch-61 Touch Device,94-50P".equals(NativeBoardKeys.pointerFamily(device.getName()));
    }
    private int[] peers(InputDevice source, boolean bsd) {
        return devices.values().stream().filter(this::pointer).filter(device ->
            bsd ? thirdBoard(device) : NativeBoardKeys.pointerPeer(source.getName(), source.getVendorId(),
                source.getProductId(), device.getName(), device.getVendorId(), device.getProductId()))
            .mapToInt(InputDevice::getId).sorted().toArray();
    }
    private void refresh() {
        devices.clear();
        if (input != null) {
            for (int id : input.getInputDeviceIds()) {
                InputDevice device = input.getInputDevice(id);
                if (device != null && !device.isVirtual()) devices.put(id, device);
            }
        }
        routes.clear();
        boolean hasThirdBoard = devices.values().stream().anyMatch(BoardInputService::thirdBoard);
        for (InputDevice device : devices.values()) {
            String name = device.getName();
            int vendor = device.getVendorId(), product = device.getProductId();
            boolean bsd = NativeBoardKeys.bsd(name, vendor, product) || hasThirdBoard && "qwerty".equals(name);
            boolean merged = device.supportsSource(InputDevice.SOURCE_TOUCHSCREEN);
            boolean hid = NativeBoardKeys.hidPanel(name, vendor, product);
            if (bsd || merged) {
                int[] pointers = peers(device, true);
                for (int key = 400; key <= 414; key++) {
                    int scan = NativeBoardKeys.mergedPanelScan(key);
                    if (!bsd && scan == 0) continue;
                    String action = NativeBoardKeys.vendorAction(key);
                    routes.add(new Route(device.getId(), key, bsd ? 0 : scan, GENERIC, action, true, pointers));
                }
            }
            if (!hid) continue;
            int[] pointers = peers(device, false);
            routes.add(new Route(device.getId(), KeyEvent.KEYCODE_PAGE_UP, 0, GENERIC, "previous", false, pointers));
            routes.add(new Route(device.getId(), KeyEvent.KEYCODE_PAGE_DOWN, 0, GENERIC, "next", false, pointers));
            for (int key = KeyEvent.KEYCODE_0; key <= KeyEvent.KEYCODE_Z; key++) {
                String action = NativeBoardKeys.compact(name) ? NativeBoardKeys.compactChordAction(key) : NativeBoardKeys.chordAction(key);
                if (action != null) routes.add(new Route(device.getId(), key, 0, CHORD, action, false, pointers));
            }
        }
        Set<Integer> knownPeers = new HashSet<>();
        for (Route route : routes) {
            for (int peer : route.peers) knownPeers.add(peer);
        }
        if (locked.retainAll(knownPeers)) publishLocks();
        else publishRoutes();
    }
    private boolean available(Route route) {
        return hostForeground && (shortcuts || isLock(route.action) && hasLock(route.peers));
    }
    private boolean hasLock(int[] peers) {
        for (int peer : peers) if (locked.contains(peer)) return true;
        return false;
    }
    private static boolean isLock(String action) {
        return "lock".equals(action) || "unlock".equals(action) || "toggleLock".equals(action);
    }
    private void publishRoutes() {
        int[] list = routes.stream().filter(this::available)
            .flatMapToInt(route -> Arrays.stream(new int[]{route.device, route.key, route.scan, route.modifiers})).toArray();
        send(callback -> callback.onKeyRoutes(list));
    }
    private void fromLinux(String name, int vendor, int product, int key, int scan, int meta, long time) {
        if (!hostForeground) return;
        boolean bsd = NativeBoardKeys.bsd(name, vendor, product) || "qwerty".equals(name);
        for (Route route : routes) {
            InputDevice device = devices.get(route.device);
            if (device == null || route.bsd != bsd || !route.matches(route.device, key, scan, meta)) continue;
            if (device.getName().equals(name) && device.getVendorId() == vendor && device.getProductId() == product) {
                dispatch(route, time);
                break;
            }
        }
    }
    private void dispatch(Route route, long time) {
        if (!available(route)) return;
        boolean lock = isLock(route.action);
        if (!keys.accept(lock ? "panelLock" : route.action, route.bsd, time)) return;
        if (!lock) {
            send(callback -> callback.onAction(route.action));
            return;
        }
        boolean next = "lock".equals(route.action) || "toggleLock".equals(route.action) && !hasLock(route.peers);
        for (int peer : route.peers) {
            if (next) locked.add(peer);
            else locked.remove(peer);
        }
        publishLocks();
    }

    @Override public void onInputDeviceAdded(int id) { refresh(); }
    @Override public void onInputDeviceChanged(int id) { refresh(); }
    @Override public void onInputDeviceRemoved(int id) {
        send(callback -> callback.onDeviceRemoved(id));
        if (locked.remove(id)) publishLocks();
        refresh();
    }
    @Override public void onDestroy() {
        hostForeground = false;
        SkizzePenService.unlisten(pen);
        unregisterReceiver(attached);
        post(() -> {
            if (evdev != null) evdev.close();
            if (input != null) input.unregisterInputDeviceListener(this);
            client = null;
            reset();
        });
        worker = null;
        thread.quitSafely();
        super.onDestroy();
    }
}
