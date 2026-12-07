package com.fcjy.fcboard;

import java.util.HashMap;
import java.util.Map;

/** Protocol decoding runs outside the application process. Keys become semantic
 * actions here; no keyboard event or hardware mapping reaches the WebView. */
final class NativeBoardKeys {
    private static final String[] INTERFACES = {" keyboard", " mouse", " stylus", " touchscreen", " touch screen", " pen"};
    private static final class Press {
        final boolean bsd;
        final long time;
        Press(boolean bsd, long time) { this.bsd = bsd; this.time = time; }
    }
    private final Map<String, Press> presses = new HashMap<>();
    static boolean bsd(String name, int vendor, int product) {
        return product == 0 && (vendor == 0x003f && "BSD_TouchScreen".equals(name)
            || vendor == 0 && "BSD_UartTouch".equals(name));
    }
    static boolean hidPanel(String name, int vendor, int product) {
        return vendor == 0x0483 && (product == 0xba50 || product == 0xba51)
            && name != null && (name.startsWith("TouchPlanet ETDV3")
                || name.startsWith("InfraredMultiTouch-61 Touch Device,") && name.endsWith(" Keyboard"));
    }
    static String chordAction(int key) {
        switch (key) {
            case android.view.KeyEvent.KEYCODE_0: return "split";
            case android.view.KeyEvent.KEYCODE_A: return "tip";
            case android.view.KeyEvent.KEYCODE_B: return "red";
            case android.view.KeyEvent.KEYCODE_C: return "new";
            case android.view.KeyEvent.KEYCODE_7: return "toggleLock";
            case android.view.KeyEvent.KEYCODE_8: return "save";
            case android.view.KeyEvent.KEYCODE_9: return "share";
            case android.view.KeyEvent.KEYCODE_D: return "signal";
            default: return null;
        }
    }
    static String compactChordAction(int key) {
        if (key == android.view.KeyEvent.KEYCODE_7) return "red";
        if (key == android.view.KeyEvent.KEYCODE_3) return "new";
        if (key == android.view.KeyEvent.KEYCODE_4) return "toggleLock";
        if (key == android.view.KeyEvent.KEYCODE_8) return "save";
        if (key == android.view.KeyEvent.KEYCODE_9) return "share";
        if (key == android.view.KeyEvent.KEYCODE_D) return "signal";
        return null;
    }
    static boolean compact(String name) {
        // Physical layouts with no split/tip button report the red button as 7,
        // new as 3 and lock as 4. TouchPlanet ETDV3 uses the complete layout.
        return "InfraredMultiTouch-61 Touch Device,99-60P Keyboard".equals(name);
    }
    static String pointerFamily(String name) {
        if (name == null) return "";
        String normalized = name.trim().toLowerCase(java.util.Locale.ROOT);
        for (String suffix : INTERFACES) {
            if (normalized.endsWith(suffix)) return normalized.substring(0, normalized.length() - suffix.length()).trim();
        }
        return normalized;
    }
    static boolean pointerPeer(String keyboard, int vendor, int product,
            String pointer, int pointerVendor, int pointerProduct) {
        if (vendor == 0 || vendor != pointerVendor || product != pointerProduct
                || keyboard == null || pointer == null) return false;
        return pointerFamily(keyboard).equals(pointerFamily(pointer));
    }
    static boolean mergedPanelKey(int key, int scan) {
        return mergedPanelScan(key) != 0 && mergedPanelScan(key) == scan;
    }
    static int mergedPanelScan(int key) {
        switch (key) {
            case 400: return 198;
            case 403: return 203;
            case 405: return 205;
            case 406: return 206;
            case 407: return 209;
            case 408: return 210;
            case 409: return 214;
            case 410: return 211;
            case 411: return 216;
            case 412: return 218;
            case 413: return 219;
            default: return 0;
        }
    }
    static String vendorAction(int key) {
        switch (key) {
            case 400: return "red";
            case 401: return "blue";
            case 402: return "green";
            case 403: return "black";
            case 404: return "white";
            case 405: return "clear";
            case 406: return "lock";
            case 407: return "unlock";
            case 408: return "new";
            case 409: return "previous";
            case 410: return "next";
            case 411: return "split";
            case 412: return "save";
            case 413: return "share";
            case 414: return "signal";
            default: return null;
        }
    }
    boolean accept(String action, boolean bsd, long time) {
        Press previous = presses.get(action);
        if (previous != null && previous.bsd != bsd && time >= previous.time && time - previous.time <= 40) {
            presses.remove(action);
            return false;
        }
        presses.put(action, new Press(bsd, time));
        return true;
    }
    void reset() { presses.clear(); }
}
