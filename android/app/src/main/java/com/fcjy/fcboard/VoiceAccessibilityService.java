package com.fcjy.fcboard;

import android.accessibilityservice.AccessibilityService;
import android.content.Intent;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayDeque;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.Locale;

public final class VoiceAccessibilityService extends AccessibilityService {
    private static volatile VoiceAccessibilityService connected;

    @Override protected void onServiceConnected() { connected = this; }
    @Override public boolean onUnbind(Intent intent) {
        if (connected == this) connected = null;
        return super.onUnbind(intent);
    }
    @Override public void onAccessibilityEvent(AccessibilityEvent event) { }
    @Override public void onInterrupt() { }

    static boolean isConnected() { return connected != null; }

    static int actionFor(String command) {
        switch (command.toLowerCase(Locale.ROOT)) {
            case "返回上一级": case "go back": return GLOBAL_ACTION_BACK;
            case "返回桌面": case "go home": return GLOBAL_ACTION_HOME;
            case "打开最近任务": case "show recent apps": return GLOBAL_ACTION_RECENTS;
            case "展开通知栏": case "show notifications": return GLOBAL_ACTION_NOTIFICATIONS;
            case "打开快捷设置": case "open quick settings": return GLOBAL_ACTION_QUICK_SETTINGS;
            default: return command.startsWith("点击屏幕上的") ? 0 : -1;
        }
    }

    static boolean execute(String command) {
        int action = actionFor(command);
        if (action < 0) return false;
        VoiceAccessibilityService service = connected;
        if (service == null) throw new IllegalStateException("请在系统无障碍设置中启用白板语音控制");
        if (action == 0) {
            String label = command.substring("点击屏幕上的".length()).trim();
            if (label.isEmpty()) throw new IllegalArgumentException("请说出屏幕上的按钮名称");
            return service.clickLabel(label);
        }
        if (!service.performGlobalAction(action)) throw new IllegalStateException("系统未执行此操作");
        return true;
    }

    static String inspectWindow() {
        VoiceAccessibilityService service = connected;
        if (service == null) throw new IllegalStateException("请在系统无障碍设置中启用白板语音控制");
        AccessibilityNodeInfo root = service.getRootInActiveWindow();
        if (root == null) throw new IllegalStateException("当前窗口不可访问");
        ArrayDeque<AccessibilityNodeInfo> queue = new ArrayDeque<>();
        queue.add(root);
        int visited = 0;
        boolean truncated = false;
        try {
            JSONObject result = new JSONObject().put("packageName", root.getPackageName())
                .put("windowId", root.getWindowId());
            JSONArray labels = new JSONArray();
            while (!queue.isEmpty()) {
                AccessibilityNodeInfo node = queue.removeFirst();
                try {
                    visited++;
                    if (node.isPassword() || (android.os.Build.VERSION.SDK_INT >= 34 &&
                            node.isAccessibilityDataSensitive())) continue;
                    if (node.isVisibleToUser()) {
                        for (CharSequence value : new CharSequence[]{node.getText(), node.getContentDescription()}) {
                            if (value != null && value.length() > 0) {
                                labels.put(value.subSequence(0, Math.min(value.length(), 256)).toString());
                                if (value.length() > 256) truncated = true;
                            }
                        }
                    }
                    for (int i = 0; i < node.getChildCount(); i++) {
                        if (visited + queue.size() >= 128) { truncated = true; break; }
                        AccessibilityNodeInfo child = node.getChild(i);
                        if (child != null) queue.addLast(child);
                    }
                } finally { node.recycle(); }
            }
            return result.put("labels", labels).put("truncated", truncated).toString();
        } catch (org.json.JSONException invalid) {
            throw new IllegalStateException(invalid);
        } finally { while (!queue.isEmpty()) queue.removeFirst().recycle(); }
    }

    private boolean clickLabel(String label) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) throw new IllegalStateException("当前窗口不可访问");
        AccessibilityNodeInfo target = null;
        try {
            List<AccessibilityNodeInfo> nodes = root.findAccessibilityNodeInfosByText(label);
            try {
                for (AccessibilityNodeInfo node : nodes) {
                    if (!node.isVisibleToUser() || !(label.contentEquals(String.valueOf(node.getText())) ||
                            label.contentEquals(String.valueOf(node.getContentDescription())))) continue;
                    AccessibilityNodeInfo button = AccessibilityNodeInfo.obtain(node);
                    while (button != null && !button.isClickable()) {
                        AccessibilityNodeInfo parent = button.getParent();
                        button.recycle();
                        button = parent;
                    }
                    if (button == null) continue;
                    if (!button.isEnabled() || !button.isVisibleToUser()) { button.recycle(); continue; }
                    if (target == null) target = button;
                    else {
                        boolean same = target.equals(button);
                        button.recycle();
                        if (!same) throw new IllegalArgumentException("屏幕上有多个同名按钮");
                    }
                }
            } finally { for (AccessibilityNodeInfo node : nodes) node.recycle(); }
            if (target == null || !target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                throw new IllegalStateException("未能点击当前窗口中的“" + label + "”");
            return true;
        } finally {
            if (target != null) target.recycle();
            root.recycle();
        }
    }
}
