package com.fcjy.fcboard;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Resolves spoken settings labels to the documented Android settings Activities. */
final class SystemVoiceSettings {
    private static final Pattern OPEN = Pattern.compile(
        "^(?:打开|打開|开启|開啟|进入|進入|切到|转到|前往|跳到|查看|显示|顯示|修改|更改|(?:open|show(?: me)?|go to|take me to|navigate to|bring up|change|switch to) (?:the )?)\\s*(.+)$",
        Pattern.CASE_INSENSITIVE);
    private static final String BRIGHTNESS_VALUE = "(?:百分之\\s*)?(?<amount>[0-9]{1,3}|[零〇一二两兩三四五六七八九十百]{1,4}|最大|最亮|最小|最暗|max(?:imum)?|min(?:imum)?)(?:\\s*(?:%|percent))?";
    private static final Pattern BRIGHTNESS_ABSOLUTE = Pattern.compile(
        "^(?:[把将將]?(?:屏幕|螢幕)?亮度(?:调到|調到|调至|设为|設為|设置为|設置為)?|" +
        "(?:设定|設定|设置|設置|调节|調節)(?:屏幕|螢幕)?亮度(?:到|为|為|至)?|" +
        "(?:set|change|adjust) (?:the )?(?:screen )?brightness(?: to)?)\\s*" + BRIGHTNESS_VALUE + "$",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern BRIGHTNESS_RELATIVE = Pattern.compile(
        "^(?:[把将將]?(?:屏幕|螢幕)?亮度)?(?:(?<up>调亮|調亮|提高|增加|调高|調高|raise|increase|turn up)|" +
        "(?<down>调暗|調暗|降低|减少|減少|调低|調低|lower|decrease|turn down))" +
        "(?:\\s*(?:the )?(?:屏幕|螢幕|screen )?(?:亮度|brightness))?" +
        "(?:\\s*(?:一点|一點|一些|一下|a little|slightly)|(?:\\s*by)?\\s*" + BRIGHTNESS_VALUE + ")?$",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern APP_ZH = Pattern.compile("^(.+?)(?:的)(.+)$");
    private static final Pattern APP_EN = Pattern.compile("^(.+?) (?:for|of) (.+)$", Pattern.CASE_INSENSITIVE);

    private static final class Page {
        final String action;
        final int minApi;
        final String packageInput;
        Page(JSONObject data) throws Exception {
            action = data.getString("action");
            minApi = data.getInt("minApi");
            packageInput = data.optString("package");
        }
    }

    private static final class Catalog {
        final Map<String, Page> pages;
        final Map<String, Page> appPages;
        final Map<String, Page> toggles = new HashMap<>();
        Catalog(JSONObject data) throws Exception {
            pages = index(data.getJSONArray("pages"), toggles);
            appPages = index(data.getJSONArray("appPages"), toggles);
        }

        private static Map<String, Page> index(JSONArray entries, Map<String, Page> toggles) throws Exception {
            Map<String, Page> pages = new HashMap<>();
            for (int i = 0; i < entries.length(); i++) {
                JSONObject entry = entries.getJSONObject(i);
                Page page = new Page(entry);
                JSONArray controls = entry.optJSONArray("toggles");
                if (controls != null) {
                    for (int j = 0; j < controls.length(); j++) {
                        toggles.put(normalize(controls.getString(j)), page);
                    }
                }
                for (String language : new String[]{"zh", "en"}) {
                    JSONArray names = entry.getJSONArray(language);
                    for (int j = 0; j < names.length(); j++) {
                        pages.put(normalize(names.getString(j)), page);
                    }
                }
            }
            return pages;
        }
    }

    private static Catalog catalog;
    private static synchronized Catalog catalog(Context context) throws Exception {
        if (catalog == null) {
            catalog = new Catalog(SystemVoiceActions.readVocabulary(context, "voice-settings.json"));
        }
        return catalog;
    }

    static SystemVoiceActions.Status execute(Context context, String text,
            Function<String, String> findPackage) throws Exception {
        Matcher absolute = BRIGHTNESS_ABSOLUTE.matcher(text);
        if (absolute.matches()) return changeBrightness(context, 0, brightnessAmount(absolute.group("amount")));
        Matcher relative = BRIGHTNESS_RELATIVE.matcher(text);
        if (relative.matches() && text.toLowerCase(Locale.ROOT).matches(".*(?:亮度|调亮|調亮|调暗|調暗|brightness).*")) {
            int amount = relative.group("amount") == null ? 10 : brightnessAmount(relative.group("amount"));
            return changeBrightness(context, relative.group("up") != null ? 1 : -1, amount);
        }
        Matcher open = OPEN.matcher(text);
        if (!open.matches()) return SystemVoiceActions.Status.UNHANDLED;
        String target = open.group(1).trim().replaceFirst("(?:页面|界面)$", "");
        Catalog catalog = catalog(context);
        Page page = catalog.pages.get(normalize(target));
        if (page != null) return launch(context, page, null);

        Matcher name = APP_ZH.matcher(target);
        if (name.matches()) {
            page = catalog.appPages.get(normalize(name.group(2)));
            if (page != null) return launch(context, page, findPackage.apply(name.group(1)));
        }
        name = APP_EN.matcher(target);
        if (name.matches()) {
            page = catalog.appPages.get(normalize(name.group(1)));
            if (page != null) return launch(context, page, findPackage.apply(name.group(2)));
        }
        return SystemVoiceActions.Status.UNHANDLED;
    }

    enum QuickToggle {
        WIFI(Settings.ACTION_WIFI_SETTINGS, "wifi", "wi-fi", "wlan", "无线网络", "無線網路", "无线局域网", "無線區域網路", "use wi-fi", "使用wifi", "使用wlan", "开启wlan"),
        BLUETOOTH(Settings.ACTION_BLUETOOTH_SETTINGS, "bluetooth", "use bluetooth", "蓝牙", "藍牙", "使用蓝牙"),
        LOCATION(Settings.ACTION_LOCATION_SOURCE_SETTINGS, "location", "location services", "use location", "gps", "定位", "位置", "位置服务", "定位服务", "定位服務", "定位功能", "使用位置信息", "使用位置"),
        AIRPLANE(Settings.ACTION_AIRPLANE_MODE_SETTINGS, "airplane mode", "flight mode", "飞行模式", "飛航模式"),
        AUTO_ROTATE(Settings.ACTION_AUTO_ROTATE_SETTINGS, "auto rotate", "automatic rotation", "auto-rotate screen", "自动旋转", "自动旋转屏幕", "自動旋轉"),
        BATTERY_SAVER(Settings.ACTION_BATTERY_SAVER_SETTINGS, "battery saver", "use battery saver", "power saving mode", "省电模式", "节电模式", "省電模式"),
        NFC(Settings.ACTION_NFC_SETTINGS, "nfc", "use nfc", "near field communication", "近场通信", "近場通訊");

        final String activity;
        final java.util.Set<String> labels = new java.util.HashSet<>();
        QuickToggle(String activity, String... values) {
            this.activity = activity;
            for (String value : values) labels.add(normalize(value));
        }

        boolean matches(CharSequence value) {
            return value != null && labels.contains(normalize(value.toString()));
        }

        Boolean state(Context context) {
            try {
                return switch (this) {
                    case WIFI -> {
                        android.net.wifi.WifiManager wifi = context.getApplicationContext().getSystemService(android.net.wifi.WifiManager.class);
                        yield wifi == null ? null : wifi.isWifiEnabled();
                    }
                    case BLUETOOTH -> {
                        android.bluetooth.BluetoothManager bluetooth = context.getSystemService(android.bluetooth.BluetoothManager.class);
                        yield bluetooth == null || bluetooth.getAdapter() == null ? null : bluetooth.getAdapter().isEnabled();
                    }
                    case LOCATION -> {
                        android.location.LocationManager locations = context.getSystemService(android.location.LocationManager.class);
                        if (Build.VERSION.SDK_INT >= 28 && locations != null) yield locations.isLocationEnabled();
                        int mode = Settings.Secure.getInt(context.getContentResolver(), Settings.Secure.LOCATION_MODE, -1);
                        yield mode < 0 ? null : mode != Settings.Secure.LOCATION_MODE_OFF;
                    }
                    case AIRPLANE -> {
                        int mode = Settings.Global.getInt(context.getContentResolver(), Settings.Global.AIRPLANE_MODE_ON, -1);
                        yield mode < 0 ? null : mode != 0;
                    }
                    case AUTO_ROTATE -> {
                        int mode = Settings.System.getInt(context.getContentResolver(), Settings.System.ACCELEROMETER_ROTATION, -1);
                        yield mode < 0 ? null : mode != 0;
                    }
                    case BATTERY_SAVER -> {
                        android.os.PowerManager power = context.getSystemService(android.os.PowerManager.class);
                        yield power == null ? null : power.isPowerSaveMode();
                    }
                    case NFC -> {
                        android.nfc.NfcAdapter adapter = android.nfc.NfcAdapter.getDefaultAdapter(context);
                        yield adapter == null ? null : adapter.isEnabled();
                    }
                };
            } catch (SecurityException restricted) {
                return null;
            }
        }
    }

    static SystemVoiceActions.Status toggle(Context context, String target, boolean enabled) throws Exception {
        String name = normalize(target);
        for (QuickToggle value : QuickToggle.values()) {
            if (value.matches(name)) return toggleWithAccessibility(context, value, enabled);
        }
        Page page = catalog(context).toggles.get(name);
        if (page == null) return SystemVoiceActions.Status.UNHANDLED;
        for (QuickToggle value : QuickToggle.values()) {
            if (value.activity.equals(page.action)) return toggleWithAccessibility(context, value, enabled);
        }
        return launch(context, page, null);
    }

    private static SystemVoiceActions.Status toggleWithAccessibility(Context context, QuickToggle toggle, boolean enabled)
        throws Exception {
        if (Boolean.valueOf(enabled).equals(toggle.state(context))) return SystemVoiceActions.Status.COMPLETED;
        if (toggle == QuickToggle.WIFI) {
            android.net.wifi.WifiManager wifi = context.getApplicationContext().getSystemService(android.net.wifi.WifiManager.class);
            if (wifi != null) {
                try {
                    if (wifi.setWifiEnabled(enabled)) return SystemVoiceActions.Status.DISPATCHED;
                } catch (SecurityException ignored) { /* Use the system Settings control. */ }
            }
        }
        try {
            if (toggle == QuickToggle.BLUETOOTH && (Build.VERSION.SDK_INT < 31 ||
                    context.checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT) ==
                        android.content.pm.PackageManager.PERMISSION_GRANTED)) {
                android.bluetooth.BluetoothManager manager = context.getSystemService(android.bluetooth.BluetoothManager.class);
                android.bluetooth.BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
                if (adapter != null && (enabled ? adapter.enable() : adapter.disable()))
                    return SystemVoiceActions.Status.DISPATCHED;
            }
            if (toggle == QuickToggle.AUTO_ROTATE && Settings.System.canWrite(context) &&
                    Settings.System.putInt(context.getContentResolver(), Settings.System.ACCELEROMETER_ROTATION, enabled ? 1 : 0)
                    && Boolean.valueOf(enabled).equals(toggle.state(context))) return SystemVoiceActions.Status.COMPLETED;
        } catch (SecurityException ignored) { /* Fall back to the system control below. */ }
        Intent intent = systemActivity(context, toggle.activity);
        if (intent == null) return SystemVoiceActions.Status.FAILED;
        String packageName = intent.getComponent().getPackageName();
        SystemVoiceActions.Status opened = SystemVoiceActions.start(context, intent, SystemVoiceActions.Status.SETTINGS_OPENED);
        if (opened != SystemVoiceActions.Status.SETTINGS_OPENED) return opened;
        try (WorkerBinding binding = new WorkerBinding(context, VoiceAccessibilityBridge.class)) {
            return IVoiceAccessibility.Stub.asInterface(binding.await()).setQuickToggle(toggle.name(), packageName, enabled)
                ? SystemVoiceActions.Status.COMPLETED : opened;
        } catch (IllegalStateException | android.os.RemoteException inaccessible) {
            return opened;
        }
    }

    static int brightnessAmount(String value) {
        String normalized = value.toLowerCase(Locale.ROOT);
        if (normalized.equals("最大") || normalized.equals("最亮") || normalized.startsWith("max")) return 100;
        if (normalized.equals("最小") || normalized.equals("最暗") || normalized.startsWith("min")) return 0;
        return SystemVoiceVocabulary.percentage(value);
    }

    private static SystemVoiceActions.Status changeBrightness(Context context, int direction, int amount) throws Exception {
        if (amount < 0 || amount > 100) return SystemVoiceActions.Status.FAILED;
        try {
            android.content.ContentResolver resolver = context.getContentResolver();
            if (Settings.System.canWrite(context) && Settings.System.getInt(resolver,
                Settings.System.SCREEN_BRIGHTNESS_MODE, -1) == Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL) {
                int current = Settings.System.getInt(resolver, Settings.System.SCREEN_BRIGHTNESS, -1);
                if (current >= 0) {
                    int value = Math.round(amount * 255f / 100);
                    int target = direction == 0 ? value : Math.max(0, Math.min(255, current + direction * value));
                    if (Settings.System.putInt(resolver, Settings.System.SCREEN_BRIGHTNESS, target) &&
                        Settings.System.getInt(resolver, Settings.System.SCREEN_BRIGHTNESS, -1) == target) {
                        return SystemVoiceActions.Status.COMPLETED;
                    }
                }
            }
        } catch (SecurityException denied) { /* Use the authorized accessibility slider. */ }
        Intent settings = systemActivity(context, Settings.ACTION_DISPLAY_SETTINGS);
        if (settings == null) return SystemVoiceActions.Status.FAILED;
        SystemVoiceActions.Status opened = SystemVoiceActions.start(context, settings, SystemVoiceActions.Status.SETTINGS_OPENED);
        if (opened != SystemVoiceActions.Status.SETTINGS_OPENED) return opened;
        try (WorkerBinding binding = new WorkerBinding(context, VoiceAccessibilityBridge.class)) {
            return IVoiceAccessibility.Stub.asInterface(binding.await())
                .changeBrightness(settings.getComponent().getPackageName(), direction, amount)
                ? SystemVoiceActions.Status.COMPLETED : opened;
        } catch (IllegalStateException | android.os.RemoteException inaccessible) {
            return opened;
        }
    }

    private static Intent systemActivity(Context context, String action) {
        Intent intent = new Intent(action);
        ResolveInfo resolved = context.getPackageManager().resolveActivity(intent,
            PackageManager.MATCH_DEFAULT_ONLY | PackageManager.MATCH_SYSTEM_ONLY);
        if (resolved == null || resolved.activityInfo == null) return null;
        return intent.setClassName(resolved.activityInfo.packageName, resolved.activityInfo.name);
    }

    private static SystemVoiceActions.Status launch(Context context, Page page, String packageName) {
        if (Build.VERSION.SDK_INT < page.minApi || (!page.packageInput.isEmpty() && packageName == null)) {
            return SystemVoiceActions.Status.FAILED;
        }
        Intent intent = new Intent(page.action);
        if ("android.settings.SYSTEM_UPDATE_SETTINGS".equals(page.action)) {
            ResolveInfo handler = context.getPackageManager().resolveActivity(intent,
                PackageManager.MATCH_DEFAULT_ONLY | PackageManager.MATCH_SYSTEM_ONLY);
            if (handler == null || handler.activityInfo == null || handler.priority <= 0) {
                return SystemVoiceActions.Status.FAILED;
            }
            intent.setClassName(handler.activityInfo.packageName, handler.activityInfo.name);
        }
        if (page.packageInput.equals("notification")) {
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, packageName);
        } else if (page.packageInput.equals("extra")) {
            intent.putExtra(Intent.EXTRA_PACKAGE_NAME, packageName);
        } else if (page.packageInput.equals("uri")) {
            intent.setData(Uri.fromParts("package", packageName, null));
        }
        return SystemVoiceActions.start(context, intent, SystemVoiceActions.Status.SETTINGS_OPENED);
    }

    private static String normalize(String label) {
        return label.toLowerCase(Locale.ROOT).replaceAll("[\\s\\-‐‑–]+", "");
    }
}
