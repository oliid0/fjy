package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.os.Bundle;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;

/** Private app binding in the same process as Android's accessibility service. */
public final class VoiceAccessibilityBridge extends Service {
    private final IVoiceAccessibility.Stub commands = new IVoiceAccessibility.Stub() {
        public String inspectWindow() { return VoiceAccessibilityService.inspectWindow(); }
        public boolean execute(String command) { return VoiceAccessibilityService.execute(command); }
        public boolean leaveApp(String packageName) { return VoiceAccessibilityService.leaveApp(packageName); }
        public boolean changeBrightness(String settingsPackage, int direction, int amount) {
            return VoiceAccessibilityService.changeBrightness(settingsPackage, direction, amount);
        }
        public boolean setQuickToggle(String id, String packageName, boolean enabled) {
            return VoiceAccessibilityService.setQuickToggle(id, packageName, enabled);
        }
        public boolean clickWindow(int windowId, String label) { return VoiceAccessibilityService.clickWindow(windowId, label); }
        public boolean scrollWindow(int windowId, String selector, String direction) {
            return VoiceAccessibilityService.scrollWindow(windowId, selector, direction);
        }
        public String editWindow(int windowId, String selector, String value, boolean submit) {
            try { return VoiceAccessibilityService.editWindow(windowId, selector, value, submit); }
            catch (Exception error) { throw new IllegalStateException(error.getMessage(), error); }
        }
        public ParcelFileDescriptor inspectExternal(Bundle info) {
            try { return VoiceAccessibilityService.visualControl().inspect(info); }
            catch (Exception error) { throw new IllegalStateException(error.getMessage(), error); }
        }
        public boolean touchExternal(String id, String frameId, double[] points, int taps) {
            try { return VoiceAccessibilityService.visualControl().touch(id, frameId, points, taps); }
            catch (Exception error) { throw new IllegalStateException(error.getMessage(), error); }
        }
        public void cancelExternal(String id) { VoiceAccessibilityService.visualControl().cancel(id); }
    };

    @Override public IBinder onBind(Intent intent) { return commands; }
}
