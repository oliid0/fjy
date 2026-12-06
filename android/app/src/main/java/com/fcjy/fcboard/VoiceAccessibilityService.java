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
            case "返回": case "返回上一页": case "返回上一頁": case "返回上一级": case "返回上級":
            case "退回上一页": case "后退": case "返回键": case "关闭": case "關閉": case "关闭当前页面": case "關閉目前頁面":
            case "关闭当前窗口": case "退出当前页面": case "back": case "go back":
            case "close this page": case "close this window": case "go back one page":
                return GLOBAL_ACTION_BACK;
            case "返回桌面": case "回到桌面": case "回桌面": case "打开桌面": case "返回主屏幕":
            case "退出": case "退出当前应用": case "关闭当前应用": case "關閉目前應用": case "go home":
            case "go to home screen": case "close current app": case "exit this app":
                return GLOBAL_ACTION_HOME;
            case "打开最近任务": case "最近任务": case "最近应用": case "打开多任务":
            case "show recent apps": case "open recent apps": case "show app switcher":
                return GLOBAL_ACTION_RECENTS;
            case "展开通知栏": case "打开通知栏": case "打开通知中心": case "show notifications":
            case "open notification shade":
                return GLOBAL_ACTION_NOTIFICATIONS;
            case "打开快捷设置": case "展开快捷设置": case "打开控制中心": case "open quick settings":
                return GLOBAL_ACTION_QUICK_SETTINGS;
            case "收起通知栏": case "关闭通知栏": case "收起快捷设置": case "关闭控制中心":
            case "close notifications": case "close quick settings":
                return GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE;
            case "截图": case "截屏": case "擷取螢幕": case "屏幕截图": case "截个图":
            case "截取屏幕": case "take a screenshot": case "take screenshot": case "screenshot":
            case "capture the screen":
                return GLOBAL_ACTION_TAKE_SCREENSHOT;
            case "锁屏": case "锁定屏幕": case "鎖定螢幕": case "lock screen": case "lock the screen":
                return GLOBAL_ACTION_LOCK_SCREEN;
            case "打开电源菜单": case "显示电源菜单": case "open power menu": return GLOBAL_ACTION_POWER_DIALOG;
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
        if (action == GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE && Build.VERSION.SDK_INT < 31) return false;
        if ((action == GLOBAL_ACTION_TAKE_SCREENSHOT || action == GLOBAL_ACTION_LOCK_SCREEN) && Build.VERSION.SDK_INT < 28) return false;
        return service.performGlobalAction(action);
    }

    static boolean leaveApp(String packageName) {
        VoiceAccessibilityService service = requireConnected();
        AccessibilityNodeInfo root = service.getRootInActiveWindow();
        if (root == null) return false;
        try {
            return packageName.contentEquals(String.valueOf(root.getPackageName())) &&
                service.performGlobalAction(GLOBAL_ACTION_HOME);
        } finally { root.recycle(); }
    }

    static boolean changeBrightness(String settingsPackage, int direction, int amount) {
        if (direction < -1 || direction > 1 || amount < 0 || amount > 100) return false;
        VoiceAccessibilityService service = requireConnected();
        String[] labels = {"Brightness level", "Brightness", "亮度", "亮度级别", "屏幕亮度", "螢幕亮度", "亮度等級"};
        boolean openedSlider = false;
        Float expected = null;
        long deadline = android.os.SystemClock.elapsedRealtime() + 2300;
        do {
            AccessibilityNodeInfo root = service.getRootInActiveWindow();
            if (root != null) {
                int window = root.getWindowId();
                boolean sameApp = settingsPackage.contentEquals(String.valueOf(root.getPackageName()));
                root.recycle();
                if (!sameApp) {
                    if (openedSlider || expected != null) return false;
                } else {
                    AccessibilityNodeInfo slider = service.brightnessSlider(window, openedSlider, labels);
                    if (slider != null) {
                        try {
                            AccessibilityNodeInfo.RangeInfo range = slider.getRangeInfo();
                            float span = range.getMax() - range.getMin();
                            if (span <= 0) return false;
                            float tolerance = Math.max(range.getType() == AccessibilityNodeInfo.RangeInfo.RANGE_TYPE_INT ? 1 : .001f, span * .015f);
                            if (expected == null) {
                                float step = span * amount / 100f;
                                expected = direction == 0 ? range.getMin() + step :
                                    Math.max(range.getMin(), Math.min(range.getMax(), range.getCurrent() + direction * step));
                                if (Math.abs(range.getCurrent() - expected) <= tolerance) return true;
                                Bundle args = new Bundle();
                                args.putFloat(AccessibilityNodeInfo.ACTION_ARGUMENT_PROGRESS_VALUE, expected);
                                if (!slider.performAction(ACTION_SET_PROGRESS.getId(), args)) return false;
                            } else if (Math.abs(range.getCurrent() - expected) <= tolerance) return true;
                        } finally { slider.recycle(); }
                    } else if (!openedSlider && expected == null) {
                        for (String label : labels) {
                            try {
                                if (!openedSlider && service.clickLabel(label, window)) { openedSlider = true; break; }
                            } catch (IllegalStateException | IllegalArgumentException missing) { /* Try another exact label. */ }
                        }
                    }
                }
            }
            android.os.SystemClock.sleep(100);
        } while (android.os.SystemClock.elapsedRealtime() < deadline);
        return false;
    }

    private AccessibilityNodeInfo brightnessSlider(int window, boolean dialog, String[] labels) {
        try {
            return findWindowControl(window, node -> node.getRangeInfo() != null &&
                node.getActionList().contains(ACTION_SET_PROGRESS) &&
                (dialog || String.valueOf(node.getViewIdResourceName()).matches("(?i).+:id/.*brightness.*") ||
                    Arrays.stream(labels).anyMatch(label -> label.equalsIgnoreCase(String.valueOf(node.getContentDescription())))));
        } catch (IllegalStateException | IllegalArgumentException missing) { return null; }
    }

    static boolean setQuickToggle(String id, String packageName, boolean enabled) {
        VoiceAccessibilityService service = requireConnected();
        SystemVoiceSettings.QuickToggle toggle = SystemVoiceSettings.QuickToggle.valueOf(id);
        long deadline = android.os.SystemClock.elapsedRealtime() + 2200;
        boolean clicked = false;
        do {
            if (Boolean.valueOf(enabled).equals(toggle.state(service))) return true;
            AccessibilityNodeInfo root = service.getRootInActiveWindow();
            if (root != null) {
                try {
                    if (!packageName.contentEquals(String.valueOf(root.getPackageName()))) {
                        if (clicked) return false;
                    } else {
                        AccessibilityNodeInfo control = service.quickToggleControl(root, toggle);
                        if (control != null) {
                            try {
                                if (control.isChecked() == enabled) {
                                    if (toggle.state(service) == null) return true;
                                } else if (!clicked) {
                                    clicked = clickToggleRow(control);
                                }
                            } finally { control.recycle(); }
                        }
                    }
                } finally { root.recycle(); }
            }
            android.os.SystemClock.sleep(100);
        } while (android.os.SystemClock.elapsedRealtime() < deadline);
        return false;
    }

    // OEMs often expose the checkable switch and its clickable row separately.
    private static boolean clickToggleRow(AccessibilityNodeInfo control) {
        if (control.isClickable() && control.isEnabled() && control.performAction(ACTION_CLICK.getId())) return true;
        AccessibilityNodeInfo row = control.getParent();
        for (int depth = 0; row != null && depth < 2; depth++) {
            AccessibilityNodeInfo parent = null;
            try {
                if (row.getWindowId() != control.getWindowId() || !row.isVisibleToUser()) return false;
                if (row.isClickable() && row.isEnabled() && row.performAction(ACTION_CLICK.getId())) return true;
                if (depth == 0) parent = row.getParent();
            } finally { row.recycle(); }
            row = parent;
        }
        return false;
    }

    private AccessibilityNodeInfo quickToggleControl(AccessibilityNodeInfo root, SystemVoiceSettings.QuickToggle toggle) {
        int window = root.getWindowId();
        try {
            return findWindowControl(window, node -> node.isCheckable() &&
                (toggle.matches(node.getText()) || toggle.matches(node.getContentDescription()) ||
                    toggleLabelInRow(node, toggle)));
        } catch (IllegalStateException | IllegalArgumentException missing) {
            // The dedicated AOSP setting pages use an unlabeled main switch bar.
            // Unrelated switches can coexist with several of the catalog labels.
            if (toggle != SystemVoiceSettings.QuickToggle.WIFI &&
                toggle != SystemVoiceSettings.QuickToggle.BLUETOOTH &&
                toggle != SystemVoiceSettings.QuickToggle.LOCATION) return null;
            try {
                return findWindowControl(window, node -> node.isCheckable() &&
                    String.valueOf(node.getViewIdResourceName()).matches(".+:id/(switch_widget|switch_bar|switchWidget)"));
            } catch (IllegalStateException | IllegalArgumentException ambiguous) { return null; }
        }
    }

    private static boolean toggleLabelInRow(AccessibilityNodeInfo node, SystemVoiceSettings.QuickToggle toggle) {
        AccessibilityNodeInfo row = node.getParent();
        for (int depth = 0; row != null && depth < 2; depth++) {
            AccessibilityNodeInfo next = null;
            try {
                if (row.isScrollable() || row.getChildCount() > 5) return false;
                for (int i = 0; i < row.getChildCount(); i++) {
                    AccessibilityNodeInfo child = row.getChild(i);
                    if (child == null) continue;
                    try {
                        if (toggle.matches(child.getText()) || toggle.matches(child.getContentDescription())) return true;
                    } finally { child.recycle(); }
                }
                if (depth == 0) next = row.getParent();
            } finally { row.recycle(); }
            row = next;
        }
        return false;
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
