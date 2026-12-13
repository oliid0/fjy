package com.fcjy.fcboard;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.CalendarContract;
import android.provider.MediaStore;
import android.accessibilityservice.AccessibilityService;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class SystemVoiceActions {
    enum Status { UNHANDLED, OPENED, CLOSED, COMPLETED, DISPATCHED, SETTINGS_OPENED, FAILED }

    private static final int IGNORE_CASE = Pattern.CASE_INSENSITIVE;
    private static final String ENGINES = "百度|必应|必應|bing|谷歌|google";
    private static final Pattern SEARCH = Pattern.compile(
        "^(?:(?:打开(?:应用|浏览器)|open(?: (?:an? |the )?(?:app|browser))?)[，,、 ]*)?(?:用)?(?:(" + ENGINES + "|浏览器)\\s*)?(?:搜索|搜尋|搜一下|查找)\\s*(.+)$",
        IGNORE_CASE);
    private static final Pattern ENGLISH_SEARCH = Pattern.compile(
        "^(?:(?:use|using) )?(?:(baidu|bing|google) )?(?:web search|search|look up|google) (?:for )?(.+)$",
        IGNORE_CASE);
    private static final Pattern OPEN_APP = Pattern.compile(
        "^(?:(?:打开|打開|启动|啟動|进入|開啟|开启)(?:应用程序|应用|應用)?\\s*|(?:open|launch|start)(?: up)? (?:the )?(?:app )?)(.+)$",
        IGNORE_CASE);
    private static final Pattern CLOSE_APP = Pattern.compile(
        "^(?:退出|关闭|關閉)(.+?)(?:应用|應用)?$|^(?:close|exit|leave) (?:the )?(?:app )?(.+?)(?: app)?$",
        IGNORE_CASE);
    private static final Pattern OPEN_LINK = Pattern.compile(
        "^(?:打开(?:网页|网站|链接)?|访问|瀏覽|(?:open|visit|go to) (?:the (?:web ?page|website|link) )?)\\s*((?:https?://|www\\.)[^\\s]+)$",
        IGNORE_CASE);
    private static final Pattern COMPOUND = Pattern.compile(
        "然后|接着|随后|并且|之后|並且|并(?:打开|查看|搜索|讲解|插入|写|绘制)|\\b(?:then|afterwards|and (?:open|search|show|explain|write))\\b",
        IGNORE_CASE);

    static Status execute(Context context, String transcript) throws Exception {
        return execute(context, transcript, false);
    }

    static Status execute(Context context, String transcript, boolean deviceOnly) throws Exception {
        String text = Normalizer.normalize(transcript, Normalizer.Form.NFKC).trim()
            .replaceFirst("(?i)^(?:(?:请|帮我|给我|麻烦你?|麻煩你?|please |(?:could|can|would) you )\\s*)+", "")
            .replaceFirst("(?i)(?:[。！？.!?]+|\\s+please|[吧呀])+$", "").trim()
            .replaceAll("\\s+", " ");
        if (COMPOUND.matcher(text).find()) return Status.UNHANDLED;
        if (deviceOnly) {
            Status device = SystemVoiceVocabulary.execute(context, text, true);
            if (device != Status.UNHANDLED) return device;
            // Resolve exact installed app labels locally even with an agent key.
            Matcher open = OPEN_APP.matcher(text);
            if (open.matches()) return launchLabel(context, open.group(1).trim(), Status.UNHANDLED);
            return Status.UNHANDLED;
        }
        int navigation = VoiceAccessibilityService.actionFor(text);
        if (navigation >= 0) {
            if (navigation == AccessibilityService.GLOBAL_ACTION_HOME) {
                return start(context, new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), Status.OPENED);
            }
            try (WorkerBinding binding = new WorkerBinding(context, VoiceAccessibilityBridge.class)) {
                if (!IVoiceAccessibility.Stub.asInterface(binding.await()).execute(text)) return Status.FAILED;
                return navigation == AccessibilityService.GLOBAL_ACTION_TAKE_SCREENSHOT
                    ? Status.DISPATCHED : Status.COMPLETED;
            }
        }
        Matcher link = OPEN_LINK.matcher(text);
        if (link.matches()) {
            String value = link.group(1);
            if (value.regionMatches(true, 0, "www.", 0, 4)) value = "https://" + value;
            Uri uri = Uri.parse(value);
            if (uri.getHost() == null || uri.getUserInfo() != null) return Status.FAILED;
            return start(context, new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE), Status.OPENED);
        }
        Matcher search = SEARCH.matcher(text);
        boolean chinese = search.matches();
        if (!chinese) search = ENGLISH_SEARCH.matcher(text);
        if (search.matches()) {
            String engine = search.group(1);
            String query = search.group(2).trim().replaceFirst("^[“\"「]", "").replaceFirst("[”\"」]$", "").trim();
            if (query.isEmpty()) return Status.FAILED;
            if (query.matches("[零〇一二三四五六七八九]+")) {
                StringBuilder digits = new StringBuilder();
                for (char digit : query.toCharArray()) digits.append("零一二三四五六七八九".indexOf(digit == '〇' ? '零' : digit));
                query = digits.toString();
            }
            String url = chinese ? "https://www.baidu.com/s?wd=" : "https://www.google.com/search?q=";
            if ("百度".equals(engine) || "baidu".equalsIgnoreCase(engine)) url = "https://www.baidu.com/s?wd=";
            if ("谷歌".equals(engine) || "google".equalsIgnoreCase(engine)) url = "https://www.google.com/search?q=";
            if ("必应".equals(engine) || "必應".equals(engine) || "bing".equalsIgnoreCase(engine)) url = "https://www.bing.com/search?q=";
            Intent searchIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(url + Uri.encode(query)))
                .addCategory(Intent.CATEGORY_BROWSABLE);
            return start(context, searchIntent, Status.OPENED);
        }
        String lower = text.toLowerCase(Locale.ROOT);
        Status device = SystemVoiceVocabulary.execute(context, text, false);
        if (device != Status.UNHANDLED) return device;

        if (lower.matches("(?:(?:look(?: at)?|check|show|open) (?:my |the )?(?:e-?mail|mail|inbox)|(?:打开|查看)(?:我的)?(?:邮件|邮箱))"))
            return start(context, Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_EMAIL), Status.OPENED);
        if (lower.matches("(打开|查看)(相册|图库)|open (?:the )?(?:gallery|photos)"))
            return start(context, Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_GALLERY), Status.OPENED);
        if (lower.matches("(打开|查看)日历|(?:open|show) (?:my |the )?calendar"))
            return start(context, new Intent(Intent.ACTION_VIEW, CalendarContract.CONTENT_URI.buildUpon()
                .appendPath("time").appendPath(Long.toString(System.currentTimeMillis())).build()), Status.OPENED);
        if (lower.matches("打开(?:一个)?应用(?:程序)?|(?:open|launch|choose) (?:an? |the )?app")) {
            Intent launcher = launcherIntent();
            return start(context, Intent.createChooser(launcher, null), Status.OPENED);
        }

        Status setting = SystemVoiceSettings.execute(context, text, label -> {
            ResolveInfo app = findApp(context, label);
            return app == null ? null : app.activityInfo.packageName;
        });
        if (setting != Status.UNHANDLED) return setting;

        Matcher close = CLOSE_APP.matcher(text);
        if (close.matches()) {
            String requested = close.group(1) != null ? close.group(1) : close.group(2);
            ResolveInfo app = findApp(context, requested.trim());
            if (app != null) {
                try (WorkerBinding binding = new WorkerBinding(context, VoiceAccessibilityBridge.class)) {
                    return IVoiceAccessibility.Stub.asInterface(binding.await()).leaveApp(app.activityInfo.packageName)
                        ? Status.CLOSED : Status.FAILED;
                }
            }
        }
        Matcher open = OPEN_APP.matcher(text);
        if (!open.matches()) return Status.UNHANDLED;
        String label = open.group(1).trim().replaceFirst("(?i)(?:应用程序|应用|應用| app)$", "").trim();
        switch (label.toLowerCase(Locale.ROOT)) {
            case "相机": case "相機": case "照相机": case "照相機": case "摄像头": case "camera":
                Status camera = start(context, new Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA), Status.OPENED);
                return camera == Status.FAILED ? launchLabel(context, label, Status.FAILED) : camera;
            case "浏览器": case "瀏覽器": case "browser":
                Status browser = start(context, Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER), Status.OPENED);
                return browser == Status.FAILED
                    ? start(context, new Intent(Intent.ACTION_VIEW, Uri.parse("https://www." + (lower.matches(".*[\u3400-\u9fff].*") ? "baidu.com" : "google.com"))), Status.OPENED) : browser;
            default:
                return launchLabel(context, label, Status.UNHANDLED);
        }
    }

    private static Status launchLabel(Context context, String label, Status missing) {
        ResolveInfo app = findApp(context, label);
        if (app == null) return missing;
        Intent launcher = context.getPackageManager().getLaunchIntentForPackage(app.activityInfo.packageName);
        if (launcher == null) launcher = launcherIntent().setClassName(app.activityInfo.packageName, app.activityInfo.name);
        return start(context, launcher, Status.OPENED);
    }

    private static Intent launcherIntent() {
        return new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
    }

    private static ResolveInfo findApp(Context context, String label) {
        Map<String, ResolveInfo> exact = new LinkedHashMap<>();
        matchApps(context.getPackageManager(), label, exact, null);
        if (exact.size() > 1) throw new IllegalArgumentException("Multiple installed apps match " + label);
        return exact.values().stream().findFirst().orElse(null);
    }

    private static void matchApps(PackageManager manager, String label, Map<String, ResolveInfo> exact,
                                  Map<String, ResolveInfo> partial) {
        String target = normalizedAppName(label);
        String alias = switch (target) {
            case "amazon", "amazonshopping", "azmon", "亚马逊", "亞馬遜" -> "com.amazon.mShop.android.shopping";
            default -> "";
        };
        for (ResolveInfo app : manager.queryIntentActivities(launcherIntent(), 0)) {
            String name = normalizedAppName(app.loadLabel(manager).toString());
            String packageName = app.activityInfo.packageName;
            String normalizedPackage = packageName.toLowerCase(Locale.ROOT);
            if (target.equals(name) || alias.equals(packageName) || target.equals(normalizedPackage)) {
                exact.putIfAbsent(packageName, app);
            } else if (partial != null && partial.size() < 12
                    && (name.contains(target) || normalizedPackage.contains(target))) {
                partial.putIfAbsent(packageName, app);
            }
        }
    }

    private static String normalizedAppName(String name) {
        return Normalizer.normalize(name, Normalizer.Form.NFKC).toLowerCase(Locale.ROOT).replaceAll("\\s+", "");
    }

    static JSONArray searchLaunchableApps(Context context, String term) throws Exception {
        String target = normalizedAppName(term);
        if (target.isEmpty() || target.length() > 100) throw new IllegalArgumentException("Enter an application name");
        JSONArray matches = new JSONArray();
        PackageManager manager = context.getPackageManager();
        Map<String, ResolveInfo> exact = new LinkedHashMap<>();
        Map<String, ResolveInfo> partial = new LinkedHashMap<>();
        matchApps(manager, term, exact, partial);
        for (ResolveInfo app : (exact.isEmpty() ? partial : exact).values()) {
            matches.put(appInfo(manager, app));
            if (matches.length() == 12) break;
        }
        return matches;
    }

    private static JSONObject appInfo(PackageManager manager, ResolveInfo app) throws Exception {
        return new JSONObject().put("label", app.loadLabel(manager).toString())
            .put("packageName", app.activityInfo.packageName);
    }

    static JSONObject readVocabulary(Context context, String asset) throws Exception {
        try (InputStream input = context.getAssets().open(asset);
             ByteArrayOutputStream content = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[4096];
            int count;
            while ((count = input.read(chunk)) != -1) content.write(chunk, 0, count);
            return new JSONObject(new String(content.toByteArray(), StandardCharsets.UTF_8));
        }
    }

    static Status start(Context context, Intent intent, Status success) {
        try {
            context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return success;
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            return Status.FAILED;
        }
    }
}
