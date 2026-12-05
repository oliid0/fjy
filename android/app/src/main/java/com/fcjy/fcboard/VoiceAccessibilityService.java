package com.fcjy.fcboard;

import android.accessibilityservice.AccessibilityService;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.List;
import java.util.function.Predicate;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.Locale;
import static android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction.*;

public final class VoiceAccessibilityService extends AccessibilityService {
    private static final List<String> SCROLL_DIRECTIONS = Arrays.asList("forward", "backward", "down", "up", "left", "right");
    private static volatile VoiceAccessibilityService connected;
    private final ExternalVisualControl externalVisual = new ExternalVisualControl(this);

    static ExternalVisualControl visualControl() {
        return requireConnected().externalVisual;
    }

    private static VoiceAccessibilityService requireConnected() {
        VoiceAccessibilityService service = connected;
        if (service == null) throw new IllegalStateException("请在系统无障碍设置中启用白板语音控制");
        return service;
    }

    @Override protected void onServiceConnected() { connected = this; }
    @Override public boolean onUnbind(Intent intent) {
        if (connected == this) connected = null;
        externalVisual.invalidate();
        return super.onUnbind(intent);
    }
    @Override public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) externalVisual.invalidate();
    }
    @Override public void onInterrupt() { }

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
        VoiceAccessibilityService service = requireConnected();
        if (action == 0) {
            String label = command.substring("点击屏幕上的".length()).trim();
            if (label.isEmpty()) throw new IllegalArgumentException("请说出屏幕上的按钮名称");
            return service.clickLabel(label, null);
        }
        if (!service.performGlobalAction(action)) throw new IllegalStateException("系统未执行此操作");
        return true;
    }

    static String inspectWindow() {
        VoiceAccessibilityService service = requireConnected();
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
            JSONArray inputs = new JSONArray();
            JSONArray scrollAreas = new JSONArray();
            while (!queue.isEmpty()) {
                AccessibilityNodeInfo node = queue.removeFirst();
                try {
                    visited++;
                    if (!isInspectable(node)) continue;
                    if (node.isVisibleToUser()) {
                        for (CharSequence value : new CharSequence[]{
                            node.isEditable() ? node.getHintText() : node.getText(), node.getContentDescription()
                        }) {
                            if (value != null && value.length() > 0) {
                                labels.put(value.subSequence(0, Math.min(value.length(), 256)).toString());
                                if (value.length() > 256) truncated = true;
                            }
                        }
                    }
                    if (node.isVisibleToUser() && node.isEnabled()) {
                        String selector = selectorOf(node);
                        if (selector != null && node.isEditable()) inputs.put(new JSONObject().put("selector", selector)
                            .put("hint", node.getHintText()).put("acceptsSubmit", supportsSubmit(node)));
                        JSONArray directions = new JSONArray();
                        var actions = node.getActionList();
                        for (String direction : SCROLL_DIRECTIONS) {
                            if (actions.contains(scrollAction(direction))) directions.put(direction);
                        }
                        if (directions.length() > 0) scrollAreas.put(new JSONObject().put("selector", selector)
                            .put("directions", directions));
                    }
                    for (int i = 0; i < node.getChildCount(); i++) {
                        if (visited + queue.size() >= 128) { truncated = true; break; }
                        AccessibilityNodeInfo child = node.getChild(i);
                        if (child != null) queue.addLast(child);
                    }
                } finally { node.recycle(); }
            }
            return result.put("labels", labels).put("inputs", inputs).put("scrollAreas", scrollAreas)
                .put("truncated", truncated).toString();
        } catch (org.json.JSONException invalid) {
            throw new IllegalStateException(invalid);
        } finally { while (!queue.isEmpty()) queue.removeFirst().recycle(); }
    }

    private static boolean isInspectable(AccessibilityNodeInfo node) {
        return !node.isPassword() && (Build.VERSION.SDK_INT < 34 || !node.isAccessibilityDataSensitive());
    }

    private static boolean supportsSubmit(AccessibilityNodeInfo node) {
        return Build.VERSION.SDK_INT >= 30 && node.getActionList()
            .contains(ACTION_IME_ENTER);
    }

    private static String selectorOf(AccessibilityNodeInfo node) {
        for (CharSequence value : new CharSequence[] { node.getViewIdResourceName(), node.getHintText(), node.getContentDescription() }) {
            if (value != null && value.length() > 0 && value.length() <= 256) return value.toString();
        }
        return null;
    }

    static String editWindow(int windowId, String selector, String value, boolean submit) throws Exception {
        if (selector.isEmpty() || selector.length() > 256 || value.length() > 8192) {
            throw new IllegalArgumentException("Invalid Android input");
        }
        AccessibilityNodeInfo input = requireConnected().findWindowControl(windowId,
            node -> node.isEditable() && selector.equals(selectorOf(node)));
        try {
            if (submit && supportsSubmit(input) && !input.isFocused()) {
                input.performAction(ACTION_FOCUS.getId());
            }
            Bundle data = new Bundle();
            data.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
            if (!input.performAction(ACTION_SET_TEXT.getId(), data)) {
                throw new IllegalStateException("The requested field did not accept the text");
            }
            boolean submitted = submit && supportsSubmit(input) && input.performAction(ACTION_IME_ENTER.getId());
            return new JSONObject().put("changed", true).put("submitted", submitted).toString();
        } finally { input.recycle(); }
    }

    private static AccessibilityNodeInfo.AccessibilityAction scrollAction(String direction) {
        return switch (direction) {
            case "forward" -> ACTION_SCROLL_FORWARD;
            case "backward" -> ACTION_SCROLL_BACKWARD;
            case "down" -> ACTION_SCROLL_DOWN;
            case "up" -> ACTION_SCROLL_UP;
            case "left" -> ACTION_SCROLL_LEFT;
            case "right" -> ACTION_SCROLL_RIGHT;
            default -> throw new IllegalArgumentException("Invalid Android scroll direction");
        };
    }

    static boolean scrollWindow(int windowId, String selector, String direction) {
        if (selector.length() > 256) throw new IllegalArgumentException("Invalid Android scroll selector");
        var action = scrollAction(direction);
        AccessibilityNodeInfo area = requireConnected().findWindowControl(windowId,
            node -> node.getActionList().contains(action)
                && (selector.isEmpty() || selector.equals(selectorOf(node))));
        try { return area.performAction(action.getId()); }
        finally { area.recycle(); }
    }

    private AccessibilityNodeInfo findWindowControl(int windowId, Predicate<AccessibilityNodeInfo> matches) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) throw new IllegalStateException("The current Android window is inaccessible");
        ArrayDeque<AccessibilityNodeInfo> queue = new ArrayDeque<>();
        queue.add(root);
        AccessibilityNodeInfo target = null;
        int visited = 0;
        try {
            if (root.getWindowId() != windowId) throw new IllegalStateException("Inspect the current Android window again");
            while (!queue.isEmpty()) {
                AccessibilityNodeInfo node = queue.removeFirst();
                try {
                    if (!isInspectable(node)) continue;
                    if (node.isVisibleToUser() && node.isEnabled() && matches.test(node)) {
                        if (target != null) throw new IllegalArgumentException("Multiple Android controls match");
                        target = AccessibilityNodeInfo.obtain(node);
                    }
                    for (int i = 0; i < node.getChildCount(); i++) {
                        if (++visited > 256) throw new IllegalStateException("The Android window contains too many controls to identify the target");
                        AccessibilityNodeInfo child = node.getChild(i);
                        if (child != null) queue.addLast(child);
                    }
                } finally { node.recycle(); }
            }
            AccessibilityNodeInfo current = getRootInActiveWindow();
            boolean sameWindow = current != null && current.getWindowId() == windowId;
            if (current != null) current.recycle();
            if (!sameWindow || target == null || !target.refresh() || !isInspectable(target)
                    || !target.isVisibleToUser() || !target.isEnabled() || !matches.test(target)) {
                throw new IllegalStateException("The requested Android control is missing or has moved");
            }
            AccessibilityNodeInfo found = target;
            target = null;
            return found;
        } finally {
            if (target != null) target.recycle();
            while (!queue.isEmpty()) queue.removeFirst().recycle();
        }
    }

    static boolean clickWindow(int windowId, String label) {
        if (label.trim().isEmpty() || label.length() > 256) throw new IllegalArgumentException("Invalid Android control label");
        return requireConnected().clickLabel(label, windowId);
    }

    private boolean clickLabel(String label, Integer windowId) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) throw new IllegalStateException("当前窗口不可访问");
        AccessibilityNodeInfo target = null;
        try {
            if (windowId != null && root.getWindowId() != windowId) {
                throw new IllegalStateException("Inspect the current Android window again");
            }
            List<AccessibilityNodeInfo> nodes = root.findAccessibilityNodeInfosByText(label);
            try {
                for (AccessibilityNodeInfo node : nodes) {
                    if (!isInspectable(node) || !node.isVisibleToUser() || !(label.contentEquals(String.valueOf(node.getText())) ||
                            label.contentEquals(String.valueOf(node.getContentDescription())))) continue;
                    AccessibilityNodeInfo button = AccessibilityNodeInfo.obtain(node);
                    while (button != null && !button.isClickable()) {
                        AccessibilityNodeInfo parent = button.getParent();
                        button.recycle();
                        button = parent;
                    }
                    if (button == null) continue;
                    if (!isInspectable(button) || !button.isEnabled() || !button.isVisibleToUser()) { button.recycle(); continue; }
                    if (target == null) target = button;
                    else {
                        boolean same = target.equals(button);
                        button.recycle();
                        if (!same) throw new IllegalArgumentException("屏幕上有多个同名按钮");
                    }
                }
            } finally { for (AccessibilityNodeInfo node : nodes) node.recycle(); }
            AccessibilityNodeInfo current = getRootInActiveWindow();
            boolean sameWindow = current != null && current.getWindowId() == root.getWindowId();
            if (current != null) current.recycle();
            if (!sameWindow || target == null || !target.refresh() || !isInspectable(target)
                    || !target.isEnabled() || !target.isVisibleToUser() || !target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                throw new IllegalStateException("未能点击当前窗口中的“" + label + "”");
            return true;
        } finally {
            if (target != null) target.recycle();
            root.recycle();
        }
    }
}
