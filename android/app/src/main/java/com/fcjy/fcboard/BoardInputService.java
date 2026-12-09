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
    private boolean firmwareLocked;
    private volatile Handler worker;
    private HandlerThread thread;
    private InputManager input;
    private IBoardInputListener client;
    private boolean shortcuts;
    private boolean discovered;
    private BoardEvdev evdev;
    private NativeBoardMode boardMode;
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
            reset(true);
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
                sendLocks();
                pen.accept(SkizzePenService.snapshot());
            });
        }
        @Override public void setHostState(boolean visible, boolean foreground, boolean enabled) {
            post(() -> {
                hostForeground = foreground;
                boardMode.foreground(visible);
                shortcuts = foreground && enabled;
                if (foreground) discoverPen();
                else {
                    discovered = false;
                    reset(!visible);
                }
                if (foreground) sendLocks();
                publishRoutes();
            });
        }
        @Override public void recheckTouchMapping() {
            post(() -> { if (hostForeground) boardMode.recheckTouchMapping(); });
        }
        @Override public void keyDown(long sequence, int device, int key, int scan, int modifiers, long time) {
            post(() -> {
                try {
                    if (!hostForeground || SystemClock.uptimeMillis() - time > 1200) return;
                    for (Route route : routes) {
                        if (!route.matches(device, key, scan, modifiers)) continue;
                        InputDevice physical = devices.get(device);
                        if (physical == null || evdev == null || !evdev.owns(physical, key, route.bsd) ||
                                devices.values().stream().anyMatch(peer -> peer.getId() != device &&
                                    peer.getVendorId() == physical.getVendorId() && peer.getProductId() == physical.getProductId() &&
                                    peer.getName().equals(physical.getName()))) {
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
        boardMode = new NativeBoardMode(getApplicationContext());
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
    private void reset(boolean clearFirmwareLock) {
        keys.reset();
        boolean changed = !locked.isEmpty() || clearFirmwareLock && firmwareLocked;
        if (clearFirmwareLock) firmwareLocked = false;
        if (changed) {
            locked.clear();
            sendLocks();
        }
    }
    private void sendLocks() {
        int[] pointers = locked.stream().mapToInt(Integer::intValue).sorted().toArray();
        send(callback -> callback.onLocksChanged(firmwareLocked || pointers.length != 0, pointers));
    }

    private boolean pointer(InputDevice device) {
        return device.supportsSource(InputDevice.SOURCE_TOUCHSCREEN) ||
            device.supportsSource(InputDevice.SOURCE_STYLUS) || device.supportsSource(InputDevice.SOURCE_MOUSE) ||
            evdev != null && evdev.pointer(device);
    }
    private int[] peers(InputDevice source) {
        List<InputDevice> group = new ArrayList<>();
        for (InputDevice device : devices.values()) {
            if (pointer(device) &&
                (device.getId() == source.getId() || NativeBoardKeys.pointerPeer(source.getName(), source.getVendorId(),
                    source.getProductId(), device.getName(), device.getVendorId(), device.getProductId()))) {
                group.add(device);
            }
        }
        long direct = group.stream().filter(device -> device.supportsSource(InputDevice.SOURCE_TOUCHSCREEN)).count();
        if (direct == 0) return new int[0];
        if (direct > 1) {
            return source.supportsSource(InputDevice.SOURCE_TOUCHSCREEN)
                ? new int[]{source.getId()} : new int[0];
        }
        return group.stream().mapToInt(InputDevice::getId).sorted().toArray();
    }
    private NativeBoardKeys.HidLayout layout(InputDevice device) {
        String name = device.getName();
        int vendor = device.getVendorId(), product = device.getProductId();
        NativeBoardKeys.HidLayout layout = NativeBoardKeys.hidLayout(name, vendor, product);
        // InputReader can combine touch and keys under the unsuffixed name.
        if (layout == null && device.supportsSource(InputDevice.SOURCE_TOUCHSCREEN) &&
                device.supportsSource(InputDevice.SOURCE_KEYBOARD)) {
            layout = NativeBoardKeys.hidLayout(name + " Keyboard", vendor, product);
        }
        return layout;
    }

    private int[] sideboardPeers() {
        int[] companion = new int[0], alternate = new int[0];
        boolean multipleAlternate = false;
        for (InputDevice device : devices.values()) {
            NativeBoardKeys.HidLayout layout = layout(device);
            if (!device.supportsSource(InputDevice.SOURCE_KEYBOARD) ||
                    layout == null || layout == NativeBoardKeys.HidLayout.COMPACT) continue;
            int[] group = peers(device);
            if (group.length == 0) continue;
            // The UART keys are mirrored by the 94-50P. Pair them to that
            // group's USB pointers before considering a unique alternate.
            if (layout == NativeBoardKeys.HidLayout.BSD_COMPANION) {
                if (companion.length != 0 && !Arrays.equals(companion, group)) return new int[0];
                companion = group;
            } else {
                multipleAlternate |= alternate.length != 0 && !Arrays.equals(alternate, group);
                alternate = group;
            }
        }
        return companion.length != 0 ? companion : multipleAlternate ? new int[0] : alternate;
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
        int[] sideboard = sideboardPeers();
        for (InputDevice device : devices.values()) {
            String name = device.getName();
            int vendor = device.getVendorId(), product = device.getProductId();
            NativeBoardKeys.HidLayout layout = layout(device);
            boolean bsd = NativeBoardKeys.bsd(name, vendor, product);
            boolean alias = sideboard.length != 0 && NativeBoardKeys.bsdAlias(name, vendor, product);
            boolean keyboard = device.supportsSource(InputDevice.SOURCE_KEYBOARD);
            boolean external = android.os.Build.VERSION.SDK_INT >= 29 ? device.isExternal() : vendor != 0;
            int[] pointers = keyboard && (layout != null || external && !bsd && !alias)
                ? peers(device) : new int[0];
            if (bsd || alias || layout == NativeBoardKeys.HidLayout.TOUCH_PLANET && pointers.length != 0) {
                for (int key = 400; key <= 414; key++) {
                    int scan = NativeBoardKeys.mergedPanelScan(key);
                    if (!bsd && scan == 0) continue;
                    routes.add(new Route(device.getId(), key, bsd ? 0 : scan, GENERIC,
                        NativeBoardKeys.vendorAction(key), true, bsd || alias ? sideboard : pointers));
                }
            }
            if (pointers.length == 0) continue;
            routes.add(new Route(device.getId(), KeyEvent.KEYCODE_PAGE_UP, 0, GENERIC, "previous", false, pointers));
            routes.add(new Route(device.getId(), KeyEvent.KEYCODE_PAGE_DOWN, 0, GENERIC, "next", false, pointers));
            if (layout == null) continue;
            for (int key = KeyEvent.KEYCODE_0; key <= KeyEvent.KEYCODE_Z; key++) {
                String action = NativeBoardKeys.chordAction(layout, key);
                if (action != null) routes.add(new Route(device.getId(), key, 0, CHORD, action, false, pointers));
            }
        }
        Set<Integer> knownPeers = new HashSet<>();
        for (Route route : routes) {
            for (int peer : route.peers) knownPeers.add(peer);
        }
        if (locked.retainAll(knownPeers)) sendLocks();
        else publishRoutes();
    }
    private boolean available(Route route) {
        return hostForeground && (shortcuts || isLock(route.action) &&
            (route.peers.length != 0 || firmwareLock(route)));
    }
    private boolean firmwareLock(Route route) {
        if (!boardMode.usesFirmwareTouchLock()) return false;
        InputDevice source = devices.get(route.device);
        if (source == null) return false;
        if (route.bsd) return true;
        NativeBoardKeys.HidLayout layout = layout(source);
        return layout == NativeBoardKeys.HidLayout.BSD_COMPANION ||
            layout == NativeBoardKeys.HidLayout.TOUCH_PLANET;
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
        boolean bsd = NativeBoardKeys.mergedPanelKey(key, scan);
        Route exact = null, companion = null;
        boolean ambiguousCompanion = false;
        for (Route route : routes) {
            InputDevice device = devices.get(route.device);
            if (device == null || route.bsd != bsd || !route.matches(route.device, key, scan, meta)) continue;
            if (device.getVendorId() != vendor || device.getProductId() != product) continue;
            if (device.getName().equals(name)) {
                if (exact != null && exact.device != route.device) return;
                exact = route;
            } else if (bsd
                    ? NativeBoardKeys.bsd(name, vendor, product) && NativeBoardKeys.bsdAlias(device.getName(), vendor, product)
                    : device.supportsSource(InputDevice.SOURCE_KEYBOARD) &&
                        NativeBoardKeys.pointerPeer(name, vendor, product, device.getName(), vendor, product)) {
                if (companion != null && companion.device != route.device) ambiguousCompanion = true;
                companion = route;
            }
        }
        if (exact != null) dispatch(exact, time);
        else if (companion != null && !ambiguousCompanion) dispatch(companion, time);
    }
    private void dispatch(Route route, long time) {
        if (!available(route)) return;
        boolean lock = isLock(route.action);
        if (!lock) {
            if (!keys.accept(Arrays.toString(route.peers) + route.action, route.bsd, time)) return;
            send(callback -> callback.onAction(route.action));
            return;
        }
        boolean sharedTouch = firmwareLock(route);
        if (route.peers.length == 0 && !sharedTouch) return;
        String group = sharedTouch ? "bsd" : Arrays.toString(route.peers);
        boolean first = keys.accept(group + "panelLock", route.bsd, time);
        // The BSD and HID interfaces may report the same physical press in
        // either order. Explicit lock/unlock wins over its toggle twin.
        if (!first && "toggleLock".equals(route.action)) return;
        boolean previous = sharedTouch ? firmwareLocked : hasLock(route.peers);
        boolean next = "lock".equals(route.action) || "toggleLock".equals(route.action) && !previous;
        // On BSD dual-screen firmware the 406/407 keys report the controller's
        // lock. Main and panel contacts can share one Android device ID.
        if (sharedTouch) firmwareLocked = next;
        else for (int peer : route.peers) {
            if (next) locked.add(peer);
            else locked.remove(peer);
        }
        sendLocks();
    }

    @Override public void onInputDeviceAdded(int id) { refresh(); }
    @Override public void onInputDeviceChanged(int id) { refresh(); }
    @Override public void onInputDeviceRemoved(int id) {
        send(callback -> callback.onDeviceRemoved(id));
        if (locked.remove(id)) sendLocks();
        refresh();
    }
    @Override public void onDestroy() {
        hostForeground = false;
        SkizzePenService.unlisten(pen);
        unregisterReceiver(attached);
        post(() -> {
            boardMode.foreground(false);
            if (evdev != null) evdev.close();
            if (input != null) input.unregisterInputDeviceListener(this);
            client = null;
            reset(true);
        });
        worker = null;
        thread.quitSafely();
        super.onDestroy();
    }
}
