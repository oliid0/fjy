package com.fcjy.fcboard;

import android.app.Application;
import com.airplay.castplus.CastPlusSupport;

public final class FcboardApplication extends Application {
    private BilingualSpeech.Model speechModel;
    synchronized BilingualSpeech.Model speechModel() {
        if (speechModel == null) speechModel = new BilingualSpeech.Model(this);
        return speechModel;
    }
    private BoardInputClient boardInput;
    BoardInputClient boardInput() {
        if (boardInput == null) boardInput = new BoardInputClient(this);
        return boardInput;
    }
    static boolean constrainedDevice(android.content.Context context) {
        android.app.ActivityManager manager = context.getSystemService(android.app.ActivityManager.class);
        if (manager == null || manager.isLowRamDevice()) return true;
        android.app.ActivityManager.MemoryInfo memory = new android.app.ActivityManager.MemoryInfo();
        manager.getMemoryInfo(memory);
        return memory.totalMem <= 4L * 1024 * 1024 * 1024;
    }
    @Override public void onCreate() {
        super.onCreate();
        if (android.os.Build.VERSION.SDK_INT >= 28 &&
            (getPackageName() + ":board_input").equals(Application.getProcessName())) return;
        CastPlusSupport.initialize(this);
    }
}
