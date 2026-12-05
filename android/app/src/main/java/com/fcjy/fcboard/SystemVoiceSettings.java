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
    private static final Pattern BRIGHTNESS = Pattern.compile(
        "^(?:[把将]?(?:屏幕)?亮度(?:调[高低亮暗](?:一点|一些)?|(?:调到|设为|设置为).+)|(?:调高|调低|提高|降低|降低一下)(?:屏幕)?亮度|(?:raise|lower|increase|decrease|set) (?:the )?(?:screen )?brightness(?: .+)?)$",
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
        if (BRIGHTNESS.matcher(text).matches()) {
            return SystemVoiceActions.start(context, new Intent(Settings.ACTION_DISPLAY_SETTINGS),
                SystemVoiceActions.Status.SETTINGS_OPENED);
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

    static SystemVoiceActions.Status toggle(Context context, String target, boolean enabled) throws Exception {
        String name = normalize(target);
        if (name.equals("wifi") || name.equals("无线网络") || name.equals("無線網路") || name.equals("wlan")) {
            return SystemVoiceActions.toggleWifi(context, enabled);
        }
        Page page = catalog(context).toggles.get(name);
        return page == null ? SystemVoiceActions.Status.UNHANDLED : launch(context, page, null);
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
