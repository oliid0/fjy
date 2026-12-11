package com.fcjy.fcboard;

import android.view.KeyEvent;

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
    enum HidLayout {
        FULL, COMPACT, BSD_COMPANION, TOUCH_PLANET
    }

    static HidLayout hidLayout(String name, int vendor, int product) {
        if (name == null) return null;
        String family = pointerFamily(name);
        if (family.equals("touchplanet etdv3") &&
                (vendor == 0x0483 && (product == 0xba50 || product == 0xba51) || vendor == 0 && product == 0)) {
            return HidLayout.TOUCH_PLANET;
        }
        if (vendor != 0x0483 || (product != 0xba50 && product != 0xba51) || !name.endsWith(" Keyboard")) {
            return null;
        }
        switch (family) {
            case "infraredmultitouch-61 touch device,99-20p":
            case "infraredmultitouch-61 touch device,86-60p": return HidLayout.FULL;
            case "infraredmultitouch-61 touch device,99-60p": return HidLayout.COMPACT;
            case "infraredmultitouch-61 touch device,94-50p": return HidLayout.BSD_COMPANION;
            default: return null;
        }
    }

    static boolean bsdAlias(String name, int vendor, int product) {
        return vendor == 0 && product == 0 && "qwerty".equals(name);
    }

    static String chordAction(HidLayout layout, int key) {
        switch (key) {
            case KeyEvent.KEYCODE_8: return "save";
            case KeyEvent.KEYCODE_9: return "share";
            case KeyEvent.KEYCODE_D: return "signal";
            default: break;
        }
        // The 94-50P reports 3 with BSD red and 4 with BSD new. Its two
        // explicit BSD lock events share HID 7. The 99-60P uses different chords.
        if (layout == HidLayout.BSD_COMPANION) {
            if (key == KeyEvent.KEYCODE_3) return "red";
            if (key == KeyEvent.KEYCODE_4) return "new";
            return key == KeyEvent.KEYCODE_7 ? "toggleLock" : null;
        }
        if (layout == HidLayout.COMPACT) {
            if (key == KeyEvent.KEYCODE_7) return "red";
            if (key == KeyEvent.KEYCODE_3) return "new";
            return key == KeyEvent.KEYCODE_4 ? "toggleLock" : null;
        }
        switch (key) {
            case KeyEvent.KEYCODE_0: return "split";
            case KeyEvent.KEYCODE_A: return "tip";
            case KeyEvent.KEYCODE_B: return "red";
            case KeyEvent.KEYCODE_C: return "new";
            case KeyEvent.KEYCODE_7: return "toggleLock";
            default: return null;
        }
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
            case 401: return 199;
            case 402: return 202;
            case 403: return 203;
            case 404: return 204;
            case 405: return 205;
            case 406: return 206;
            case 407: return 209;
            case 408: return 210;
            case 409: return 214;
            case 410: return 211;
            case 411: return 216;
            case 412: return 218;
            case 413: return 219;
            case 414: return 230;
            default: return 0;
        }
    }
    // XBH DrawBoardActivity receives firmware keycodes directly at its window.
    static String xbhAction(int key) {
        switch (key) {
            case 1001: return "new";
            case 1002: return "next";
            case 1003: return "previous";
            case 1004: return "xbhBlue";
            case 1005: return "xbhRed";
            case 1006: return "xbhBlack";
            case 1007: return "xbhMarker";
            case 1008: return "shapePen";
            case 1009: return "eraserMenu";
            case 1010: return "undo";
            case 1012: return "clear";
            case 1013: return "textPen";
            case 1014: return "image";
            case 1019: return "penMenu";
            default: return null;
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
