package com.fcjy.fcboard;

import android.os.SystemClock;
import android.view.InputDevice;
import android.view.KeyEvent;

import java.util.HashSet;
import java.util.Set;

/** Reads evdev only on firmware that grants this app process access to the nodes. */
final class BoardEvdev implements AutoCloseable {
    interface Listener {
        void key(String name, int vendor, int product, int key, int scan, int modifiers, long time);
    }
    private final Listener listener;
    private final Runnable inventoryChanged;
    private final Thread reader = new Thread(this::run, "board-evdev");
    private volatile Set<String> keyboardNodes = java.util.Collections.emptySet();
    private volatile Set<String> pointerNodes = java.util.Collections.emptySet();

    private BoardEvdev(Listener listener, Runnable inventoryChanged) {
        this.listener = listener;
        this.inventoryChanged = inventoryChanged;
    }
    static BoardEvdev open(Listener listener, Runnable inventoryChanged) {
        try {
            System.loadLibrary("board_evdev");
            BoardEvdev result = new BoardEvdev(listener, inventoryChanged);
            result.reader.start();
            return result;
        } catch (LinkageError unavailable) {
            android.util.Log.w("BoardInput", "Native evdev reader unavailable", unavailable);
            return null;
        }
    }
    static boolean vendorDualScreen() {
        try { return readVendorDualScreen(); }
        catch (LinkageError unavailable) { return false; }
    }
    private static native boolean readVendorDualScreen();
    private static String signature(String name, int vendor, int product) {
        return name + "\n" + vendor + "\n" + product;
    }
    boolean owns(InputDevice device, int key, boolean bsd) {
        if (bsd && NativeBoardKeys.mergedPanelScan(key) == 0) return false;
        String name = device.getName();
        int vendor = device.getVendorId(), product = device.getProductId();
        return keyboardNodes.contains(signature(name, vendor, product)) ||
            bsd && NativeBoardKeys.bsdAlias(name, vendor, product) &&
                keyboardNodes.contains(signature("BSD_UartTouch", vendor, product)) ||
            !bsd && NativeBoardKeys.hidLayout(name, vendor, product) != null &&
            keyboardNodes.stream().anyMatch(node -> {
                int split = node.indexOf('\n');
                return split >= 0 && node.substring(split).equals("\n" + vendor + "\n" + product) &&
                    NativeBoardKeys.pointerFamily(name).equals(NativeBoardKeys.pointerFamily(node.substring(0, split)));
            });
    }
    boolean pointer(InputDevice device) {
        return pointerNodes.contains(signature(device.getName(), device.getVendorId(), device.getProductId()));
    }
    private void refresh(long handle) {
        Set<String> keys = new HashSet<>();
        Set<String> pointers = new HashSet<>();
        for (String node : scan(handle)) {
            int separator = node.lastIndexOf('\n');
            String identity = node.substring(0, separator);
            String capabilities = node.substring(separator + 1);
            if (capabilities.startsWith("keys")) keys.add(identity);
            if (capabilities.endsWith("pointer")) pointers.add(identity);
        }
        boolean changed = !pointerNodes.equals(pointers);
        keyboardNodes = keys;
        pointerNodes = pointers;
        if (changed) inventoryChanged.run();
    }
    private void run() {
        long handle = create();
        long refresh = 0;
        try {
            while (!Thread.currentThread().isInterrupted()) {
                long now = SystemClock.uptimeMillis();
                if (now >= refresh) {
                    refresh(handle);
                    refresh = now + 1500;
                }
                if (keyboardNodes.isEmpty()) Thread.sleep(1500);
                else poll(handle);
            }
        } catch (InterruptedException stop) {
            Thread.currentThread().interrupt();
        } finally {
            keyboardNodes = java.util.Collections.emptySet();
            pointerNodes = java.util.Collections.emptySet();
            destroy(handle);
        }
    }
    @SuppressWarnings("unused") // JNI callback on board-evdev
    private void deliver(String name, int vendor, int product, String label, int scan, boolean chord) {
        int key = KeyEvent.KEYCODE_UNKNOWN;
        if (label == null) {
            for (int candidate = 400; candidate <= 414; candidate++) {
                if (NativeBoardKeys.mergedPanelKey(candidate, scan)) {
                    key = candidate;
                    break;
                }
            }
        } else {
            key = KeyEvent.keyCodeFromString("KEYCODE_" + label);
        }
        if (key != KeyEvent.KEYCODE_UNKNOWN) {
            listener.key(name, vendor, product, key, scan, chord ? BoardInputService.CHORD : 0,
                SystemClock.uptimeMillis());
        }
    }

    private static native long create();
    private static native String[] scan(long handle);
    private native void poll(long handle);
    private static native void destroy(long handle);
    @Override public void close() { reader.interrupt(); }
}
