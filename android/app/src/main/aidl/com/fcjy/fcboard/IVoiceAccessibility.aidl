package com.fcjy.fcboard;

import android.os.Bundle;
import android.os.ParcelFileDescriptor;

interface IVoiceAccessibility {
    String inspectWindow();
    boolean execute(String command);
    boolean leaveApp(String packageName);
    boolean changeBrightness(String settingsPackage, int direction, int amount);
    boolean setQuickToggle(String id, String packageName, boolean enabled);
    boolean clickWindow(int windowId, String label);
    String editWindow(int windowId, String selector, String text, boolean submit);
    boolean scrollWindow(int windowId, String selector, String direction);
    ParcelFileDescriptor inspectExternal(out Bundle info);
    boolean touchExternal(String id, String frameId, in double[] points, int taps);
    void cancelExternal(String id);
}
