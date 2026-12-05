package com.fcjy.fcboard;

import android.os.Bundle;
import android.os.ParcelFileDescriptor;

interface IVoiceAccessibility {
    String inspectWindow();
    boolean execute(String command);
    boolean clickWindow(int windowId, String label);
    String editWindow(int windowId, String selector, String text, boolean submit);
    boolean scrollWindow(int windowId, String selector, String direction);
    ParcelFileDescriptor inspectExternal(out Bundle info);
    boolean touchExternal(String id, String frameId, in double[] points);
    void cancelExternal(String id);
}
