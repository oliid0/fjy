package com.fcjy.fcboard;

import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import java.util.function.BooleanSupplier;

/** Firmware maps both physical sideboards while the whiteboard is in the foreground.
 * Protocol: reference ZWhiteBoardActivity.onStart/onStop and DBTools.SETTINGS_URI. */
final class NativeBoardMode {
    interface Settings {
        String read();
        boolean write(String value);
    }

    private static final Uri SETTINGS = Uri.parse(
        "content://com.bsd.systemservice.db.sourceContentProvider/tbl_Settings");
    private final Context context;
    private final BooleanSupplier hasDualScreen;
    private final Settings settings;
    private String previous;
    private boolean entered, firmwareTouch, doubleScreen, navigation;

    NativeBoardMode(Context context) {
        this(context, BoardEvdev::vendorDualScreen, new Settings() {
            @Override public String read() {
                try (Cursor cursor = context.getContentResolver().query(
                        SETTINGS, new String[]{"whiteboard_state"}, null, null, null)) {
                    return cursor != null && cursor.moveToFirst()
                        ? cursor.getString(cursor.getColumnIndexOrThrow("whiteboard_state")) : null;
                }
            }
            @Override public boolean write(String value) {
                ContentValues values = new ContentValues();
                values.put("whiteboard_state", value);
                return context.getContentResolver().update(SETTINGS, values, null, null) > 0;
            }
        });
    }

    NativeBoardMode(Context context, BooleanSupplier hasDualScreen, Settings settings) {
        this.context = context;
        this.hasDualScreen = hasDualScreen;
        this.settings = settings;
    }

    private boolean broadcast(Intent intent) {
        try {
            context.sendBroadcast(intent);
            return true;
        } catch (SecurityException unavailable) {
            android.util.Log.w("NativeInk", "Firmware board command denied: " + intent.getAction());
            return false;
        }
    }

    private boolean command(String value) {
        return broadcast(new Intent("broadcast.beststar.action.setCommand")
            .setPackage("com.bsd.systemservice").putExtra("command", value));
    }

    boolean usesFirmwareTouchLock() { return firmwareTouch; }

    void recheckTouchMapping() {
        if (!entered || !firmwareTouch) return;
        try {
            // An outgoing OEM whiteboard can clear this row after our window starts.
            if (!"0".equals(settings.read()) || !settings.write("1")) return;
            previous = "0";
        } catch (Exception unavailable) {
            android.util.Log.d("NativeInk", "Unable to recheck firmware board state", unavailable);
            return;
        }
        doubleScreen = command("SetDoubleScreen") || doubleScreen;
        navigation = broadcast(new Intent("broadcast.navigation.touch_off")) || navigation;
    }

    void foreground(boolean visible) {
        if (visible == entered) return;
        entered = visible;
        boolean provider = false;
        try {
            String current = settings.read();
            provider = "0".equals(current) || "1".equals(current);
            if (visible && "0".equals(current)) {
                if (settings.write("1")) previous = current;
            } else if (!visible && previous != null && "1".equals(current)) {
                settings.write(previous);
            }
        } catch (Exception unavailable) {
            android.util.Log.d("NativeInk", "Firmware board state unavailable: "
                + unavailable.getClass().getSimpleName());
        }
        if (visible) {
            // CUSTOM=14 requires the sideboard mapping command even without a provider.
            firmwareTouch = hasDualScreen.getAsBoolean();
            if (firmwareTouch) doubleScreen = command("SetDoubleScreen");
            if (provider || doubleScreen) {
                navigation = broadcast(new Intent("broadcast.navigation.touch_off"));
            }
            android.util.Log.i("NativeInk", "Board hardware mode active: provider=" + provider
                + ", mappedSideBoard=" + doubleScreen + ", navigationOwned=" + navigation);
        } else {
            if (doubleScreen) { command("SetSingleScreen"); doubleScreen = false; }
            if (navigation) { broadcast(new Intent("broadcast.navigation.touch_on")); navigation = false; }
            firmwareTouch = false;
            previous = null;
        }
    }
}
