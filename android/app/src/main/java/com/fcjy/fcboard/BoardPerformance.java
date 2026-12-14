package com.fcjy.fcboard;

import android.app.ActivityManager;
import android.content.Context;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;

/** Resource policy is shared by the board and its compute service. Each process
 * samples the system locally, so checking admission never waits for IPC. */
final class BoardPerformance {
    static final long INK_RECOVERY_MS = 1500;
    private static final long GIB = 1024L * 1024 * 1024;
    private static volatile long inputBusyUntil;
    private static volatile long touchQuietAt;

    // Native writing may never reach the WebView. Only speculative work
    // should wait for a quiet interval, never an actual recognition request.
    static void reportTouch(long eventTime, boolean finished) {
        long now = SystemClock.uptimeMillis();
        touchQuietAt = now + (finished ? 450 : INK_RECOVERY_MS);
        if (now - eventTime >= 50) inputBusyUntil = now + INK_RECOVERY_MS;
    }

    static boolean recentTouch() { return SystemClock.uptimeMillis() < touchQuietAt; }

    enum Tier {
        LIMITED(1),
        STANDARD(2),
        FAST(2);

        final int recognitionSlots;
        Tier(int recognitionSlots) {
            this.recognitionSlots = recognitionSlots;
        }
    }

    static Tier tier(long totalRam, boolean lowRam, int cores) {
        if (lowRam || totalRam <= 4 * GIB) return Tier.LIMITED;
        return totalRam >= 6 * GIB && cores >= 4 ? Tier.FAST : Tier.STANDARD;
    }

    static boolean lowMemory(long total, long available, boolean systemLow) {
        return systemLow || (total > 0 && available <= Math.max(GIB, total / 5));
    }

    static void reportInputDelay(long delayMillis) {
        if (delayMillis >= 50) inputBusyUntil = SystemClock.uptimeMillis() + INK_RECOVERY_MS;
    }

    static long inputBusyUntil() { return inputBusyUntil; }

    static final class Monitor {
        private final ActivityManager activity;
        private final PowerManager power;
        private final ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
        final Tier tier;
        private long sampledAt;
        private boolean limited;

        Monitor(Context context) {
            activity = context.getSystemService(ActivityManager.class);
            power = context.getSystemService(PowerManager.class);
            if (activity != null) activity.getMemoryInfo(memory);
            tier = tier(memory.totalMem, activity == null || activity.isLowRamDevice(),
                Runtime.getRuntime().availableProcessors());
        }

        // Called from the corresponding background queue, with bounded refresh.
        boolean resourcesLimited() {
            long now = SystemClock.uptimeMillis();
            if (sampledAt == 0 || now - sampledAt >= 750) {
                if (activity != null) activity.getMemoryInfo(memory);
                limited = lowMemory(memory.totalMem, memory.availMem, memory.lowMemory) ||
                    (Build.VERSION.SDK_INT >= 29 && power != null &&
                        power.getCurrentThermalStatus() >= PowerManager.THERMAL_STATUS_SEVERE);
                sampledAt = now;
            }
            return limited;
        }
    }

    private BoardPerformance() {}
}
